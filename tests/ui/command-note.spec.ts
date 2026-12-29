import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';
import { answerConfirmation } from './confirmation';
import { endpoint as conversations, list, main, other, prepare } from './conversation-fixture';

const base = 'http://127.0.0.1:4187';
const endpoint = base + '/api/note-items';
const text = '寄明信片\n\n备好邮票\n寄明信片';
const items = ['寄明信片', '备好邮票', '寄明信片'].map((content, n) => ({
  content, id: 'synthetic-note-' + n, createdAt: '2026-10-01T13:00:00Z', images: [], completed: false,
}));

async function openNote(page: Page, fromHome = false) {
  const token = await fixtureToken(page.context(), 'preview-guards@example.invalid');
  await page.context().addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin !== base || url.pathname === '/api/orbit/requests' || url.pathname === '/api/ai-chat'
      ? route.abort() : route.continue();
  });
  if (fromHome) {
    await page.goto(base + '/');
    await page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: 'AI 对话' }).click();
    await expect(page).toHaveURL(/\/assistant\?.*conversation=/);
  } else await page.goto(base + '/assistant');
  return fillNote(page);
}

async function fillNote(page: Page) {
  const input = page.getByLabel('AI 助手输入框', { exact: true });
  await input.fill('/note');
  await page.getByRole('option', { name: /速记/ }).click();
  const pop = page.getByRole('dialog', { name: '速记', exact: true });
  const field = pop.getByRole('textbox', { name: '速记内容' });
  await field.fill(text);
  const save = pop.getByRole('button', { name: '保存速记' });
  return { pop, field, save };
}

for (const [reason, status, rows] of [
  ['a partial response', 206, items],
  ['an incomplete batch', 201, items.slice(0, 2)],
  ['a repeated id', 201, [items[0], items[1], items[0]]],
] as const) {
  test('assistant note retains all lines after ' + reason, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    const { pop, field, save } = await openNote(page);
    const methods: string[] = [];
    await page.route(endpoint, route => {
      const req = route.request();
      methods.push(req.method());
      if (req.method() === 'POST') {
        expect(req.postDataJSON()).toEqual({ content: text });
        return route.fulfill({ status, json: { items: rows } });
      }
      return route.fulfill({ json: { items: [items[0]] } });
    });
    await save.click();
    await expect(pop.getByText(/无法确认是否来自本次保存/)).toBeVisible({ timeout: 3000 });
    await expect(pop).toContainText('第 1、3 条，已有 1 条相同内容');
    await expect(pop).toContainText('第 2 条，已有 0 条相同内容');
    await expect(field).toHaveValue(text);
    await expect(save).toHaveCount(0);
    await expect(page.getByText(/速记已保存/)).toHaveCount(0);
    if (status === 206) {
      await page.evaluate(() => document.fonts.ready);
      expect(await pop.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await diagnosticScreenshot(page, { path: test.info().outputPath('command-note-320.png'), animations: 'disabled' });
    }
    const edit = pop.getByRole('button', { name: '已核对，继续编辑' });
    if (status === 206) await edit.press('Enter');
    else await edit.click();
    expect(methods).toEqual(['POST', 'GET']);
    await expect(field).toBeEditable();
    await expect(field).toBeFocused();
    await expect(save).toBeEnabled();
    await answerConfirmation(page, true, () => pop.getByRole('button', { name: '取消', exact: true }).click());
    await expect(pop).toHaveCount(0);
    expect(methods).toEqual(['POST', 'GET']);
  });
}

test('leaving a changed assistant note asks before discarding its text', async ({ page }) => {
  const { pop, field } = await openNote(page);
  const methods: string[] = [];
  await page.route(endpoint, route => { methods.push(route.request().method()); return route.abort(); });
  await answerConfirmation(page, false, () => field.press('Escape'));
  await expect(field).toHaveValue(text);
  await answerConfirmation(page, false, () => pop.getByRole('button', { name: '关闭速记' }).click());
  await expect(field).toHaveValue(text);
  await answerConfirmation(page, true, () => pop.getByRole('button', { name: '取消', exact: true }).click());
  await expect(pop).toHaveCount(0);
  expect(methods).toEqual([]);
});

