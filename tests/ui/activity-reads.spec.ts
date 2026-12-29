import { checkAlert } from './contrast';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const path = base + '/project?view=statistics';
const live = base + '/api/orbit/statistics';
const preferences = base + '/api/orbit/preferences';
const frozen = base + '/api/orbit/activity-reports/reading';
const filters = { taskType: 'todo', reportSource: 'local' };

async function setup(context: BrowserContext, page: Page, width: number) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width < 430 ? 650 : 920 });
  return token;
}

async function savedReport(context: BrowserContext, page: Page) {
  const token = await setup(context, page, 390);
  const response = await context.request.get(live + '?period=week&date=2026-12-14&taskType=event&reportSource=cloud', {
    headers: { Authorization: 'Bearer ' + token },
  });
  expect(response.status()).toBe(200);
  const snapshot = await response.json();
  expect(snapshot.filters).toEqual({ taskType: 'event', reportSource: 'cloud' });
  return { id: 'reading', snapshot, snapshotHash: 'sample', rangeStart: snapshot.window.startAt,
    rangeEnd: snapshot.window.endAt, insights: [], insightError: null, deliveries: [] };
}

test('the live report cannot turn a missing preference response into all filters', async ({ context, page }) => {
  await setup(context, page, 320);
  let reads = 0;
  const queries: URLSearchParams[] = [];
  await page.route(preferences, route => route.fulfill({ json: reads++ === 0 ? {} : { statisticsFilters: filters } }));
  await page.route(live + '?*', route => {
    queries.push(new URL(route.request().url()).searchParams);
    return route.continue();
  });
  await page.goto(path);
  const hub = page.locator('.orbit-statistics');
  await expect(hub.getByRole('alert')).toContainText('统计');
  await expect(hub.getByText('正在读取个人活动…')).toHaveCount(0);
  await expect(hub.getByText('读取中…')).toHaveCount(0);
  await expect(hub.locator('.activity-overview-metrics')).toHaveCount(0);
  expect(queries).toHaveLength(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(hub.getByRole('heading', { name: '执行趋势' })).toBeVisible();
  expect(queries.map(q => Object.fromEntries(q))).toEqual([{ period: 'week', ...filters }]);
  expect(reads).toBe(2);
});

test('opening a frozen report does not depend on live defaults or duplicate the snapshot read', async ({ context, page }) => {
  const sample = await savedReport(context, page);
  const calls: string[] = [];
  await page.route(preferences, route => {
    calls.push('preferences');
    return route.fulfill({ status: 503, json: { error: '实时筛选暂不可用' } });
  });
  await page.route(frozen, route => {
    calls.push('snapshot');
    return route.fulfill({ json: sample });
  });
  await page.route(frozen + '/current', route => {
    calls.push('current');
    return route.fulfill({ json: { changed: true } });
  });
  await page.goto(path + '&report=reading');
  await expect(page.getByText('已保存快照', { exact: true })).toBeVisible();
  await expect(page.getByText(/数据已变化，当前展示已保存快照/)).toBeVisible();
  await expect(page.getByText('实时筛选暂不可用')).toHaveCount(0);
  expect(calls).toEqual(['snapshot', 'current']);
});

test('a saved report must identify the selection before the page offers any actions', async ({ context, page }) => {
  const sample = await savedReport(context, page);
  let reads = 0;
  const currentReads: string[] = [];
  await page.route(frozen, route => route.fulfill({ json: ++reads === 1 ? { ...sample, id: 'other' } : sample }));
  await page.route('**/api/orbit/activity-reports/*/current', route => {
    currentReads.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { changed: false } });
  });
  await page.goto(path + '&report=reading');
  const hub = page.locator('.orbit-statistics');
  await expect(hub.getByRole('alert')).toContainText('报告');
  await expect(hub.getByRole('button', { name: '保存事实报告' })).toHaveCount(0);
  expect(currentReads).toEqual([]);
  await hub.getByRole('button', { name: '重试读取', exact: true }).click();
  await expect(hub.getByText('已保存快照', { exact: true })).toBeVisible();
  await expect.poll(() => currentReads).toEqual(['/api/orbit/activity-reports/reading/current']);
});

