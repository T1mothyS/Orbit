import { expect, test } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const list = base + '/api/library?*';
const item = {
  id: 'demo', title: '合成知识卡', summary: '普通条目', tags: ['演示'], type: 'knowledge',
  kind: 'fragment', status: 'active', updatedAt: '2026-12-25T12:00:00Z',
};
const good = { items: [item], total: 1, sort: 'created_desc', page: 1, pageSize: 100 };

test.beforeEach(async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await context.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin !== base || req.method() !== 'GET') return route.abort();
    return route.continue();
  });
  await page.route(base + '/api/library/preferences', route =>
    route.fulfill({ json: { preference: { sort: 'created_desc' } } }));
});

for (const [caseName, status, json] of [
  ['missing list', 200, {}],
  ['partial result', 206, good],
  ['wrong order', 200, { ...good, sort: 'title_asc' }],
  ['bad card', 200, { ...good, items: [{ ...item, tags: {} }] }],
] as const) {
  test(`library list distinguishes ${caseName} from no results and retries only the read`, async ({ page }) => {
    const requests: string[] = [], errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.setViewportSize({ width: 320, height: 580 });
    await page.route(list, route => {
      requests.push(route.request().url());
      return route.fulfill(requests.length === 1 ? { status, json } : { json: good });
    });
    await page.goto(base + '/library');
    const retry = page.getByRole('button', { name: '重试', exact: true });
    await expect(retry).toBeVisible();
    await expect(page.getByText('还没有符合条件的内容')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '打开 合成知识卡' })).toHaveCount(0);
    await expect(page.getByText(/显示 \d+ 条，共/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (caseName === 'missing list') {
      await page.evaluate(() => document.fonts.ready);
      await diagnosticScreenshot(page, { path: test.info().outputPath('invalid-320.png'), animations: 'disabled' });
    }
    await retry.press('Enter');
    await expect(page.getByRole('button', { name: '打开 合成知识卡' })).toBeVisible();
    await expect(page.getByText('显示 1 条，共 1 条')).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(errors).toEqual([]);
  });
}

test('the current library filter alone recovers after a lost connection', async ({ page }) => {
  const kinds: string[] = [];
  await page.route(list, route => {
    const kind = new URL(route.request().url()).searchParams.get('kind')!;
    kinds.push(kind);
    if (kind === 'all') return route.fulfill({ json: good });
    if (kinds.length === 2) return route.abort('internetdisconnected');
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(base + '/library');
  await expect(page.getByText('合成知识卡')).toBeVisible();
  await page.getByRole('button', { name: '筛选与排序' }).click();
  await page.getByRole('combobox', { name: '筛选内容形态' }).click();
  await page.getByRole('option', { name: '正式知识' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
  await expect(page.getByText('合成知识卡')).toHaveCount(0);
  await expect(page.getByText('还没有符合条件的内容')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('还没有符合条件的内容')).toBeVisible();
  await expect(page.getByText('显示 0 条，共 0 条')).toBeVisible();
  expect(kinds).toEqual(['all', 'article', 'article']);
});

test('library list keeps the existing nested failure message from the service', async ({ page }) => {
  await page.route(list, route => route.fulfill({
    status: 503, json: { success: false, error: { code: 'LIBRARY_ERROR', message: '合成列表暂不可用' } },
  }));
  await page.goto(base + '/library');
  await expect(page.getByText('合成列表暂不可用', { exact: false })).toBeVisible();
  await expect(page.getByText('还没有符合条件的内容')).toHaveCount(0);
});

test('a slow library page cannot overwrite the newly saved order', async ({ page }) => {
  const sorts: string[] = [], writes: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let settled = false;
  const observe = (request: import('@playwright/test').Request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/library' && url.searchParams.get('sort') === 'created_desc') settled = true;
  };
  page.on('requestfinished', observe);
  page.on('requestfailed', observe);
  await page.route(base + '/api/library/preferences', route => {
    if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true, preference: { sort: writes.length ? 'title_asc' : 'created_desc' } } });
  });
  await page.route(list, async route => {
    const sort = new URL(route.request().url()).searchParams.get('sort')!;
    sorts.push(sort);
    if (sort === 'created_desc') await gate;
    const title = sort === 'created_desc' ? '等待中的旧列表' : '新顺序';
    await route.fulfill({ json: { ...good, sort, items: [{ ...item, title }] } });
  });
  try {
    await page.goto(base + '/library');
    await expect.poll(() => sorts).toEqual(['created_desc']);
    await page.getByRole('button', { name: '筛选与排序' }).click();
    await page.getByRole('combobox', { name: '知识库排序' }).click();
    await page.getByRole('option', { name: '名称正序', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '打开 新顺序' })).toBeVisible();
  } finally { release(); }
  await expect.poll(() => settled).toBe(true);
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(page.getByRole('button', { name: '打开 新顺序' })).toBeVisible();
  await expect(page.getByText('等待中的旧列表')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(sorts).toEqual(['created_desc', 'title_asc']);
  expect(writes).toEqual([{ sort: 'title_asc' }]);
});
