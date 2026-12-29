import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { base, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const reportUrl = base + '/api/daily-reports?limit=1&offset=0&view=received';
const dayUrl = base + '/api/checkin/day';
const statsUrl = base + '/api/orbit/statistics?period=month';
const monthUrl = base + '/api/checkin/month*';
const report = { id: 'first', deliveryStatus: 'RECEIVED', date: '2032-03-01', source: 'local',
  headline: '三月的风', excerpt: '雨'.repeat(160) + '末尾' };
const date = '2032-03-01', stamp = date + 'T04:00:00.000Z';
const slot = { instanceId: 'read.2032-03-01.1200', projectId: 'read', config: { ...CHECKIN_DEFAULT, name: '早间阅读' },
  day: date, state: 'open', opensAt: '2032-02-29T16:00:00.000Z', startsAt: stamp, endsAt: date + 'T16:00:00.000Z' };
const day = { day: date, today: date, oldest: '2032-02-24', timezone: 'Asia/Shanghai', instances: [slot], adHoc: [] };

async function start(page: Page, context: BrowserContext, width = 390) {
  await setup(context, page, width, width === 320 ? 'dark' : 'light');
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.name));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base || request.method() !== 'GET' && /\/api\/(checkin|daily-reports|orbit)\b/.test(url.pathname)
      || url.pathname.startsWith('/api/daily-reports/')) problems.push(request.method() + ' ' + url.pathname);
  });
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.route(reportUrl, route => route.fulfill({ json: { reports: [] } }));
  await page.route(base + '/api/home', route => route.fulfill({ json: {
    date, timezone: day.timezone, aiAvailable: false, items: [],
  } }));
  const loaded = page.waitForResponse(reportUrl);
  await page.goto(base + '/');
  await loaded;
  return problems;
}

async function submit(page: Page, command: string, name: string) {
  const input = page.locator('.home-composer input');
  await input.fill('/' + command);
  await input.press('Enter');
  const result = page.getByRole('article', { name, exact: true });
  await expect(result).toBeVisible();
  return result;
}

for (const [label, bad] of [
  ['candidate', { ...report, deliveryStatus: 'CANDIDATE' }], ['shadow', { ...report, shadow: true }],
] as const) {
  test('Home report leaves a ' + label + ' item out of the received summary', async ({ page, context }) => {
    const problems = await start(page, context);
    await page.route(reportUrl, route => route.fulfill({ json: { reports: [bad] } }));
    const card = await submit(page, 'report', '情报日报');
    await expect(card.getByText('暂无已发布日报。')).toBeVisible();
    await expect(card).not.toContainText(report.headline);
    await expect(card.getByRole('link', { name: '查看情报日报' })).toHaveAttribute('href', '/reports');
    expect(problems).toEqual([]);
  });
}

test('Home report retries only the received summary and leaves long copy readable', async ({ page, context }) => {
  const problems = await start(page, context, 320);
  let reads = 0;
  await page.route(reportUrl, route => route.fulfill({ status: ++reads === 1 ? 206 : 200, json: { reports: [report] } }));
  const card = await submit(page, 'report', '情报日报');
  await expect(card.getByRole('alert')).toBeVisible();
  await expect(card).not.toContainText(report.headline);
  await card.getByRole('button', { name: '重试' }).click();
  await expect(card).toContainText(report.headline);
  await expect(card).toContainText('雨'.repeat(160));
  await expect(card).not.toContainText('末尾');
  await expect(card.getByRole('alert')).toHaveCount(0);
  expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await diagnosticScreenshot(page, { path: test.info().outputPath('overview-320.png'), animations: 'disabled' });
  expect(reads).toBe(2);
  expect(problems).toEqual([]);
});

for (const kind of ['activity', 'checkin']) {
  test('Home stats retain the other half while retrying ' + kind, async ({ page, context }) => {
    const problems = await start(page, context, kind === 'activity' ? 1440 : 390);
    let month = 0, activity = 0;
    await page.route(monthUrl, route => ++month === 1 && kind === 'checkin'
      ? route.fulfill({ json: {} }) : route.continue());
    await page.route(statsUrl, route => ++activity === 1 && kind === 'activity'
      ? route.fulfill({ status: 206, json: { activity: { created: 88, actualCompleted: 77, notesAdded: 66 } } }) : route.continue());
    const card = await submit(page, 'stats', '活动报告');
    const tasks = card.getByText(/本月事项新增 \d+ 条/);
    const plans = card.getByText(/计划完成 \d+\/\d+/);
    await expect(kind === 'activity' ? plans : tasks).toBeVisible();
    await expect(card.getByRole('alert')).toBeVisible();
    await expect(kind === 'activity' ? tasks : plans).toHaveCount(0);
    await card.getByRole('button', { name: '重试' }).click();
    await expect(tasks).toBeVisible();
    await expect(plans).toBeVisible();
    expect([activity, month]).toEqual(kind === 'activity' ? [2, 1] : [1, 2]);
    expect(problems).toEqual([]);
  });
}

