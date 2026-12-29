import { expect, test, type Page, type Route } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const previous = 'created_desc';
const next = 'title_asc';

test.beforeEach(async ({ context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await context.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin !== base || req.method() !== 'GET') return route.abort();
    return route.continue();
  });
});

async function open(page: Page, reply: (route: Route) => Promise<void>, width = 390) {
  const queries: string[] = [], writes: unknown[] = [];
  await page.route(base + '/api/library/preferences', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().postDataJSON());
    return reply(route);
  });
  await page.route(base + '/api/library?*', route => {
    const sort = new URL(route.request().url()).searchParams.get('sort')!;
    queries.push(sort);
    return route.fulfill({ json: { items: [], total: 0, sort } });
  });
  await page.setViewportSize({ width, height: width === 320 ? 560 : 800 });
  await page.goto(base + '/library');
  const trigger = page.getByRole('button', { name: '筛选与排序', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '筛选与排序' });
  const select = dialog.getByRole('combobox', { name: '知识库排序' });
  await expect(select).toBeVisible();
  const choose = async () => {
    await select.click();
    await page.getByRole('option', { name: '名称正序', exact: true }).click();
  };
  return { queries, writes, trigger, dialog, select, choose };
}

test('the library can filter with the fallback order without overwriting an unconfirmed preference', async ({ page }) => {
  let ok = false;
  const { select, writes, dialog, queries } = await open(page, route => route.fulfill({
    status: ok ? 200 : 206, json: { preference: { sort: next } },
  }), 320);
  await expect(select).toBeDisabled();
  await expect(dialog.getByRole('alert')).toContainText('默认排序');
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(dialog.getByRole('combobox', { name: '筛选内容类型' })).toBeEnabled();
  await expect.poll(() => queries).toEqual([previous]);
  ok = true;
  await dialog.getByRole('button', { name: /重试/ }).press('Enter');
  await expect(select).toBeEnabled();
  await expect(select).toContainText('名称正序');
  await expect(dialog.locator(':focus')).toHaveCount(1);
  await expect.poll(() => queries).toEqual([previous, next]);
  expect(writes).toEqual([]);
});

for (const [outcome, saved] of [['lost', true], ['partial', false], ['mismatched', true]] as const) {
  test(`library order checks a ${outcome} receipt by reading only`, async ({ page }) => {
    let written = false, reads = 0;
    const { select, writes, queries, choose, dialog } = await open(page, route => {
      if (route.request().method() === 'GET') {
        reads++;
        return route.fulfill({ json: { preference: { sort: written && saved ? next : previous } } });
      }
      written = true;
      if (outcome === 'lost') return route.abort('connectionreset');
      return route.fulfill({ status: outcome === 'partial' ? 206 : 200,
        json: { success: true, preference: { sort: outcome === 'partial' ? next : previous } } });
    });
    await expect.poll(() => queries).toEqual([previous]);
    await choose();
    await expect.poll(() => reads).toBe(2);
    await expect(select).toBeEnabled();
    await expect(select).toContainText(saved ? '名称正序' : '创建时间倒序');
    if (!saved) await expect(dialog.getByRole('alert')).toContainText('创建时间倒序');
    await expect.poll(() => queries).toEqual(saved ? [previous, next] : [previous]);
    expect(writes).toEqual([{ sort: next }]);
  });
}

test('when a library sort cannot be verified the old order remains and reconnect never writes', async ({ page }) => {
  let changed = false, available = false;
  const { select, writes, queries, dialog, choose } = await open(page, route => {
    if (route.request().method() === 'PUT') {
      changed = true;
      return route.fulfill({ json: { success: false, preference: { sort: next } } });
    }
    if (changed && !available) return route.abort();
    return route.fulfill({ json: { preference: { sort: changed ? next : previous } } });
  }, 320);
  await choose();
  await expect(dialog.getByRole('alert')).toContainText('核对');
  await expect(select).toBeDisabled();
  await expect(select).toContainText('创建时间倒序');
  await expect(dialog.getByRole('button', { name: /重试/ })).toBeVisible();
  expect(queries).toEqual([previous]);
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('pending-320.png'), animations: 'disabled' });
  available = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(select).toHaveText(/名称正序/);
  await expect(select).toBeEnabled();
  await expect.poll(() => queries).toEqual([previous, next]);
  expect(writes).toEqual([{ sort: next }]);
});

