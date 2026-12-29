import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const list = base + '/api/daily-reports?*';
const first = {
  date: '2026-12-26', id: 'first', headline: '合成正式内容', excerpt: '周六的摘要', source: 'cloud',
  deliveryStatus: 'RECEIVED', emailStatus: 'DISABLED', updatedAt: '2026-12-26T08:00:00+08:00',
  dotUpdate: 1, contentHash: 'a'.repeat(64), hours: Array(24).fill(1),
};
const other = { ...first, id: 'regular', dotUpdate: 0, contentHash: 'b'.repeat(64), headline: '早间刊期' };
const past = { ...first, id: 'earlier', contentHash: 'c'.repeat(64), date: '2026-12-25', headline: '早间科技' };

test.beforeEach(async ({ context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base || url.pathname.startsWith('/api/notifications/') && request.method() !== 'GET') return route.abort();
    return route.continue();
  });
});

async function neutral(page: Page) {
  await expect(page.getByText(/正式日报|候选对照|新版预览|未公开测试标题/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /日报范围|切换范围|候选|新版预览/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: '日报', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

test('report list stays neutral through pending, failing, empty and old links', async ({ page }) => {
  const calls: string[] = [];
  let proceed!: () => void;
  const wait = new Promise<void>(resolve => { proceed = resolve; });
  await page.route(list, async route => {
    calls.push(new URL(route.request().url()).searchParams.get('view') || '');
    await wait;
    return calls.length === 1 ? route.fulfill({ status: 503, json: { error: '合成服务忙' } }) :
      route.fulfill({ json: { dot: true, reports: [] } });
  });
  await page.setViewportSize({ width: 320, height: 610 });
  try {
    await page.goto(base + '/reports?shadow=1&view=candidates');
    await expect(page).toHaveURL(base + '/reports');
    await expect(page.getByText('正在加载日报…')).toBeVisible();
    await neutral(page);
  } finally { proceed(); }
  await expect(page.getByRole('alert')).toContainText('合成服务忙');
  await neutral(page);
  await page.getByRole('button', { name: '重试', exact: true }).press('Enter');
  await expect(page.getByText('还没有日报', { exact: true })).toBeVisible();
  await neutral(page);
  await expect(page.getByRole('link', { name: '日报设置' })).toBeVisible();
  expect(calls).toEqual(['received', 'received']);
});

for (const [label, status, data] of [
  ['incomplete', 206, { reports: [first] }], ['not final', 202, { reports: [] }], ['missing', 200, {}],
  ['unconfirmed', 200, { success: false, reports: [first] }], ['wrong page', 200, { offset: 7, reports: [first] }],
  ['bad date', 200, { reports: [{ ...first, date: '2026-02-29' }] }],
] as const) {
  test('report list rejects an invalid first response and reconnects: ' + label, async ({ page }) => {
    const methods: string[] = [];
    await page.route(list, route => {
      methods.push(route.request().method());
      return methods.length === 1 ? route.fulfill({ status, json: data }) : route.fulfill({ json: {
        dot: true, reports: [first, other,
          { ...past, deliveryStatus: 'CANDIDATE', headline: '未公开测试标题' },
          { ...past, shadow: true, headline: '未公开测试标题' }],
      } });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '/reports?view=shadow');
    await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
    await expect(page.getByText('还没有日报')).toHaveCount(0);
    await expect(page.getByText(first.headline)).toHaveCount(0);
    await neutral(page);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.locator('.daily-report-featured-open')).toBeVisible();
    await expect(page.getByText(other.headline, { exact: true })).toBeVisible();
    await neutral(page);
    expect(methods).toEqual(['GET', 'GET']);
  });
}

test('failed archive paging retains the query, retries the same position and appends each issue once', async ({ page }) => {
  const offsets: number[] = [];
  await page.setViewportSize({ width: 390, height: 720 });
  await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
  await page.route(list, route => {
    offsets.push(Number(new URL(route.request().url()).searchParams.get('offset')));
    if (offsets.length === 1) return route.fulfill({ json: { dot: true, reports: [first, other], hasMore: true } });
    if (offsets.length === 2) return route.fulfill({ status: 206, json: { reports: [past] } });
    return route.fulfill({ json: { dot: true, reports: [other, past], offset: 2, hasMore: false } });
  });
  await page.goto(base + '/reports');
  const search = page.getByPlaceholder('搜索往期');
  await search.fill('早间');
  await page.getByRole('button', { name: /加载更多/ }).click();
  await expect(page.getByRole('alert')).toContainText('上次读取于');
  const retry = page.getByRole('alert').getByRole('button', { name: '重试' });
  await expect(retry).toBeInViewport({ ratio: 0.95 });
  expect((await retry.boundingBox())!.y).toBeGreaterThan((await search.boundingBox())!.y);
  await expect(page.getByRole('button', { name: /加载更多/ })).toHaveCount(0);
  await expect(search).toHaveValue('早间');
  await expect(page.getByText(other.headline, { exact: true })).toHaveCount(1);
  await expect(page.getByText(past.headline, { exact: true })).toHaveCount(0);
  await neutral(page);
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('archive-retry-390.png'), animations: 'disabled' });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText(past.headline, { exact: true })).toBeVisible();
  await expect(page.getByText(other.headline, { exact: true })).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(search).toHaveValue('早间');
  expect(offsets).toEqual([0, 2, 2]);
});

