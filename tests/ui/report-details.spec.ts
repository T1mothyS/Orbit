import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const date = '2026-12-26';
const hash = 'a'.repeat(64);
const issue = {
  date, id: 'first', headline: '合成日报', excerpt: '本期摘要', source: 'cloud',
  deliveryStatus: 'RECEIVED', emailStatus: 'DISABLED', contentHash: hash,
  html: '<p>合成的第一期正文</p>',
};
const url = base + '/reports/' + date;
const detail = base + '/api/daily-reports/' + date + '?*';
const marker = () => Object.keys(localStorage)
  .filter(key => key.startsWith('orbit:report-reads:'))
  .flatMap(key => JSON.parse(localStorage.getItem(key)!));

test.beforeEach(async ({ context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await context.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin !== base || req.method() !== 'GET') return route.abort();
    return route.continue();
  });
});

for (const [name, status, change, search] of [
  ['incomplete result', 206, {}, '?source=cloud'],
  ['different publication day', 200, { date: '2026-12-25' }, ''],
  ['wrong source', 200, { source: 'local' }, '?source=cloud'],
  ['another edition', 200, { contentHash: 'b'.repeat(64) }, '?edition=' + hash],
  ['empty quote series', 200, {
    rich: true, dotUpdate: 0, stories: [{ title: '合成稿件', publisher: '合成', url: 'https://example.invalid', time: date + 'T00:00Z' }],
    market: { quotes: [{ name: '合成报价', symbol: 'HSI', provider: '合成', source: 'https://example.invalid', unit: '点', points: [] }], missing: [] },
  }, ''],
  ['truncated hour counts', 200, { hours: [-1, 0.5] }, ''],
  ['missing body', 200, { html: undefined }, ''],
] as const) {
  test(`report detail does not mark a failed first read for ${name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.setViewportSize({ width: 320, height: 600 });
    const calls: string[] = [];
    await page.route(detail, route => {
      const query = new URL(route.request().url()).searchParams;
      calls.push(query.get('view')!);
      const first = calls.length === 1;
      return route.fulfill({ status: first ? status : 200, json: { report: first ? { ...issue, ...change } : issue } });
    });
    await page.goto(url + search);
    const retry = page.getByRole('button', { name: '重试', exact: true });
    await expect(retry).toBeVisible();
    await expect(page.getByText('合成的第一期正文')).toHaveCount(0);
    expect(await page.evaluate(marker)).toEqual([]);
    if (name === 'another edition') {
      await page.evaluate(() => document.fonts.ready);
      await diagnosticScreenshot(page, { path: test.info().outputPath('edition-error-320.png'), animations: 'disabled' });
    }
    await retry.press('Enter');
    await expect(page.getByText('合成的第一期正文')).toBeVisible();
    await expect.poll(() => page.evaluate(marker)).toEqual(['first:' + hash]);
    expect(errors).toEqual([]);
    expect(calls).toEqual(['received', 'received']);
  });
}

async function refresh(page: Page) {
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: '刷新正文' }).press('Enter');
}

test('an invalid same-day menu cannot replace a confirmed report on refresh', async ({ page }) => {
  let calls = 0;
  await page.setViewportSize({ width: 390, height: 700 });
  await page.route(detail, route => {
    calls++;
    const bad = calls === 2;
    const report = bad
      ? { ...issue, id: 'new', html: '<p>未核对的内容</p>', contentHash: 'c'.repeat(64) }
      : issue;
    return route.fulfill({ json: { report, reports: bad ? [{ ...report, date: '2026-12-25' }] : [issue] } });
  });
  await page.goto(url + '?source=cloud');
  await expect(page.getByText('合成的第一期正文')).toBeVisible();
  await refresh(page);
  const warning = page.getByRole('alert');
  await expect(warning).toContainText('上次读取于');
  await expect(page.getByText('未核对的内容')).toHaveCount(0);
  await expect(page.getByText('合成的第一期正文')).toBeVisible();
  expect(await page.evaluate(marker)).toEqual(['first:' + hash]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('preserved-390.png'), animations: 'disabled' });
  await warning.getByRole('button', { name: '重试刷新' }).click();
  await expect(warning).toHaveCount(0);
  await expect(page.getByText('合成的第一期正文')).toBeVisible();
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false');
  expect(calls).toBe(3);
});

test('rich reading refresh checks the same received edition before replacing confirmed stories', async ({ page }) => {
  let calls = 0;
  await page.route(detail, route => {
    calls++;
    const wrong = calls === 2;
    const story = {
      title: wrong ? '不完整的加更' : '正式阅读内容',
      summary: '消息摘要', why: '阅读说明', publisher: '合成来源', time: date + 'T00:01:00Z', url: 'https://example.invalid/a',
    };
    const report = { ...issue, rich: true, dotUpdate: 0, html: '', stories: [story] };
    return route.fulfill({ status: wrong ? 206 : 200, json: { report, reports: [issue] } });
  });
  await page.goto(url + '?edition=' + hash);
  await expect(page.getByText('正式阅读内容').first()).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  const notice = page.getByRole('alert').filter({ hasText: '更新失败' });
  await expect(notice).toBeVisible();
  await expect(page.getByText('不完整的加更')).toHaveCount(0);
  await expect(page.getByText('正式阅读内容').first()).toBeVisible();
  await notice.getByRole('button', { name: '重试' }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByText('正式阅读内容').first()).toBeVisible();
  expect(calls).toBe(3);
});

test('edition selection rejects a list that cannot identify the current edition', async ({ page }) => {
  const selected = {
    ...issue, rich: true, dotUpdate: 0, html: '',
    stories: [{ title: '合成正刊', publisher: '合成来源', url: 'https://example.invalid', time: date + 'T02:00Z' }],
  };
  const extra = { ...issue, id: 'extra', dotUpdate: 1, contentHash: 'b'.repeat(64) };
  const later = { ...issue, id: 'later', dotUpdate: 2, contentHash: 'c'.repeat(64) };
  let calls = 0;
  await page.route(detail, route => {
    calls++;
    return route.fulfill({ json: { report: selected, reports: calls === 1 ? [extra, later] : [selected, extra] } });
  });
  await page.goto(url + '?edition=' + hash);
  const retry = page.getByRole('button', { name: '重试', exact: true });
  await expect(retry).toBeVisible();
  expect(await page.evaluate(marker)).toEqual([]);
  await retry.click();
  await expect(page.getByText('合成正刊').first()).toBeVisible();
  await expect(page.locator('.edition-picker')).toContainText('正刊');
  await expect.poll(() => page.evaluate(marker)).toEqual(['first:' + hash]);
});

for (const variant of ['source', 'id'] as const) {
  test('reader refresh keeps the confirmed ' + variant + ' for an otherwise matching rich edition', async ({ page }) => {
    const queries: URLSearchParams[] = [];
    await page.route(detail, route => {
      queries.push(new URL(route.request().url()).searchParams);
      const changed = queries.length === 2;
      const story = {
        title: changed ? '另一份合成稿件' : '当前合成稿件', summary: '本期摘要', why: '阅读说明',
        publisher: '合成来源', time: date + 'T00:01:00Z', url: 'https://example.invalid/a',
      };
      const report = { ...issue, rich: true, dotUpdate: 0, html: '', stories: [story],
        ...(changed ? { [variant]: variant === 'source' ? 'local' : 'another' } : {}) };
      return route.fulfill({ json: { report, reports: [report] } });
    });
    await page.goto(url + '?source=cloud&edition=' + hash);
    await expect(page.getByText('当前合成稿件').first()).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    const alert = page.getByRole('alert').filter({ hasText: '更新失败' });
    await expect(alert).toBeVisible();
    await expect(page.getByText('另一份合成稿件')).toHaveCount(0);
    await expect(page.getByText('当前合成稿件').first()).toBeVisible();
    await alert.getByRole('button', { name: '重试' }).click();
    await expect(alert).toHaveCount(0);
    expect(queries.map(q => [q.get('source'), q.get('edition')])).toEqual(Array(3).fill(['cloud', hash]));
    expect(await page.evaluate(marker)).toEqual(['first:' + hash]);
  });
}

test('reader refresh rejects an unconfirmed replacement without exposing a hidden first read', async ({ page }) => {
  const hidden = { ...issue, deliveryStatus: 'CANDIDATE', html: '<p>合成的未接收内容</p>' };
  const reports = [hidden, issue, hidden, { ...hidden, deliveryStatus: undefined }, null, { ...issue, shadow: true }, issue];
  let count = 0;
  await page.route(detail, route => route.fulfill({ json: { report: reports[count++] } }));
  await page.goto(url + '?source=cloud');
  await expect(page.getByText('找不到这一天的日报')).toBeVisible();
  await expect(page.getByText('合成的未接收内容')).toHaveCount(0);
  expect(await page.evaluate(marker)).toEqual([]);
  await page.reload();
  await expect(page.getByText('合成的第一期正文')).toBeVisible();
  const warning = page.getByRole('alert');
  for (let i = 0; i < 4; i++) {
    if (i === 0) await refresh(page);
    else await warning.getByRole('button', { name: '重试刷新' }).click();
    await expect.poll(() => count).toBe(3 + i);
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false');
    await expect(warning).toContainText('上次读取于');
    await expect(page.getByText('合成的第一期正文')).toBeVisible();
    await expect(page.getByText('合成的未接收内容')).toHaveCount(0);
  }
  await warning.getByRole('button', { name: '重试刷新' }).click();
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false');
  await expect(warning).toHaveCount(0);
  expect(count).toBe(reports.length);
  expect(await page.evaluate(marker)).toEqual(['first:' + hash]);
});

test('reader source menu includes a received local issue superseded by a newer candidate in the directory', async ({ page }) => {
  const local = { ...issue, source: 'local', html: '<p>合成的本地已收正文</p>' };
  const candidate = { ...local, id: 'candidate', deliveryStatus: 'CANDIDATE', html: '<p>本地候选</p>' };
  const cloud = { ...issue, id: 'second', html: '<p>合成的云端已收正文</p>' };
  await page.route(detail, route => {
    const report = new URL(route.request().url()).searchParams.get('source') === 'local' ? local : cloud;
    return route.fulfill({ json: { report, reports: [candidate, cloud] } });
  });
  await page.goto(url + '?source=local');
  await expect(page.getByText('合成的本地已收正文')).toBeVisible();
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await expect(page.getByRole('menuitemradio', { name: '本地' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: 'Cloud' }).click();
  await expect(page.getByText('合成的云端已收正文')).toBeVisible();
  await expect(page.getByText('本地候选')).toHaveCount(0);
});
