import { endpoint as conversations, list, main, other, prepare } from './conversation-fixture';
import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const original = '逐行的第一条\n\n第二条\n第二条';
const rows = ['逐行的第一条', '第二条', '第二条'].map((content, index) => ({
  id: 'batch-' + index, content, completed: false, color: 'neutral', images: [],
  createdAt: '2030-11-04T06:10:00.000Z', updatedAt: '2030-11-04T06:10:00.000Z',
}));

async function composer(page: Page, width: number) {
  const token = await fixtureToken(page.context(), 'preview-chat-experience@example.invalid');
  await page.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: 850 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(base + '/assistant');
  await page.getByRole('button', { name: '记事', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '整段保存' })).not.toBeChecked();
  const field = page.getByRole('textbox', { name: '记事输入框', exact: true });
  await field.fill(original);
  return { field, save: page.getByRole('button', { name: '保存记事', exact: true }) };
}

for (const [reason, status, body] of [
  ['缺少清单', 201, {}],
  ['部分响应', 206, { items: rows }],
  ['服务未确认', 503, { error: '服务暂时维护' }],
  ['只返回首条', 201, { items: rows.slice(0, 1) }],
  ['回执自相矛盾', 201, { success: false, items: rows }],
  ['后两条标识相同', 201, { items: [rows[0], rows[1], rows[1]] }],
] as const) {
  test('对话记事保留原文 · ' + reason, async ({ page }) => {
    let writes = 0;
    await page.route(base + '/api/note-items', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { items: [] } });
      expect(route.request().method()).toBe('POST');
      writes++;
      expect(route.request().postDataJSON()).toEqual({ content: original, imageIds: [] });
      return route.fulfill({ status, json: body });
    });
    const { field, save } = await composer(page, status === 206 ? 1440 : 390);
    const receipt = page.waitForResponse(r => r.url() === base + '/api/note-items' && r.request().method() === 'POST');
    await save.click();
    expect((await receipt).status()).toBe(status);
    const warning = page.getByRole('alert').filter({ hasText: '记事保存结果待核对' });
    await expect(warning).toBeVisible();
    if (status === 503) await expect(warning).toContainText('服务暂时维护');
    await expect(save).toBeDisabled();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(original);
    expect(writes).toBe(1);
  });
}

test('结果未知时只刷新记事板，快捷键、重新联机和核对按钮都不重新保存', async ({ page }) => {
  let posts = 0;
  let reads = 0;
  await page.route(base + '/api/note-items', async route => {
    if (route.request().method() === 'GET') {
      if (posts) reads++;
      return route.fulfill({ json: { items: posts ? rows : [] } });
    }
    posts++;
    return route.abort('failed');
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  const { field, save } = await composer(page, 320);
  await save.click();
  await expect(page.getByText(/记事保存结果待核对/)).toBeVisible();
  await expect.poll(() => reads).toBeGreaterThan(0);
  await expect(save).toBeDisabled();
  await field.press('Control+Enter');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(field).toHaveValue(original);
  await expect(save).toBeDisabled();
  const checked = page.getByRole('button', { name: '我已核对', exact: true });
  await expect(checked).toBeInViewport({ ratio: 1 });
  expect(await checked.evaluate(button => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await diagnosticScreenshot(page, { path: test.info().outputPath('composer-note-320.png'), animations: 'disabled' });
  await checked.click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(original);
  await expect(save).toBeEnabled();
  expect(posts).toBe(1);
});

test('明确拒绝后可修改并主动整段保存', async ({ page }) => {
  let posts = 0;
  await page.route(base + '/api/note-items', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: [] } });
    posts++;
    if (posts === 1) return route.fulfill({ status: 400, json: { error: '请缩短正文' } });
    expect(route.request().postDataJSON()).toEqual({ contents: ['原文\n第二条'] });
    return route.fulfill({ status: 201, json: { items: [{ ...rows[0], content: '原文\n第二条' }] } });
  });
  const { field, save } = await composer(page, 390);
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: '请缩短正文' })).toBeVisible();
  await diagnosticScreenshot(page, { path: test.info().outputPath('composer-note-reject-390.png'), animations: 'disabled' });
  await expect(field).toHaveValue(original);
  await page.getByRole('checkbox', { name: '整段保存' }).click();
  await field.fill('原文\n第二条');
  await save.click();
  await expect(field).toHaveValue('');
  await expect(field).toBeFocused();
  await expect(page.getByText('请缩短正文')).toHaveCount(0);
  expect(posts).toBe(2);
});

test('记事整批确认后保留等待期间新输入的文字', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  let posts = 0;
  await page.route(base + '/api/note-items', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: [] } });
    posts++;
    await held;
    return route.fulfill({ status: 201, json: { items: rows } });
  });
  const { field, save } = await composer(page, 1440);
  await save.click();
  try {
    await expect.poll(() => posts).toBe(1);
    await expect(save).toBeDisabled();
    await field.fill('下一条待补');
  } finally { release(); }
  await expect(save).toBeEnabled();
  await expect(field).toHaveValue('下一条待补');
  await expect(page.getByText(/记事保存结果待核对/)).toHaveCount(0);
  expect(posts).toBe(1);
});

for (const result of ['confirmed', 'unconfirmed', 'rejected'] as const) {
  test('a late ' + result + ' composer note belongs to the original conversation', async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 1440);
    await page.route(conversations, route => route.fulfill({ json: list }));
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let posts = 0;
    await page.route(base + '/api/note-items', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { items: [] } });
      expect(route.request().method()).toBe('POST');
      posts++;
      await waiting;
      if (result === 'rejected') return route.fulfill({ status: 422, json: { error: '原对话正文过长' } });
      return route.fulfill({ status: result === 'confirmed' ? 201 : 206, json: { items: rows } });
    });
    const url = base + '/assistant?conversation=';
    await page.goto(url + main.id);
    await page.getByRole('button', { name: '记事', exact: true }).click();
    const field = page.getByRole('textbox', { name: '记事输入框', exact: true });
    const save = page.getByRole('button', { name: '保存记事', exact: true });
    const change = page.locator('#orbit-history').getByRole('button', { name: other.title, exact: true });
    const warning = page.getByRole('alert').filter({ hasText: /原对话正文过长|记事保存结果待核对/ });
    await field.fill(original);
    await save.click();
    try {
      await expect.poll(() => posts).toBe(1);
      await change.click();
      await expect(page).toHaveURL(url + other.id);
      await expect(field).toHaveValue('');
      await field.fill('第二个对话的内容');
      await expect(save).toBeDisabled();
      await change.focus();
      await expect(change).toBeFocused();
    } finally { release(); }
    await expect(save).toBeEnabled();
    await expect(field).toHaveValue('第二个对话的内容');
    await expect(warning).toHaveCount(0);
    await expect(change).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(url + main.id);
    await expect(field).toHaveValue(result === 'confirmed' ? '' : original);
    if (result === 'confirmed') await expect(warning).toHaveCount(0);
    else if (result === 'unconfirmed') {
      await expect(warning).toContainText('记事保存结果待核对');
      await expect(save).toBeDisabled();
    } else {
      await expect(warning).toContainText('原对话正文过长');
      await expect(save).toBeEnabled();
      await page.getByRole('button', { name: '关闭记事提示' }).press('Enter');
      await expect(warning).toHaveCount(0);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(original);
    }
    expect({ posts, errors, writes }).toEqual({ posts: 1, errors: [], writes: [] });
  });
}