test('a live refresh keeps the last dated reading and blocks actions until a complete result', async ({ context, page }) => {
  await setup(context, page, 320);
  let reads = 0;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route(live + '?*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    reads++;
    if (reads === 2) return route.fulfill({ status: 206, json: data });
    if (reads === 3) return route.fulfill({ json: { ...data, activity: { ...data.activity, daily: null } } });
    return route.fulfill({ response });
  });
  await page.goto(path);
  const hub = page.locator('.orbit-statistics');
  const save = hub.getByRole('button', { name: '保存事实报告' });
  await expect(save).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  const error = hub.getByRole('alert').filter({ hasText: '上次读取' });
  await expect(error).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(hub.getByRole('heading', { name: '执行趋势' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('activity-reading-320.png'), animations: 'disabled' });
  await error.getByRole('button', { name: '重试读取', exact: true }).click();
  await expect.poll(() => reads).toBe(3);
  await expect(error).toBeVisible();
  await expect(save).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(save).toBeEnabled();
  await expect(error).toHaveCount(0);
  expect(reads).toBe(4);
  expect(errors).toEqual([]);
});

test('a frozen report keeps its facts if the live change check is unavailable', async ({ context, page }) => {
  const sample = await savedReport(context, page);
  let snapshots = 0, checks = 0;
  await page.route(frozen, route => {
    snapshots++;
    return route.fulfill({ json: sample });
  });
  await page.route(frozen + '/current', route => route.fulfill({
    json: ++checks === 1 ? { changed: 'no' } : { changed: true },
  }));
  await page.goto(path + '&report=reading');
  const hub = page.locator('.orbit-statistics');
  const preview = hub.getByRole('button', { name: '预览并发送周报' });
  await expect(hub.getByText('已保存快照', { exact: true })).toBeVisible();
  await expect(hub.getByRole('alert')).toContainText('最新数据暂时无法核对');
  await expect(preview).toBeDisabled();
  await hub.getByRole('button', { name: '重新核对', exact: true }).click();
  await expect(hub.getByText(/数据已变化，当前展示已保存快照/)).toBeVisible();
  await expect(preview).toBeEnabled();
  expect([snapshots, checks]).toEqual([1, 2]);
});

test('late confirmation that a report was current cannot clear a more recent change', async ({ context, page }) => {
  const sample = await savedReport(context, page);
  const checkUrl = frozen + '/current';
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(frozen, route => route.fulfill({ json: sample }));
  await page.route(checkUrl, async route => {
    await held;
    await route.fulfill({ json: { changed: false } });
  });
  const first = page.waitForRequest(checkUrl);
  await page.goto(path + '&report=reading');
  const pending = await first;
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(page.getByText(/数据已变化，当前展示已保存快照/)).toBeVisible();
  } finally { release(); }
  await pending.response();
  const hub = page.locator('.orbit-statistics');
  await hub.getByRole('button', { name: /完成.*查看明细/ }).first().click();
  await expect(hub.getByText(/数据已变化，当前展示已保存快照/)).toHaveCount(1);
});

test('a late preview from the previous selection cannot open over another period', async ({ context, page }) => {
  await setup(context, page, 1440);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const queue = base + '/api/orbit/activity-reports';
  const calls: string[] = [];
  let snapshot: Record<string, unknown> | undefined;
  await page.route(live + '?*', async route => {
    const result = await route.fetch();
    snapshot ??= await result.json();
    return route.fulfill({ response: result });
  });
  await page.route(queue + '**', async route => {
    const request = route.request();
    calls.push(request.url());
    if (request.method() !== 'POST' || request.url() !== queue) return route.abort();
    const { from, to } = request.postDataJSON();
    await held;
    return route.fulfill({ json: { id: 'mocked-preview', rangeStart: from, rangeEnd: to, snapshot,
      snapshotHash: 'sample', insights: [], insightError: null } });
  });
  await page.goto(path);
  const hub = page.locator('.orbit-statistics');
  const first = page.waitForRequest(queue);
  await hub.getByRole('button', { name: '预览并发送周报' }).click();
  const post = await first;
  try {
    await hub.getByRole('button', { name: '月', exact: true }).click();
    await expect(page).toHaveURL(/period=month/);
    await expect(hub.getByRole('heading', { name: '执行趋势' })).toBeVisible();
  } finally { release(); }
  await post.response();
  await expect(hub.getByRole('button', { name: '保存事实报告' })).toBeEnabled();
  await expect(hub.getByRole('region', { name: '周报发送预览' })).toHaveCount(0);
  await expect(hub.getByText('已保存快照', { exact: true })).toHaveCount(0);
  expect(calls).toEqual([queue]);
});

