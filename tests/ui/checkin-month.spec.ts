import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { base, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const open = base + '/checkin?view=statistics';
const url = base + '/api/checkin/month*';
const month = '2032-02', now = '2032-03-01T02:00:00.000Z';
const config = { ...CHECKIN_DEFAULT, name: '每天读书' };
const project = { id: 'rev', projectId: 'book', config, timezone: 'Asia/Shanghai', effectiveAt: now, createdAt: now };
function blank(date = month, size = 29) {
  const days = Array.from({ length: size }, (_, index) => ({
    day: date + '-' + String(index + 1).padStart(2, '0'), scheduled: 0, planned: 0,
    completed: 0, incomplete: 0, offTarget: 0, missed: 0, adHoc: 0,
  }));
  return { month: date, currentMonth: '2032-03', days, tracks: [], planned: 0, completed: 0,
    perfectDays: 0, currentStreak: 0, longestStreak: 0, adHoc: 0, totalRecords: 0 };
}
function selected(projectId = 'book') {
  const summary = { ...blank(), planned: 1, completed: 1, perfectDays: 1, totalRecords: 1, longestStreak: 1 };
  Object.assign(summary.days[28], { scheduled: 1, planned: 1, completed: 1 });
  const track = { projectId, name: projectId === 'book' ? config.name : '旧项目', days: summary.days,
    planned: 1, completed: 1, currentStreak: 0, longestStreak: 1, trend: { unit: '页', points: [{ day: '2032-02-29', value: 6 }] } };
  return { ...summary, tracks: [track] };
}
async function prepare(page: Page, context: BrowserContext, width: number) {
  await setup(context, page, width, width === 320 ? 'dark' : 'light');
  await page.clock.setFixedTime(new Date(now));
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.name));
  page.on('request', request => {
    if (request.url().startsWith(base + '/api/checkin/') && request.method() !== 'GET') problems.push(request.method());
  });
  await page.route(base + '/api/checkin/projects', route => route.fulfill({ json: { projects: [project] } }));
  return problems;
}
const overview = (page: Page) => page.getByRole('region', { name: '月度总览' });
const retry = (page: Page) => page.getByRole('button', { name: '重试', exact: true });
const focus = (page: Page) => page.getByRole('slider', { name: '选择日期查看完成明细' });

for (const [reason, status, response] of [
  ['empty object', 200, {}],
  ['partial', 206, selected()],
  ['missing leap day', 200, { ...selected(), days: selected().days.slice(0, -1) }],
  ['wrong month', 200, blank('2032-01', 31)],
  ['wrong project', 200, selected('yesterday')],
] as const) {
  test('an incomplete monthly chart offers a scoped retry for ' + reason, async ({ page, context }) => {
    const problems = await prepare(page, context, 390);
    const requests: string[] = [];
    await page.route(url, route => {
      requests.push(new URL(route.request().url()).search);
      return route.fulfill(requests.length === 1 ? { status, json: response } : { json: selected() });
    });
    await page.goto(open + '&month=' + month + '&project=book');
    await expect(retry(page)).toBeVisible({ timeout: 3500 });
    await expect(overview(page)).toHaveCount(0);
    await expect(page.getByText('旧项目')).toHaveCount(0);
    await expect(page.getByText('这个月暂无项目记录')).toHaveCount(0);
    await retry(page).press('Enter');
    await expect(overview(page)).toContainText('100%');
    await expect(focus(page)).toHaveAttribute('aria-valuemax', '29');
    await expect(page.getByRole('img', { name: '本月数值走势' })).toBeVisible();
    expect(requests).toEqual(Array(2).fill('?month=2032-02&projectId=book'));
    expect(problems).toEqual([]);
  });
}

test('the current chart rejects a complete but older month and recovers online', async ({ page, context }) => {
  const problems = await prepare(page, context, 1440);
  let reads = 0;
  await page.route(url, route => route.fulfill({ json: ++reads === 1 ? blank() : blank('2032-03', 31) }));
  await page.goto(open);
  await expect(retry(page)).toBeVisible({ timeout: 3500 });
  await expect(overview(page)).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('这个月暂无项目记录')).toBeVisible();
  await expect(focus(page)).toHaveAttribute('aria-valuemax', '31');
  await expect(page.getByRole('button', { name: '下个月' })).toBeDisabled();
  expect(reads).toBe(2);
  expect(problems).toEqual([]);
});

test('refresh failures retain the chart cursor only for the same month and filter', async ({ page, context }) => {
  const problems = await prepare(page, context, 320);
  let reads = 0;
  await page.route(url, route => {
    const february = new URL(route.request().url()).searchParams.get('month') === month;
    return ++reads === 2 || !february
      ? route.fulfill({ status: 503, json: { error: '明细暂时不可用' } }) : route.fulfill({ json: selected() });
  });
  await page.goto(open + '&month=' + month + '&project=book');
  await focus(page).press('Home');
  await focus(page).press('ArrowRight');
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(retry(page)).toBeVisible();
  await expect(page.getByText('明细暂时不可用')).toBeVisible();
  await expect(page.getByText(/上次读取于/)).toBeVisible({ timeout: 3500 });
  await expect(focus(page)).toHaveAttribute('aria-valuenow', '2');
  await diagnosticScreenshot(page, { path: test.info().outputPath('month-retry-320.png'), animations: 'disabled' });
  await retry(page).scrollIntoViewIfNeeded();
  await expect(page.getByText('明细暂时不可用')).toBeInViewport();
  await diagnosticScreenshot(page, { path: test.info().outputPath('month-notice-320.png'), animations: 'disabled' });
  await retry(page).click();
  await expect(retry(page)).toHaveCount(0);
  await expect(focus(page)).toHaveAttribute('aria-valuenow', '2');
  await page.getByRole('button', { name: '上个月' }).press('Enter');
  await expect(page).toHaveURL(/month=2032-01/);
  await expect(retry(page)).toBeVisible();
  await expect(overview(page)).toHaveCount(0);
  await expect(page.getByText(/上次读取于/)).toHaveCount(0);
  expect(reads).toBe(4);
  expect(problems).toEqual([]);
});

test('a delayed project chart cannot replace a later selection', async ({ page, context }) => {
  const problems = await prepare(page, context, 768);
  let release!: () => void, first = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(url, async route => {
    if (new URL(route.request().url()).searchParams.has('projectId')) {
      first = true;
      await gate;
      return route.fulfill({ json: selected() });
    }
    return route.fulfill({ json: blank() });
  });
  try {
    await page.goto(open + '&month=' + month + '&project=book');
    await expect.poll(() => first).toBe(true);
    const cancelled = page.waitForEvent('requestfailed', request => request.url().includes('projectId=book'));
    await page.getByRole('combobox', { name: '筛选打卡项目' }).click();
    await page.getByRole('option', { name: '全部项目', exact: true }).click();
    await expect(page).toHaveURL(open + '&month=' + month);
    await expect(overview(page)).toBeVisible();
    release();
    await cancelled;
    await expect(page.getByText('这个月暂无项目记录')).toBeVisible();
    await expect(page.getByRole('img', { name: '本月数值走势' })).toHaveCount(0);
    expect(problems).toEqual([]);
  } finally { release(); }
});