test('archive offers another page after an entirely filtered first batch', async ({ page }) => {
  const positions: string[] = [];
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route(list, route => {
    positions.push(new URL(route.request().url()).searchParams.get('offset')!);
    return route.fulfill({ json: positions.length === 1 ? {
      dot: false, reports: [{ ...first, shadow: true }], hasMore: true, total: 2,
    } : { dot: false, reports: [other], hasMore: false, total: 2 } });
  });
  await page.goto(base + '/reports');
  await expect(page.getByText('本页没有可展示的日报')).toBeVisible();
  await expect(page.getByText(first.headline)).toHaveCount(0);
  await expect(page.getByRole('link', { name: '日报设置' })).toHaveCount(0);
  await neutral(page);
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('archive-filtered-320.png'), animations: 'disabled' });
  const more = page.getByRole('button', { name: /加载更多/ });
  expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await more.press('Enter');
  await expect(page.locator('.daily-report-featured-open')).toContainText(other.headline);
  await expect(page.getByRole('button', { name: /加载更多/ })).toHaveCount(0);
  expect(positions).toEqual(['0', '1']);
});

test('old archive summaries without mail metadata remain readable and do not claim mail delivery', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.name));
  await page.setViewportSize({ width: 1440, height: 900 });
  const old = { id: 'old', date: first.date, deliveryStatus: 'RECEIVED', headline: '合成旧刊' };
  await page.route(list, route => route.fulfill({ json: { reports: [old, { ...old, id: 'past', date: past.date }] } }));
  await page.goto(base + '/reports');
  await expect(page.locator('.daily-report-featured-open')).toContainText(old.headline);
  await expect(page.locator('.daily-report-card-open')).toContainText(old.headline);
  await expect(page.locator('.daily-report-email-status, .daily-report-retry-button')).toHaveCount(0);
  await expect(page.getByText(/undefined|Invalid Date/)).toHaveCount(0);
  await expect(page.getByText('更新时间待核对', { exact: false })).toHaveCount(2);
  await neutral(page);
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('archive-legacy-1440.png'), animations: 'disabled' });
  expect(problems).toEqual([]);
});

test('archive restores the search and reader focus changed after a paging failure', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.route(list, route => new URL(route.request().url()).searchParams.get('offset') === '0'
    ? route.fulfill({ json: { reports: [first, other], hasMore: true, dot: true } })
    : route.fulfill({ status: 503, json: { error: '合成暂时不可用' } }));
  await page.route(base + '/api/daily-reports/' + first.date + '?*', route =>
    route.fulfill({ json: { report: { ...other, html: '<p>合成的早间刊期</p>' } } }));
  await page.goto(base + '/reports');
  const search = page.getByPlaceholder('搜索往期');
  await search.fill('早');
  await page.getByRole('button', { name: /加载更多/ }).click();
  await expect(page.getByRole('alert')).toContainText('上次读取于');
  await search.fill('早间刊期');
  const article = page.locator('.daily-report-card-open');
  await article.press('Enter');
  await expect(page.getByText('合成的早间刊期')).toBeVisible();
  await page.getByRole('button', { name: '返回日报列表' }).click();
  await expect(search).toHaveValue('早间刊期');
  await expect(article).toBeFocused();
});
