import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { base, prepare } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';

const endpoint = base + '/api/search?*';
const counts = { schedule: 0, note: 0, report: 0, library: 0, setting: 0, reminder: 0, tool: 0, 'activity-report': 0, conversation: 0 };
const empty = (query: string) => ({ query, counts, results: [] });
const note = { type: 'note', id: 'n1', title: '春天计划', snippet: '郊游', target: { path: '/assistant?note=n1' } };
const result = (query: string, title = note.title) => ({
  query, counts: { ...counts, note: 1 }, results: [{ ...note, title }],
});

async function open(page: Page, context: BrowserContext, width: number) {
  const { errors } = await prepare(page, context, width);
  await page.goto(base + '/schedule');
  const trigger = page.getByRole('button', { name: '打开全局搜索', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '统一搜索' });
  const field = dialog.getByRole('searchbox');
  await expect(field).toBeVisible();
  return { errors, trigger, dialog, field };
}

for (const [name, status, json, width] of [
  ['partial', 206, empty('春天'), 320], ['older query', 200, result('去年'), 1440],
  ['missing list', 200, {}, 390], ['bad text', 200, { ...result('春天'), results: [{ ...note, snippet: {} }] }, 768],
] as const) {
  test('global search keeps its query and retries a ' + name + ' response', async ({ page, context }) => {
    const reads: string[] = [];
    await page.route(endpoint, route => {
      const url = new URL(route.request().url());
      reads.push(url.search);
      return route.fulfill(reads.length === 1 ? { status, json } : { json: result('春天') });
    });
    const { errors, trigger, dialog, field } = await open(page, context, width);
    await field.fill('春天');
    const failure = dialog.getByRole('alert');
    await expect(failure).toContainText('搜索结果不完整');
    await expect(field).toHaveValue('春天');
    await expect(dialog.getByText(note.title)).toHaveCount(0);
    await expect(dialog.getByText(/没有找到/)).toHaveCount(0);
    if (width === 320) {
      await expect(failure.getByRole('button', { name: '重试' })).toBeInViewport({ ratio: 1 });
      await diagnosticScreenshot(page, { path: test.info().outputPath('search-320.png'), animations: 'disabled' });
    }
    if (width === 1440) await page.evaluate(() => window.dispatchEvent(new Event('online')));
    else await failure.getByRole('button', { name: '重试' }).click();
    await expect(dialog.getByText(note.title, { exact: true })).toBeVisible();
    await expect(failure).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(reads).toEqual(Array(2).fill('?q=' + encodeURIComponent('春天') + '&scope=all&limit=40'));
    expect(errors).toEqual([]);
  });
}

test('the global dialog debounces text and drops the delayed previous response', async ({ page, context }) => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const reads: string[] = [];
  await page.route(endpoint, async route => {
    const query = new URL(route.request().url()).searchParams.get('q')!;
    reads.push(query);
    if (query === '旧词') await blocked;
    return route.fulfill({ json: query === '旧词' ? result(query) : empty(query) });
  });
  const { errors, dialog, field } = await open(page, context, 1440);
  await expect(field).toBeFocused();
  try {
    await field.fill('旧词');
    await expect.poll(() => reads).toEqual(['旧词']);
    await expect(dialog.getByRole('status')).toContainText('搜索中');
    await field.fill('新');
    await field.fill('新词');
    await expect(dialog.getByText('没有找到与「新词」相关的内容', { exact: true })).toBeVisible();
  } finally { release(); }
  await dialog.getByRole('button', { name: '清除搜索' }).click();
  await expect(field).toHaveValue('');
  await expect(field).toBeFocused();
  await expect(dialog.getByText(note.title)).toHaveCount(0);
  await expect(dialog.getByRole('status')).toHaveCount(0);
  expect(reads).toEqual(['旧词', '新词']);
  expect(errors).toEqual([]);
});

test('editing the Home keyword hides old results before the new explicit submit', async ({ page, context }) => {
  const { errors } = await prepare(page, context, 390);
  const reads: string[] = [];
  await page.route(endpoint, route => {
    const url = new URL(route.request().url());
    reads.push(url.search);
    return route.fulfill({ json: reads.length === 1 ? result('春天') : empty('下周') });
  });
  await page.goto(base + '/');
  const composer = page.locator('.home-composer input');
  await composer.fill('/search 春天');
  await composer.press('Enter');
  const card = page.getByRole('article', { name: '全站搜索' });
  const found = card.getByText(note.title, { exact: true });
  const field = card.getByRole('searchbox', { name: '搜索关键词' });
  await expect(found).toBeVisible();
  await field.fill('下周');
  await expect(found).toHaveCount(0);
  await expect(card.getByText(/没有找到/)).toHaveCount(0);
  expect(reads).toHaveLength(1);
  await field.press('Enter');
  await expect(card.getByText('没有找到匹配内容。')).toBeVisible();
  await expect(field).toHaveValue('下周');
  await card.getByRole('button', { name: '清除搜索' }).click();
  await expect(field).toBeFocused();
  await expect(card.getByText(/没有找到/)).toHaveCount(0);
  expect(reads).toEqual(['春天', '下周'].map(word => '?q=' + encodeURIComponent(word) + '&scope=all&limit=8'));
  expect(errors).toEqual([]);
});

test('the Home search card can recover in place from an unusable target', async ({ page, context }) => {
  const { errors } = await prepare(page, context, 320);
  const reply = result('春天');
  let calls = 0;
  await page.route(endpoint, route => route.fulfill({ json: ++calls === 1
    ? { ...reply, results: [{ ...note, target: null }] } : reply }));
  await page.goto(base + '/');
  const composer = page.locator('.home-composer input');
  await composer.fill('/search 春天');
  await composer.press('Enter');
  const card = page.getByRole('article', { name: '全站搜索' });
  await expect(card.getByRole('alert')).toContainText('搜索结果不完整');
  await expect(card.getByRole('searchbox')).toHaveValue('春天');
  await card.getByRole('button', { name: '重试' }).click();
  await expect(card.getByText(note.title, { exact: true })).toBeVisible();
  await expect(card.getByRole('alert')).toHaveCount(0);
  expect(calls).toBe(2);
  expect(errors).toEqual([]);
});

test('returning to the same keyword cannot reopen stale items while waiting for a fresh list', async ({ page, context }) => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  await page.route(endpoint, async route => {
    const query = new URL(route.request().url()).searchParams.get('q')!;
    if (query !== '春天') return route.fulfill({ json: empty(query) });
    const index = ++count;
    if (index === 1) return route.fulfill({ json: result(query) });
    if (index === 2) {
      await blocked;
      return route.fulfill({ status: 503, json: { error: '搜索暂时不可用' } });
    }
    return route.fulfill({ json: result(query, '更新后的春天计划') });
  });
  const { errors, dialog, field } = await open(page, context, 768);
  await field.fill('春天');
  const old = dialog.getByText(note.title, { exact: true });
  await expect(old).toBeVisible();
  try {
    await field.fill('春');
    await expect(old).toHaveCount(0);
    await field.fill('春天');
    await expect.poll(() => count).toBe(2);
    await expect(old).toHaveCount(0, { timeout: 1200 });
  } finally { release(); }
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(old).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(dialog.getByText('更新后的春天计划', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect({ count, errors }).toEqual({ count: 3, errors: [] });
});