test('a live window must correspond to the selected period even for overlapping dates', async ({ context, page }) => {
  await setup(context, page, 390);
  let requests = 0;
  await page.route(live + '?*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    expect(data.window.period).toBe('week');
    requests++;
    await route.fulfill({ json: { ...data, window: { ...data.window, period: 'month' } } });
  });
  await page.goto(path);
  const hub = page.locator('.orbit-statistics');
  await expect(hub.getByRole('alert')).toContainText('报告');
  await expect(hub.getByRole('button', { name: '保存事实报告' })).toHaveCount(0);
  expect(requests).toBe(1);
});

test('only a complete matching preview is shown for the selected facts and filters', async ({ context, page }) => {
  const report = await savedReport(context, page);
  const calls: string[] = [], queue = base + '/api/orbit/activity-reports';
  const { snapshot } = report;
  await page.route(preferences, route => route.fulfill({ json: { statisticsFilters: snapshot.filters } }));
  await page.route(live + '?*', route => route.fulfill({ json: snapshot }));
  await page.route(queue + '**', route => {
    const req = route.request();
    calls.push(req.method() + ' ' + new URL(req.url()).pathname);
    if (req.url() === frozen + '/current' && req.method() === 'GET') return route.fulfill({ json: { changed: false } });
    if (req.method() !== 'POST' || req.url() !== queue) return route.abort();
    expect(req.postDataJSON()).toEqual({
      period: 'custom', from: report.rangeStart, to: report.rangeEnd, ...snapshot.filters,
    });
    if (calls.length === 1) return route.fulfill({ status: 206, json: report });
    if (calls.length === 2) return route.fulfill({ json: { ...report, snapshot: { ...snapshot, filters } } });
    return route.fulfill({ json: report });
  });
  await page.goto(path + '&date=2026-12-14');
  const hub = page.locator('.orbit-statistics');
  const button = hub.getByRole('button', { name: '预览并发送周报' });
  const preview = hub.getByRole('region', { name: '周报发送预览' });
  for (const n of [1, 2]) {
    await button.click();
    await expect(hub.getByRole('alert')).toContainText('报告');
    await expect(preview).toHaveCount(0);
    await expect(hub.getByText('已保存快照', { exact: true })).toHaveCount(0);
    expect(calls).toHaveLength(n);
  }
  await button.click();
  await expect(preview).toBeVisible();
  await expect(hub.getByRole('alert')).toHaveCount(0);
  await expect.poll(() => calls).toEqual([
    ...Array(3).fill('POST /api/orbit/activity-reports'),
    'GET /api/orbit/activity-reports/reading/current',
  ]);
  await preview.getByRole('button', { name: '取消', exact: true }).click();
  await expect(preview).toHaveCount(0);
  expect(calls).toHaveLength(4);
});

for (const [width, theme] of [[320, 'light'], [390, 'dark'], [1440, 'light']] as const) {
  test('report read feedback wraps and returns keyboard focus after retry at ' + width, async ({ context, page }) => {
    await setup(context, page, width);
    await context.addInitScript(value => localStorage.setItem('theme', value), theme);
    let reads = 0;
    const detail = '暂时读不到统计筛选。' + 'x'.repeat(55);
    await page.route(preferences, route => ++reads === 1
      ? route.fulfill({ status: 503, json: { error: detail } })
      : route.fulfill({ json: { statisticsFilters: filters } }));
    await page.goto(path);
    const alert = page.locator('.orbit-statistics').getByRole('alert');
    await expect(alert).toContainText(detail);
    await page.evaluate(() => document.fonts.ready);
    const colors = await alert.evaluate(node => {
      const line = node.querySelector(':scope > span') ?? node;
      let surface: Element | null = line;
      while (surface && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
      const foreground = getComputedStyle(line).color;
      const background = surface ? getComputedStyle(surface).backgroundColor : '';
      return { foreground, background, fits: node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth };
    });
    console.log('report feedback', width, theme, colors);
    await diagnosticScreenshot(page, { path: test.info().outputPath('report-error-' + width + '.png'), animations: 'disabled' });
    expect(colors.fits).toBe(true);
    await checkAlert(alert, 'report feedback ' + width);
    const retry = alert.getByRole('button', { name: '重试读取', exact: true });
    if (width < 768) expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await retry.press('Enter');
    await expect(page.getByRole('heading', { name: '个人活动报告', exact: true })).toBeFocused();
    await expect(page.getByRole('heading', { name: '执行趋势' })).toBeVisible();
    expect(reads).toBe(2);
  });
}

test('report change notices cannot erase failed verification for an open preview', async ({ context, page }) => {
  const sample = await savedReport(context, page);
  const requests: string[] = [];
  let checks = 0;
  await page.route(base + '/api/orbit/activity-reports**', route => {
    const req = route.request();
    requests.push(req.method() + ' ' + req.url());
    if (req.method() !== 'GET') return route.abort();
    if (req.url() === frozen) return route.fulfill({ json: sample });
    if (req.url() !== frozen + '/current') return route.abort();
    if (++checks === 2) return route.fulfill({ status: 503, json: { error: '未能核对最新数据' } });
    return route.fulfill({ json: { changed: false } });
  });
  await page.goto(path + '&report=reading');
  const hub = page.locator('.orbit-statistics');
  const preview = hub.getByRole('button', { name: '预览并发送周报' });
  await expect.poll(() => checks).toBe(1);
  await preview.click();
  const confirm = hub.getByRole('button', { name: '确认发送这份报告' });
  await expect(confirm).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const alert = hub.getByRole('alert').filter({ hasText: '最新数据暂时无法核对' });
  await expect(alert).toBeVisible();
  await expect(confirm).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(hub.getByText(/数据已变化，当前展示已保存快照/)).toBeVisible();
  await expect(confirm).toBeDisabled();
  await expect(preview).toBeDisabled();
  await expect(alert).toBeVisible();
  expect(checks).toBe(2);
  await alert.getByRole('button', { name: '重新核对' }).press('Enter');
  await expect(alert).toHaveCount(0);
  await expect(confirm).toBeEnabled();
  expect(requests).toEqual(['GET ' + frozen, ...Array(3).fill('GET ' + frozen + '/current')]);
  await hub.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirm).toHaveCount(0);
});