test('browser Back protects a changed assistant note before leaving the page', async ({ page }) => {
  const { pop, field } = await openNote(page, true);
  const methods: string[] = [];
  await page.route(endpoint, route => { methods.push(route.request().method()); return route.abort(); });
  const current = page.url();
  await answerConfirmation(page, false, () => page.goBack());
  await expect(page).toHaveURL(current);
  await expect(field).toHaveValue(text);
  await answerConfirmation(page, true, () => page.goBack());
  await expect(page).toHaveURL(base + '/');
  await expect(pop).toHaveCount(0);
  expect(methods).toEqual([]);
});

test('discarding a note while returning to another conversation closes only the old shortcut', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  await page.route(conversations, route => route.fulfill({ json: list }));
  await page.route(endpoint, route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method());
    return route.fulfill({ json: { items: [] } });
  });
  const url = base + '/assistant?conversation=';
  await page.goto(url + main.id);
  const composer = page.getByLabel('AI 助手输入框', { exact: true });
  await composer.fill('主对话草稿');
  await page.locator('#orbit-history').getByRole('button', { name: other.title, exact: true }).click();
  await expect(page).toHaveURL(url + other.id);
  const { pop, field } = await fillNote(page);
  await answerConfirmation(page, false, () => page.goBack());
  await expect(field).toHaveValue(text);
  await expect(page).toHaveURL(url + other.id);
  await answerConfirmation(page, true, () => page.goBack());
  await expect(page).toHaveURL(url + main.id);
  await expect(pop).toHaveCount(0);
  await expect(composer).toHaveValue('主对话草稿');
  await page.goForward();
  await expect(page).toHaveURL(url + other.id);
  await expect(pop).toHaveCount(0);
  expect({ errors, writes }).toEqual({ errors: [], writes: [] });
});

test('assistant note reads after reconnect without repeating the original submission', async ({ page }) => {
  const { pop, field, save } = await openNote(page);
  const methods: string[] = [];
  await page.route(endpoint, route => {
    methods.push(route.request().method());
    if (methods.length <= 2) return route.abort('internetdisconnected');
    return route.fulfill({ json: { items: [] } });
  });
  await save.click();
  await expect(pop.getByRole('button', { name: '核对记事' })).toBeVisible({ timeout: 3000 });
  await expect(save).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(pop.getByRole('alert')).toContainText('暂未找到相同内容');
  await expect(field).toHaveValue(text);
  await expect(save).toBeEnabled();
  expect(methods).toEqual(['POST', 'GET', 'GET']);
});

test('assistant note retains a rejected draft and only accepts the complete next receipt', async ({ page }) => {
  const { pop, field, save } = await openNote(page);
  const methods: string[] = [];
  await page.route(endpoint, route => {
    methods.push(route.request().method());
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: items.map(row => ({ ...row, updatedAt: row.createdAt })) } });
    expect(route.request().postDataJSON()).toEqual({ content: text });
    return methods.length === 1
      ? route.fulfill({ status: 400, json: { error: '合成输入无效' } })
      : route.fulfill({ status: 201, json: { items } });
  });
  await save.click();
  await expect(pop.getByRole('alert')).toHaveText('合成输入无效');
  await expect(field).toHaveValue(text);
  await save.click();
  await expect(pop).toHaveCount(0);
  await expect(page.getByText(/速记已保存/)).toBeVisible();
  await expect.poll(() => methods).toEqual(['POST', 'POST', 'GET']);
  expect(methods.filter(method => method !== 'GET')).toEqual(['POST', 'POST']);
});

test('a confirmed assistant note refreshes the open board without another submission', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { pop, save } = await openNote(page);
  const methods: string[] = [];
  const full = items.map(row => ({ ...row, updatedAt: row.createdAt }));
  await page.route(endpoint, route => {
    const req = route.request();
    methods.push(req.method());
    if (req.method() === 'POST') {
      expect(req.postDataJSON()).toEqual({ content: text });
      return route.fulfill({ status: 201, json: { items: full } });
    }
    return route.fulfill({ json: { items: full } });
  });
  await save.click();
  await expect(pop).toHaveCount(0);
  await expect(page.getByText(/速记已保存/)).toBeVisible();
  const board = page.locator('#ai-note-board');
  for (const row of full) await expect(board.locator('#orbit-note-' + row.id)).toContainText(row.content);
  expect(methods).toEqual(['POST', 'GET']);
});
