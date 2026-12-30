import { checkAlert } from './contrast';
import { calendarContrast } from './calendar-contrast';
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { base, prepare } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';

const path = base + '/api/action-center/daily-action?*';
const row = { id: 'schedule:album', sourceType: 'schedule', sourceId: 'album', type: 'todo', title: '整理相册',
  scheduleId: 'album', instanceId: null, startTime: '2031-05-03T12:00:00', endTime: null, dueDate: null, allDay: false,
  completed: false, current: { available: true, completed: false, editable: true, scheduleId: 'album', href: '/schedule' } };
const latest = { date: '2031-05-03', timezone: 'Asia/Shanghai', capturedAt: '2031-05-02T17:00:00Z', items: [row] };

async function openCard(page: Page, context: BrowserContext, width: number, patch: object = {}) {
  const events = await prepare(page, context, width);
  const dailyAction = { ...latest, schemaVersion: 1, items: [{ ...row, title: '推送时的标题' }],
    weather: { state: 'unconfigured' }, ...patch };
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: {
    messages: [{ id: 'daily', type: 'text', role: 'assistant', timestamp: latest.capturedAt, text: '',
      orbitMeta: { origin: 'notification', dailyAction } }],
  } }));
  await page.goto(base + '/assistant?conversation=album');
  const card = page.getByRole('region', { name: '今日行动提醒' });
  await expect(card).toBeVisible();
  return { ...events, card, show: card.getByRole('button', { name: '查看今日最新' }) };
}