test('a pending library order has one status inside or outside the filter panel', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { choose, select, dialog, writes, trigger, queries } = await open(page, async route => {
    const put = route.request().method() === 'PUT';
    if (put) await gate;
    await route.fulfill({ json: { success: true, preference: { sort: put ? next : previous } } });
  }, 320);
  const saving = page.getByRole('status').filter({ hasText: '正在保存排序' });
  try {
    await choose();
    await expect.poll(() => writes).toEqual([{ sort: next }]);
    await expect(select).toBeDisabled();
    await expect(dialog.getByRole('combobox', { name: '筛选内容类型' })).toBeEnabled();
    await expect(saving).toHaveCount(1);
    await expect(saving).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(saving).toHaveCount(1);
    await expect(saving).toBeInViewport({ ratio: 1 });
    expect(queries).toEqual([previous]);
  } finally { release(); }
  await expect.poll(() => queries).toEqual([previous, next]);
  await expect(saving).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(writes).toEqual([{ sort: next }]);
});

test('retrying the fallback library order keeps applied filters and the trigger usable', async ({ page }) => {
  let release!: () => void, reads = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { select, trigger, dialog, writes, queries } = await open(page, async route => {
    if (++reads === 1) return route.abort();
    await gate;
    await route.fulfill({ json: { preference: { sort: previous } } });
  }, 390);
  const shape = dialog.getByRole('combobox', { name: '筛选内容形态' });
  const empty = page.getByText('还没有符合条件的内容');
  try {
    await expect(select).toBeDisabled();
    await expect.poll(() => queries).toEqual([previous]);
    await shape.click();
    await page.getByRole('option', { name: '正式知识', exact: true }).click();
    await expect.poll(() => queries).toEqual([previous, previous]);
    await expect(empty).toBeVisible();
    await dialog.getByRole('button', { name: /重试/ }).press('Enter');
    await expect.poll(() => reads).toBe(2);
    await expect.soft(shape).toBeEnabled({ timeout: 900 });
    await expect(select).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect.soft(trigger).toBeEnabled({ timeout: 900 });
    await expect.soft(trigger).toBeFocused({ timeout: 900 });
    await expect(empty).toBeVisible();
    await trigger.click();
    await expect(shape).toContainText('正式知识');
  } finally { release(); }
  await expect(select).toBeEnabled();
  await expect(shape).toContainText('正式知识');
  expect(queries).toEqual([previous, previous]);
  expect(writes).toEqual([]);
});

test('rechecked library order replaces a previous network warning', async ({ page }) => {
  let reads = 0;
  const { select, choose, dialog, writes } = await open(page, route => {
    if (route.request().method() === 'PUT') return route.abort();
    reads++;
    return route.fulfill({ json: { preference: { sort: previous } } });
  });
  await choose();
  await expect.poll(() => reads).toBe(2);
  await expect(select).toBeEnabled();
  await expect(dialog.getByRole('alert')).toContainText('已核对');
  await expect(dialog.getByRole('alert')).not.toContainText(/无法确认|尚未确认|请先刷新/);
  expect(writes).toEqual([{ sort: next }]);
});

test('library reset only offers available changes while the order is unconfirmed', async ({ page }) => {
  let calls = 0;
  const { dialog, writes, queries, select } = await open(page, route => {
    if (++calls > 1) return route.abort();
    return route.fulfill({ json: { success: true, preference: { sort: next } } });
  });
  const reset = dialog.getByRole('button', { name: '重置', exact: true });
  const shape = dialog.getByRole('combobox', { name: '筛选内容形态' });
  await expect.poll(() => queries).toEqual([next]);
  await reset.click();
  await expect(dialog.getByRole('alert')).toContainText('核对');
  await expect(select).toBeDisabled();
  await expect(reset).toBeDisabled();
  await shape.click();
  await page.getByRole('option', { name: '正式知识', exact: true }).click();
  await expect.poll(() => queries).toEqual([next, next]);
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(reset).toBeDisabled();
  await expect(shape).toContainText('全部形态');
  await expect(select).toContainText('名称正序');
  await expect.poll(() => queries).toEqual([next, next, next]);
  expect(calls).toBe(3);
  expect(writes).toEqual([{ sort: previous }]);
});
