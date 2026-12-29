import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const endpoint = /\/api\/orbit\/ai-usage(?:\?.*)?$/;
const history = /\/api\/orbit\/ai-usage\/events\?/;
const amounts = { USD: null, CNY: null };
const summary = {
  requests: 0, tokenReports: 0, missingTokenRequests: 0, inputTokens: null, outputTokens: null, totalTokens: null,
  cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, estimated: amounts, providerReported: amounts,
  unknownCostRequests: 0, freeRequests: 0, unpricedRequests: 0,
};
const confirmed = { month: '2026-10', exchangeRate: 7.2, summary, byFeature: [], byConnectionModel: [] };
const url = base + '/settings/ai#ai-usage-pricing';
const group = (page: Page) => page.locator('#ai-usage-pricing');
const usage = (page: Page) => group(page).getByRole('button', { name: /^用量统计/ });
const events = (page: Page) => group(page).getByRole('button', { name: /^最近请求记录/ });

async function expand(button: Locator) {
  await expect(button).toBeVisible();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

test.beforeEach(async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
});

for (const [problem, body, status] of [
  ['missing totals', { month: '2026-10' }, 200],
  ['partial response', confirmed, 206],
  ['invalid connection', { ...confirmed, byConnectionModel: [null] }, 200],
  ['unconfirmed legacy cost', { rows: [{ source: 'chat', model: 'old', provider: 'openai', requests: 2, cost_reports: 1 }] }, 200],
] as const) {
  test('usage settings isolate ' + problem + ' and retain a rate draft during retry', async ({ page }) => {
    const errors: string[] = [], writes: string[] = [];
    let reads = 0, pricingReads = 0;
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => {
      if (!new URL(request.url()).pathname.startsWith('/api/orbit/ai-pricing')) return;
      if (request.method() === 'GET') pricingReads++;
      else writes.push(request.method());
    });
    await page.route(endpoint, route => ++reads === 1 ? route.fulfill({ status, json: body }) : route.fulfill({ json: confirmed }));
    await page.goto(url);
    const region = group(page);
    await expand(usage(page));
    await expect(region.getByRole('alert')).toContainText('AI 用量');
    await expect(usage(page)).toContainText('读取失败');
    await expect(events(page)).toHaveCount(0);
    await expect(region.getByText('该月暂无 AI 调用。', { exact: true })).toHaveCount(0);
    await expand(region.getByRole('button', { name: /^价格与汇率/ }));
    await region.getByRole('button', { name: /^参考汇率/ }).click();
    const rate = region.getByRole('spinbutton', { name: 'USD 兑 CNY 参考汇率' });
    await rate.fill('8.25');
    const before = pricingReads;
    const retry = region.getByRole('button', { name: '重试读取', exact: true });
    await retry.focus();
    await expect(retry).toBeInViewport({ ratio: 1 });
    if (status === 206) await diagnosticScreenshot(page, { path: test.info().outputPath('retry-usage.png'), animations: 'disabled' });
    await retry.press('Enter');
    await expect(region.getByText('该月暂无 AI 调用。', { exact: true })).toBeVisible();
    await expect(usage(page)).toBeFocused();
    await expect(rate).toHaveValue('8.25');
    expect(reads).toBe(2);
    expect(pricingReads).toBe(before);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('settings never load events for a month with a mismatched summary', async ({ page }) => {
  const lookups: string[] = [];
  let count = 0;
  await page.route(endpoint, route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    return route.fulfill({ json: { ...confirmed, month: month && ++count > 1 ? month : confirmed.month } });
  });
  await page.route(history, route => {
    lookups.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { events: [] } });
  });
  await page.goto(url);
  await expand(usage(page));
  await expand(events(page));
  const region = group(page);
  await expect(region).toContainText('该月暂无保留的请求明细。');
  await region.getByLabel('用量月份').fill('2026-09');
  await expect(region.getByRole('alert')).toContainText('AI 用量');
  await expect(events(page)).toHaveCount(0);
  expect(lookups).toEqual(['?month=2026-10&limit=50']);
  await region.getByRole('button', { name: '重试读取', exact: true }).click();
  await expect(region).toContainText('该月暂无保留的请求明细。');
  await expect(events(page)).toContainText('2026-09');
  expect(lookups).toEqual(['?month=2026-10&limit=50', '?month=2026-09&limit=50']);
});