test('a partial check-in read cannot enable completion or replace a prior verified list', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date(stamp));
  const problems = await start(page, context);
  let valid = true;
  await page.route(dayUrl, route => route.fulfill({ status: valid ? 200 : 206, json: day }));
  const card = await submit(page, 'checkin 早间', '今日可打卡');
  const complete = card.getByRole('button', { name: '完成', exact: true });
  await expect(complete).toBeEnabled();
  valid = false;
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(card.getByRole('alert')).toContainText('上次读取于');
  await expect(complete).toBeDisabled();
  valid = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(complete).toBeEnabled();
  expect(problems).toEqual([]);
});

test('a check-in command refreshes when its last open window ends', async ({ page, context }) => {
  await page.clock.install({ time: new Date(stamp) });
  const problems = await start(page, context, 430);
  let reads = 0;
  const first = { ...slot, endsAt: date + 'T04:02:00.000Z' };
  await page.route(dayUrl, route => route.fulfill({ json: { ...day, instances: ++reads === 1 ? [first] : [] } }));
  const card = await submit(page, 'checkin 早间', '今日可打卡');
  const complete = card.getByRole('button', { name: '完成', exact: true });
  await expect(complete).toBeEnabled();
  await page.clock.fastForward(123_000);
  await expect(card.getByText('没有匹配的可打卡项目。')).toBeVisible();
  await expect(complete).toHaveCount(0);
  expect(reads).toBe(2);
  expect(problems).toEqual([]);
});

test('a check-in command keeps its open draft but waits for the exact refreshed slot', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date(stamp));
  const problems = await start(page, context, 320);
  const target = { ...slot, config: { ...slot.config, fields: ['done', 'note'] } };
  let mode: 'ready' | 'failed' | 'changed' = 'ready';
  await page.route(dayUrl, route => mode === 'failed'
    ? route.fulfill({ status: 503, json: { error: '清单暂时不可用' } })
    : route.fulfill({ json: { ...day, instances: [mode === 'ready' ? target : {
      ...target, instanceId: 'new-slot',
    }] } }));
  const card = await submit(page, 'checkin 早间', '今日可打卡');
  await card.getByRole('button', { name: '记录', exact: true }).click();
  const field = card.getByLabel('备注', { exact: true });
  const save = card.getByRole('button', { name: '保存记录' });
  await field.fill('读完序章');
  await expect(save).toBeEnabled();
  mode = 'failed';
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(card.getByRole('alert')).toContainText('清单暂时不可用');
  await expect(field).toHaveValue('读完序章');
  await expect(save).toBeDisabled({ timeout: 1700 });
  mode = 'ready';
  await card.getByRole('button', { name: '重试', exact: true }).click();
  await expect(save).toBeEnabled();
  await expect(field).toHaveValue('读完序章');
  mode = 'changed';
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(card.getByText(/打卡时段已变更/)).toBeVisible();
  await expect(field).toHaveValue('读完序章');
  await expect(save).toBeDisabled();
  await diagnosticScreenshot(page, { path: test.info().outputPath('inline-slot-320.png'), animations: 'disabled' });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport({ ratio: 1 });
  await card.getByRole('button', { name: '取消', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '放弃打卡记录的修改？' });
  await confirm.getByRole('button', { name: '继续编辑' }).click();
  await expect(field).toHaveValue('读完序章');
  await expect(save).toBeDisabled();
  await diagnosticScreenshot(page, { path: test.info().outputPath('inline-return-320.png'), animations: 'disabled' });
  expect(problems).toEqual([]);
});

test('an empty check-in command refreshes at midnight in the check-in timezone', async ({ page, context }) => {
  await page.clock.install({ time: new Date('2032-02-29T15:59:00Z') });
  const problems = await start(page, context, 390);
  let reads = 0;
  await page.route(dayUrl, route => route.fulfill({ json: ++reads === 1
    ? { ...day, day: '2032-02-29', today: '2032-02-29', oldest: '2032-02-23', instances: [] }
    : day }));
  const card = await submit(page, 'checkin 早间', '今日可打卡');
  await expect(card.getByText('没有匹配的可打卡项目。')).toBeVisible();
  await page.clock.fastForward(65_000);
  await expect(card.getByRole('button', { name: '完成', exact: true })).toBeEnabled({ timeout: 2500 });
  expect({ reads, problems }).toEqual({ reads: 2, problems: [] });
});

test('a check-in command rejects an incomplete day instead of opening the form', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date(stamp));
  const problems = await start(page, context);
  const target = { ...slot, config: { ...slot.config, fields: ['number'], required: ['number'], unit: '步' } };
  await page.route(dayUrl, route => route.fulfill({ json: {
    day: date, today: date, timezone: day.timezone, instances: [target], adHoc: [],
  } }));
  const card = await submit(page, 'checkin 早间', '今日可打卡');
  await expect(card.getByRole('alert')).toContainText('打卡日期或记录不完整', { timeout: 2200 });
  await expect(card.getByRole('button', { name: '记录', exact: true })).toHaveCount(0);
  await expect(card.getByText('没有匹配的可打卡项目。')).toHaveCount(0);
  expect(problems).toEqual([]);
});