test('report first verification keeps actions disabled while a newer notification arrives', async ({ context, page }) => {
  const sample = await savedReport(context, page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let checks = 0;
  await page.route(frozen, route => route.fulfill({ json: sample }));
  await page.route(frozen + '/current', async route => {
    checks++;
    await held;
    return route.fulfill({ json: { changed: false } });
  });
  await page.goto(path + '&report=reading');
  const hub = page.locator('.orbit-statistics');
  const preview = hub.getByRole('button', { name: '预览并发送周报' });
  const changed = hub.getByText(/数据已变化，当前展示已保存快照/);
  try {
    await expect.poll(() => checks).toBe(1);
    await expect(preview).toBeDisabled();
    await expect(hub.getByRole('button', { name: '保存事实报告' })).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(changed).toBeVisible();
    await expect(preview).toBeDisabled();
  } finally { release(); }
  await expect(preview).toBeEnabled();
  await expect(changed).toBeVisible();
  expect(checks).toBe(1);
});

for (const width of [320, 390, 1440]) {
  test('saved report rows keep their layout on direct entry and after a report at ' + width, async ({ context, page }) => {
    const sample = await savedReport(context, page);
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: width === 390 ? 'dark' : 'light' });
    const history = base + '/settings/statistics/history';
    await page.route(base + '/api/orbit/activity-reports', route =>
      route.fulfill({ json: { reports: [sample, { ...sample, id: 'another' }] } }));
    await page.route(frozen, route => route.fulfill({ json: sample }));
    await page.route(frozen + '/current', route => route.fulfill({ json: { changed: false } }));
    const list = page.locator('.statistics-saved-list');
    const layout = async (stage: string) => {
      await expect(list.getByRole('link')).toHaveCount(2);
      await expect(list).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const rows = await list.getByRole('listitem').evaluateAll(items => items.map(item => {
        const style = getComputedStyle(item);
        return {
          spacing: [style.paddingBlockStart, style.paddingBlockEnd],
          border: style.borderBottomWidth,
          wrap: style.overflowWrap,
          fits: item.scrollWidth <= item.clientWidth + 1,
        };
      }));
      const look = { spacing: ['16px', '16px'], border: '1px', wrap: 'anywhere', fits: true };
      expect.soft(rows, stage + ' saved reports').toEqual([look, look]);
      await diagnosticScreenshot(page, {
        path: test.info().outputPath('saved-' + stage + '-' + width + '.png'), animations: 'disabled',
      });
      return rows;
    };
    await page.goto(history);
    const initial = await layout('first');
    await list.getByRole('link').first().click();
    await expect(page.getByText('已保存快照', { exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(history);
    expect(await layout('return')).toEqual(initial);
  });
}