for (const [label, result] of [
  ['missing items', { json: {} }], ['partial list', { status: 206, json: { ...latest, items: [] } }],
  ['wrong clock', { json: { ...latest, date: '2031-05-02' } }],
  ['next local day', { json: { ...latest, items: [{ ...row, startTime: '2031-05-03T16:00:00Z' }] } }],
  ['different period link', { json: { ...latest, items: [{ ...row, type: 'reminder', sourceType: 'reminder',
    id: 'reminder:album:blue', instanceId: 'blue', scheduleId: null,
    current: { ...row.current, scheduleId: null, href: '/reminders?task=album&cycle=red' } }] } }],
  ['different schedule', { json: { ...latest, items: [{ ...row, current: { ...row.current, scheduleId: 'second' } }] } }],
] as const) {
  test('daily action preserves the original on ' + label, async ({ page, context }) => {
    let reads = 0;
    await page.route(path, route => route.fulfill(++reads === 1 ? result : { json: { ...latest, items: [] } }));
    const { card, show, writes, errors } = await openCard(page, context, 390);
    await show.click();
    await expect(card.getByRole('alert')).toHaveText('今日事项不完整，请重新读取。');
    await expect(card).toContainText('推送时的标题');
    await expect(card).not.toContainText('今天的事项都处理好了');
    await show.click();
    await expect(card).toContainText('今天的事项都处理好了');
    await expect(card.getByRole('alert')).toHaveCount(0);
    expect(reads).toBe(2);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('daily action keeps a dated read-only list until a successful refresh', async ({ page, context }) => {
  let reads = 0;
  await page.route(path, route => {
    reads++;
    return route.fulfill(reads === 1 ? { json: latest } : reads < 4 ? { status: 503, json: { error: '今日清单稍后可用' } }
      : { json: { ...latest, items: [{ ...row, title: '相册新标题' }] } });
  });
  const { card, show, writes, errors } = await openCard(page, context, 320);
  await show.click();
  const action = card.getByRole('button', { name: '完成待办：整理相册' });
  await expect(action).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(card.getByRole('alert')).toHaveText('今日清单稍后可用');
  await expect(card).toContainText('上次更新于 01:00');
  await expect(action).toBeDisabled();
  await expect(card.getByRole('button', { name: '整理相册', exact: true })).toBeDisabled();
  await diagnosticScreenshot(page, { path: test.info().outputPath('daily-refresh.png'), animations: 'disabled' });
  const [title] = await calendarContrast(card.getByRole('list'), ['.orbit-daily-item strong']);
  console.log('daily stale title', JSON.stringify(title));
  expect(title.ratio).toBeGreaterThanOrEqual(4.5);
  const retry = card.getByRole('button', { name: '重新读取今日事项' });
  await retry.click();
  await expect.poll(() => reads).toBe(3);
  await expect(retry).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(card.getByRole('button', { name: '完成待办：相册新标题' })).toBeEnabled();
  await expect(card.getByRole('alert')).toHaveCount(0);
  await card.getByRole('button', { name: '返回今日快照' }).click();
  await expect(card).toContainText('推送时的标题');
  expect(reads).toBe(4);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('a stale empty list no longer announces a finished day', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  let reads = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(path, async route => {
    const round = ++reads;
    if (round === 2) await held;
    await route.fulfill(round === 1 ? { json: { ...latest, items: [] } }
      : round === 2 ? { status: 503, json: { error: '今日清单稍后可用' } } : { json: latest });
  });
  const { card, show, writes, errors } = await openCard(page, context, 320);
  await show.click();
  await expect(card).toContainText('今天的事项都处理好了');
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect.poll(() => reads).toBe(2);
    await expect(card).toHaveAttribute('aria-busy', 'true');
    await expect(card).not.toContainText('今天的事项都处理好了');
    await expect(card).toContainText('正在刷新');
  } finally {
    release();
  }
  await expect(card.getByRole('alert')).toHaveText('今日清单稍后可用');
  await expect(card).not.toContainText(/今天的事项都处理好了|今日最新/);
  await expect(card).toContainText('上次读取时没有待处理事项');
  await expect(card).toContainText('上次更新于 01:00');
  await diagnosticScreenshot(page, { path: test.info().outputPath('daily-empty-refresh.png'), animations: 'disabled' });
  await card.getByRole('button', { name: '重新读取今日事项' }).click();
  await expect(card.getByRole('button', { name: '完成待办：整理相册' })).toBeEnabled();
  await expect(card).toContainText('今日最新');
  await expect(card.getByRole('alert')).toHaveCount(0);
  expect({ reads, writes, errors }).toEqual({ reads: 3, writes: [], errors: [] });
});

for (const colorScheme of ['light', 'dark'] as const) test('a historical title is readable with a mismatched current row and no weather ' + colorScheme, async ({ page, context }) => {
  await page.emulateMedia({ colorScheme });
  const { card, errors, writes } = await openCard(page, context, 1440, {
    weather: { state: 'unavailable' }, items: [{ ...row, sourceId: 'new' }],
  });
  await expect(card).toContainText('天气暂不可用');
  await expect(card).not.toContainText('undefined');
  await expect(card.getByRole('button', { name: '完成待办：整理相册' })).toBeDisabled();
  await expect(card.getByRole('button', { name: /^整理相册/ })).toBeDisabled();
  const contrast = await calendarContrast(card.getByRole('list'), ['.orbit-daily-item strong', '.orbit-daily-item small', 'time']);
  console.log('daily history ' + colorScheme, JSON.stringify(contrast));
  for (const sample of contrast) expect(sample.ratio, sample.selector).toBeGreaterThanOrEqual(4.5);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('daily action recovers a missing snapshot without representing it as an empty day', async ({ page, context }) => {
  let reads = 0;
  await page.route(path, route => {
    reads++;
    return route.fulfill({ json: latest });
  });
  const { card, show, writes, errors } = await openCard(page, context, 390, { items: [null], weather: undefined });
  await expect(card).toContainText('快照不完整');
  await expect(card).toContainText('天气暂不可用');
  await expect(card).not.toContainText(/今天的事项都处理好了|推送时没有待处理事项/);
  await show.click();
  await expect(card.getByRole('button', { name: '完成待办：整理相册' })).toBeEnabled();
  await card.getByRole('button', { name: '返回今日快照' }).click();
  await expect(card).toContainText('快照不完整');
  expect({ errors, writes, reads }).toEqual({ errors: [], writes: [], reads: 1 });
});

test('reconnecting after a failed first read keeps the chosen snapshot', async ({ page, context }) => {
  let reads = 0;
  await page.route(path, route => route.fulfill(++reads === 1
    ? { status: 503, json: { error: '请稍后重新查看今日事项' } }
    : { json: latest }));
  const { card, show, writes, errors } = await openCard(page, context, 320);
  await show.click();
  const failure = card.getByRole('alert');
  await expect(failure).toContainText('请稍后重新查看今日事项');
  await checkAlert(failure, 'daily snapshot 320');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(show).toBeEnabled();
  await expect(card).toContainText('推送时的标题');
  await show.click();
  await expect(card).toContainText('整理相册');
  expect({ errors, writes, reads }).toEqual({ errors: [], writes: [], reads: 2 });
});