test('a missing price snapshot affects only events and retries one read', async ({ page }) => {
  let summaries = 0, requests = 0;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
  await page.route(endpoint, route => {
    summaries++;
    return route.fulfill({ json: confirmed });
  });
  await page.route(history, route => route.fulfill({ json: { events: ++requests === 1 ? [{ id: 'broken' }] : [] } }));
  await page.goto(url);
  await expand(usage(page));
  await expand(events(page));
  const region = group(page);
  await expect(region.getByRole('alert')).toContainText('请求明细');
  await expect(region.locator('.ai-cost-totals')).toBeVisible();
  const retry = region.getByRole('button', { name: '重试读取', exact: true });
  await retry.focus();
  expect(await region.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await diagnosticScreenshot(page, { path: test.info().outputPath('retry-events.png'), animations: 'disabled' });
  await retry.press('Enter');
  await expect(region).toContainText('该月暂无保留的请求明细。');
  await expect(events(page)).toBeFocused();
  expect(summaries).toBe(1);
  expect(requests).toBe(2);
  expect(errors).toEqual([]);
});

test('legacy usage rows keep known costs without adding a connection or event history', async ({ page }) => {
  await page.route(endpoint, route => route.fulfill({ json: { rows: [{
    source: 'chat', model: '旧模型', provider: 'openai', requests: 2, cost_reports: 1, cost_usd: 0.125,
  }] } }));
  await page.goto(url);
  await expand(usage(page));
  const region = group(page);
  await expect(region).toContainText('对话 · 旧模型 · 2 次');
  await expect(region).toContainText('服务商回传 $0.125000');
  await expect(region.locator('.ai-cost-totals')).toHaveCount(0);
  await expect(events(page)).toHaveCount(0);
  await expect(region.getByRole('alert')).toHaveCount(0);
});

test.describe('account month on a device west of UTC', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  test('usage settings show device time without moving a recorded event into a different month', async ({ page }) => {
    const totals = { ...summary, requests: 1, missingTokenRequests: 1, providerReported: { CNY: null, USD: 0 } };
    const identity = { connectionId: 'demo', connectionName: '合成', providerType: 'openai', modelId: 'weekly' };
    const bill = { ...confirmed, summary: totals, byConnectionModel: [{ ...totals, ...identity, deleted: true }] };
    const event = {
      ...identity, id: 'month-start', createdAt: '2026-09-30T17:00:00Z', feature: 'chat', status: 'ok',
      costStatus: 'provider_reported', providerReportedCost: 0, providerReportedCurrency: 'USD',
      estimatedCost: null, estimatedCurrency: null, inputTokens: null, outputTokens: null, cacheReadTokens: null,
      cacheWriteTokens: null, reasoningTokens: null, pricingSnapshot: {
        mode: 'unknown', currency: null, inputRule: 'cache_included', reasoningRule: 'output_price', inputPer1m: null,
        outputPer1m: null, reasoningPer1m: null, cacheReadPer1m: null, cacheWritePer1m: null,
      },
    };
    const params: string[] = [];
    await page.route(endpoint, route => route.fulfill({ json: bill }));
    await page.route(history, route => {
      params.push(new URL(route.request().url()).search);
      return route.fulfill({ json: { events: [event] } });
    });
    await page.goto(url);
    await expand(events(page));
    await expect(events(page)).toContainText('2026-10');
    const view = group(page).locator('.settings-ai-events');
    await expect(view).toContainText('时间按本机显示');
    await expect(view.locator('time')).toHaveAttribute('datetime', event.createdAt);
    await expect(view.locator('time')).toContainText('2026/9/30 10:00:00');
    await expect(view).toContainText('回传 $0.00');
    expect(params).toEqual(['?month=2026-10&limit=50']);
  });
});

test('legacy usage keeps tiny positive charges distinct from a recorded zero and unknown charges', async ({ page }) => {
  const rows = [0.0000002, 0, null, 0.0000000002].map((cost, i) => ({
    source: 'chat', model: '示例' + i, provider: 'openai', requests: 1, cost_reports: cost === null ? 0 : 1, cost_usd: cost,
  }));
  await page.route(endpoint, route => route.fulfill({ json: { rows } }));
  await page.goto(url);
  await expand(usage(page));
  await expect(group(page).locator('.settings-usage-card p:last-child')).toHaveText([
    '服务商回传 $0.0000002', '服务商回传 $0.000000', '服务商回传 未知', '服务商回传 < $0.00000001',
  ]);
});
