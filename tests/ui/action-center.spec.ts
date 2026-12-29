import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const endpoint = '**/api/action-center?*';
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}
const epoch = '2032-12-31T16:30:00.000Z';
const makeItem = (id: string) => ({
  id: 'schedule:' + id, sourceType: 'schedule', sourceId: id, instanceId: null,
  title: id, dueAt: epoch, endAt: '2032-12-31T17:00:00.000Z', allDay: false,
  status: 'today', priority: 'medium', nextAction: '', itemType: 'event', isUnscheduled: false,
  completedAt: null, completionId: null, proof: null,
});
const example = (days = 7) => ({
  timezone: 'Asia/Shanghai', date: '2033-01-01', generatedAt: epoch, upcomingDays: days,
  next: null, today: [], tomorrow: [], upcoming: [], unscheduled: [], completedToday: [], overdue: [],
});

async function setup(context: BrowserContext, page: Page, width = 390, theme = 'light') {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(([key, choice]) => {
    localStorage.setItem('aicalendar_token', key);
    localStorage.setItem('theme', choice);
  }, [token, theme]);
  await page.setViewportSize({ width, height: width >= 768 ? 900 : 812 });
}

async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {})));
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await diagnosticScreenshot(page, { path: test.info().outputPath(name + '.png'), animations: 'disabled' });
}

test('Today distinguishes an incomplete or failed read from a confirmed empty agenda', async ({ page, context }) => {
  await setup(context, page, 320);
  const reads: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(endpoint, route => {
    reads.push(route.request().method());
    if (reads.length === 1) return route.fulfill({ status: 503, json: { error: '行动暂不可用' } });
    if (reads.length === 2) return route.fulfill({ json: { today: [] } });
    if (reads.length === 3) return route.fulfill({ json: { ...example(), today: [{ ...makeItem('错误行'), title: {} }] } });
    return route.fulfill({ json: example() });
  });
  await page.goto(base + '/today');
  const main = page.locator('.action-center-page');
  const alert = main.getByRole('alert');
  const retry = main.getByRole('button', { name: '重新读取', exact: true });
  await expect(alert).toBeVisible();
  await expect(main.locator('.action-agenda')).toHaveCount(0);
  await expect(main).not.toContainText('今天已完成 0 项');
  await capture(page, 'first-read-error');
  for (const length of [2, 3]) {
    await retry.click();
    await expect.poll(() => reads.length).toBe(length);
    await expect(alert).toBeVisible();
    await expect(retry).toBeEnabled();
    await expect(main.locator('.action-agenda')).toHaveCount(0);
  }
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(alert).toHaveCount(0);
  await expect(main.getByText('暂无待处理或已完成的事项。', { exact: true })).toHaveCount(1);
  await expect(main).toContainText('今天已完成 0 项');
  await expect(main.getByRole('combobox', { name: '即将到期筛选范围' })).toBeVisible();
  expect(reads).toEqual(['GET', 'GET', 'GET', 'GET']);
  expect(errors).toEqual([]);
  await capture(page, 'empty-agenda');
});

test('a canceled earlier request cannot erase the most recent Today snapshot', async ({ page, context }) => {
  await setup(context, page, 1440, 'dark');
  let reads = 0;
  const first = signal();
  const release = signal();
  const settled = signal();
  await page.route(endpoint, async route => {
    reads++;
    if (reads === 1) {
      first.resolve();
      await release.promise;
      try { await route.fulfill({ json: { ...example(), today: [makeItem('旧快照')] } }); }
      finally { settled.resolve(); }
      return;
    }
    await route.fulfill({ json: { ...example(), today: [makeItem('新快照')] } });
  });
  await page.goto(base + '/today');
  await first.promise;
  const main = page.locator('.action-center-page');
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(main.getByText('新快照', { exact: true })).toBeVisible();
  } finally { release.resolve(); }
  await settled.promise;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  await expect(main.getByText('新快照', { exact: true })).toBeVisible();
  await expect(main.getByText('旧快照', { exact: true })).toHaveCount(0);
  expect(reads).toBe(2);
});

test('a failed filter change keeps the last confirmed range obvious and refreshes only on read', async ({ page, context }) => {
  await setup(context, page, 430, 'dark');
  const days: number[] = [];
  await page.route(endpoint, route => {
    const count = Number(new URL(route.request().url()).searchParams.get('upcomingDays'));
    days.push(count);
    if (days.length === 2) return route.fulfill({ status: 502, contentType: 'text/html', body: '<b>internal response</b>' });
    return route.fulfill({ json: { ...example(count), today: [makeItem('范围测试 ' + count)] } });
  });
  await page.goto(base + '/today');
  const main = page.locator('.action-center-page');
  await expect(main.getByText('范围测试 7', { exact: true })).toBeVisible();
  await main.getByRole('combobox', { name: '即将到期筛选范围' }).click();
  await page.getByRole('option', { name: '未来 14 天' }).click();
  await expect(main.getByRole('alert')).toContainText('上次更新');
  await expect(main.getByRole('alert')).toContainText('7 天');
  await expect(main).not.toContainText('internal response');
  await expect(main.getByText('范围测试 7', { exact: true })).toBeVisible();
  await capture(page, 'stale-range');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(main.getByRole('alert')).toHaveCount(0);
  await expect(main.getByText('范围测试 14', { exact: true })).toBeVisible();
  expect(days).toEqual([7, 14, 14]);
});

test('finishing a suspended task in its drawer refreshes the Today list exactly once', async ({ context, page }) => {
  await setup(context, page, 768);
  const item = { ...makeItem('task'), itemType: 'todo', isUnscheduled: true, title: '核对书单' };
  const schedule = { id: item.sourceId, title: item.title, calendar_id: 'personal', type: 'todo', is_unscheduled: true,
    start_time: '2027-01-01T09:00:00', all_day: false, priority: 'medium', category: 'other', is_completed: false };
  let reads = 0, writes = 0;
  await page.route(endpoint, route => {
    reads++;
    return route.fulfill({ json: { ...example(), unscheduled: writes ? [] : [item],
      completedToday: writes ? [{ ...item, status: 'completed', completedAt: epoch }] : [] } });
  });
  await page.route('**/api/schedules/unscheduled', route => route.fulfill({ json: { schedules: [schedule] } }));
  await page.route('**/api/schedules/task/toggle', route => {
    writes++;
    schedule.is_completed = true;
    return route.fulfill({ json: { schedule } });
  });
  await page.goto(base + '/today');
  const trigger = page.getByRole('button', { name: '查看全部挂起待办', exact: true });
  await trigger.click();
  const drawer = page.getByRole('dialog', { name: '无固定期限待办' });
  await drawer.getByRole('button', { name: '标记完成：' + item.title }).click();
  await expect(drawer.getByRole('button', { name: '设为未完成：' + item.title })).toBeEnabled();
  await drawer.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('button', { name: '今天已完成 1 项' })).toBeVisible();
  expect(reads).toBe(2);
  expect(writes).toBe(1);
});

test('a failed range request offers a visible retry where a reader changed the filter', async ({ page, context }) => {
  await setup(context, page, 320);
  await page.setViewportSize({ width: 320, height: 520 });
  let count = 0;
  const many = Array.from({ length: 18 }, (_, index) => makeItem('条目' + index));
  await page.route(endpoint, route => {
    count++;
    if (count === 2) return route.fulfill({ status: 503, json: { error: '暂时无法更新范围' } });
    const days = count > 1 ? 3 : 7;
    return route.fulfill({ json: { ...example(days), today: many } });
  });
  await page.goto(base + '/today');
  const main = page.locator('.action-center-page');
  const filter = main.getByRole('combobox', { name: '即将到期筛选范围' });
  await filter.click();
  await page.getByRole('option', { name: '未来 3 天' }).click();
  await expect(main.getByRole('alert')).toContainText('暂时无法更新范围');
  const retry = main.getByRole('button', { name: '重新读取' });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(filter).toBeInViewport({ ratio: 1 });
  await capture(page, 'range-viewport');
  await retry.click();
  await expect(main.getByRole('alert')).toHaveCount(0);
  await expect(filter).toContainText('未来 3 天');
  await expect(filter).toBeInViewport({ ratio: 1 });
  await expect(filter).toBeFocused();
  expect(count).toBe(3);
});

test('Today defers a background reconnect until visible and does not repeat it', async ({ context, page }) => {
  await setup(context, page, 390);
  const methods: string[] = [];
  await page.route(endpoint, route => {
    methods.push(route.request().method());
    return methods.length === 1 ? route.abort() : route.fulfill({ json: { ...example(), today: [makeItem('联网更新')] } });
  });
  await page.goto(base + '/today');
  const main = page.locator('.action-center-page');
  await expect(main.getByRole('alert')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForLoadState('networkidle');
  expect(methods).toEqual(['GET']);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(main.getByText('联网更新', { exact: true })).toBeVisible();
  await expect(main.getByRole('alert')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForLoadState('networkidle');
  expect(methods).toEqual(['GET', 'GET']);
});

test.describe('Today dates', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  test('account day, floating clocks, all-day dates and completion receipts share the same calendar', async ({ page, context }) => {
    await setup(context, page, 390, 'dark');
    await page.clock.setFixedTime(new Date(epoch));
    const done = { status: 'completed', completedAt: epoch };
    const cycle = { ...makeItem('已办周期'), ...done, sourceType: 'reminder', itemType: 'recurring',
      id: 'reminder:read:winter', sourceId: 'read', instanceId: 'winter', allDay: true, dueAt: epoch, endAt: null };
    await page.route(endpoint, route => route.fulfill({ json: { ...example(), today: [
      makeItem('绝对时刻'),
      { ...makeItem('浮动钟点'), dueAt: '2033-01-01T02:05:00', endAt: null },
      { ...makeItem('元旦全天'), dueAt: '2033-01-01T00:00:00+14:00', allDay: true, endAt: null },
      { ...makeItem('安排周期'), sourceType: 'reminder', itemType: 'recurring', instanceId: 'winter-2',
        allDay: true, dueAt: '2033-01-02T23:59:59', plannedAt: '2033-01-01T00:00:00', endAt: null },
    ], overdue: [{ ...makeItem('跨年归还'), status: 'overdue', dueAt: '2032-12-31T11:30:00+00:00', endAt: null }],
    completedToday: [cycle, { ...makeItem('挂起完成'), ...done, itemType: 'todo', isUnscheduled: true,
      dueAt: '2012-02-29T01:15:00', endAt: null }] } }));
    await page.goto(base + '/today');
    const main = page.locator('.action-center-page');
    const task = (text: string) => main.locator('.action-row').filter({ hasText: text });
    await expect(task('绝对时刻')).toContainText('01/01 · 周六 00:30');
    await expect(task('浮动钟点')).toContainText('01/01 · 周六 02:05');
    await expect(task('元旦全天')).toContainText('01/01 · 周六 全天');
    await expect(task('安排周期')).toContainText('安排 01/01 · 周六');
    await expect(task('安排周期')).toContainText('到期 01/02 · 周日');
    await expect(task('跨年归还')).toContainText('2032/12/31 · 周五 19:30');
    await main.getByRole('button', { name: '今天已完成 2 项' }).click();
    await expect(task('挂起完成')).toContainText('挂起待办');
    await expect(task('挂起完成')).not.toContainText(/2012|02\/29|01:15/);
    await expect(task('挂起完成')).toContainText('完成于 01/01 · 周六 00:30');
    await expect(task('已办周期')).toContainText('完成于 01/01 · 周六 00:30');
    await expect(task('已办周期')).not.toContainText('全天');
    await capture(page, 'account-dates');
    await main.getByRole('button', { name: '查看已完成事项：已办周期' }).click();
    const detail = page.getByRole('dialog', { name: '已完成事项详情' });
    await expect(detail).toContainText('完成时间：01/01 · 周六 00:30');
    await expect(detail).not.toContainText('计划时间');
  });
});

test.describe('Today schedule editor dates', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  test('an absolute schedule explains device-local editing and preserves the stored instants', async ({ page, context }) => {
    await setup(context, page, 430);
    await page.clock.setFixedTime(new Date(epoch));
    const start = '2032-12-31T16:30:49.678Z', end = '2032-12-31T17:00:30.050Z';
    const scheduled = { ...makeItem('live'), title: '跨年安排', dueAt: start, endAt: end };
    const schedule = { id: 'live', title: scheduled.title, type: 'event', calendar_id: 'personal', priority: 'medium',
      category: 'other', start_time: start, end_time: end, description: '', location: '', notes: '',
      is_completed: false, all_day: false, is_repeated: false, is_unscheduled: false };
    const saves: Array<Record<string, unknown>> = [];
    let reads = 0;
    await page.route(endpoint, route => route.fulfill({ json: { ...example(), today: [scheduled] } }));
    await page.route('**/api/schedules/live', route => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON();
        saves.push(body);
        return route.fulfill({ json: { schedule: { ...schedule, ...body } } });
      }
      // Neither the partial row nor its first recheck can establish the offsets.
      reads++;
      return route.fulfill({ json: { schedule: reads <= 2 ? schedule : { ...schedule, reminders: [] } } });
    });
    await page.goto(base + '/today');
    const edit = page.getByRole('button', { name: '编辑日程：跨年安排', exact: true });
    await edit.click();
    const checking = page.getByRole('dialog', { name: '编辑前核对日程' });
    await expect(checking.getByRole('alert')).toContainText('日程内容不完整');
    await expect(page.getByRole('dialog', { name: '编辑日程', exact: true })).toHaveCount(0);
    expect(saves).toHaveLength(0);
    await checking.getByRole('button', { name: '重试' }).click();
    const dialog = page.getByRole('dialog', { name: '编辑日程', exact: true });
    await expect(dialog.getByRole('textbox', { name: '日期', exact: true })).toHaveValue('2032-12-31');
    await expect(dialog.getByRole('textbox', { name: '开始', exact: true })).toHaveValue('08:30');
    await expect(dialog).toContainText('America/Los_Angeles');
    await expect(dialog).toContainText('Asia/Shanghai');
    expect(reads).toBe(3);
    await capture(page, 'date-handoff');
    await dialog.getByLabel('日程标题').fill('只改标题');
    await dialog.getByRole('button', { name: /保存/ }).click();
    await expect(dialog).toHaveCount(0);
    expect(reads).toBe(4); // Unversioned details must be compared again before PUT.
    expect(saves).toHaveLength(1);
    expect(saves[0].reminders).toEqual([]);
    expect(saves[0]).toMatchObject({ title: '只改标题', start_time: start, end_time: end });
  });
});

test.describe('Today detail dates', () => {
  test.use({ timezoneId: 'Pacific/Kiritimati' });
  test('a live scheduled task supersedes a previously unscheduled summary', async ({ context, page }) => {
    await setup(context, page, 320);
    const done = { ...makeItem('changed'), title: '安排取书', status: 'completed', itemType: 'todo',
      isUnscheduled: true, completedAt: epoch, dueAt: '2017-05-10T08:00:00', endAt: null };
    const schedule = { id: done.sourceId, title: done.title, calendar_id: 'personal', priority: 'medium',
      type: 'todo', category: 'other', start_time: '2032-12-31T12:30:00Z',
      all_day: false, is_unscheduled: false, is_completed: true, reminders: [] };
    await page.route(endpoint, route => route.fulfill({ json: { ...example(), completedToday: [done] } }));
    await page.route('**/api/schedules/changed', route => route.fulfill({ json: { schedule } }));
    await page.goto(base + '/today');
    await page.getByRole('button', { name: '今天已完成 1 项' }).click();
    await page.getByRole('button', { name: '查看已完成事项：安排取书' }).click();
    const detail = page.getByRole('dialog', { name: '安排取书' });
    await expect(detail).toContainText('2032/12/31 · 周五 20:30');
    await expect(detail).not.toContainText(/2017|02:30|无固定日期/);
    await capture(page, 'live-account-date');
  });
});

for (const width of [320, 1440]) test('Today dates expose both clocks in a repeated hour at ' + width, async ({ page, context }) => {
  await setup(context, page, width, width === 320 ? 'dark' : 'light');
  const item = { ...makeItem('repeated'), title: '跨回拨时段', dueAt: '2032-11-07T08:55:00Z', endAt: '2032-11-07T09:05:00Z' };
  await page.route(endpoint, route => route.fulfill({ json: {
    ...example(), date: '2032-11-07', timezone: 'America/Los_Angeles', today: [item],
  } }));
  await page.goto(base + '/today');
  const summary = page.getByRole('button', { name: '编辑日程：跨回拨时段' }).locator('.oui-action-row-copy > span');
  await expect(summary).toContainText('01:55 (UTC-07:00)–01:05 (UTC-08:00)');
  await capture(page, 'date-fold-' + width);
  expect(await summary.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
});

test('Today dates preserve the full all-day range and cycle instructions next to a long note', async ({ context, page }) => {
  await setup(context, page, 320);
  const dates = { dueAt: '2032-12-31T00:00:00', endAt: '2033-01-02', allDay: true };
  const note = '请提前确认场地和交通。'.repeat(8);
  const instruction = '每月上旬查看新一期的到期安排，并按原来的流程准备资料。'.repeat(3);
  const event = { ...makeItem('long'), ...dates, title: '跨年计划', nextAction: note };
  const cycle = { ...makeItem('cycle'), sourceType: 'reminder', itemType: 'recurring', instanceId: 'current',
    dueAt: '2033-01-02T23:59:59', plannedAt: '2032-12-31T00:00:00', endAt: null, allDay: true,
    nextAction: instruction, title: '准备资料' };
  const done = { ...makeItem('became-event'), title: '跨年旧待办', itemType: 'todo', endAt: null,
    status: 'completed', completedAt: epoch };
  await page.route(endpoint, route => route.fulfill({ json: {
    ...example(), date: '2032-12-31', today: [event, cycle], completedToday: [done],
  } }));
  await page.route('**/api/schedules/became-event', route => route.fulfill({ json: { schedule: {
    id: done.sourceId, title: done.title, calendar_id: 'personal', priority: 'medium',
    type: 'event', category: 'other', start_time: dates.dueAt, end_time: dates.endAt,
    all_day: true, is_unscheduled: false, is_completed: true, reminders: [],
  } } }));
  await page.goto(base + '/today');
  const summary = page.getByRole('button', { name: '编辑日程：跨年计划' });
  const range = '全天 · 开始 2032/12/31 · 周五 · 结束 2033/01/02 · 周日';
  await expect(summary).toContainText(range);
  await capture(page, 'long-guidance');
  const notes = summary.locator('.action-guidance');
  await expect(notes).toContainText(note);
  expect(await notes.evaluate(node => node.scrollHeight > node.clientHeight &&
    node.clientHeight <= 2 * parseFloat(getComputedStyle(node).lineHeight) + 1)).toBe(true);
  const description = page.locator('.action-row-label > span').filter({ hasText: instruction });
  expect(await description.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: '今天已完成 1 项' }).click();
  await page.getByRole('button', { name: '查看已完成事项：跨年旧待办' }).click();
  await expect(page.getByRole('dialog', { name: done.title })).toContainText(range);
  await capture(page, 'long-detail');
});

function eventData(id: string, title: string, done = false) {
  return { id, title, calendar_id: 'personal', type: 'event', priority: 'medium', category: 'other',
    start_time: epoch, end_time: '2032-12-31T17:00:00.000Z', all_day: false, is_completed: done,
    is_unscheduled: false, is_repeated: false, notes: '', location: '', description: '', reminders: [] };
}

test('Today actions bind drafts to the last requested schedule even after a previous read finishes', async ({ context, page }) => {
  await setup(context, page, 768);
  const first = { ...makeItem('first'), title: '周会' };
  const last = { ...makeItem('last'), title: '午餐' };
  const waiting = signal(), release = signal();
  const saves: Array<[string, string]> = [];
  await page.route(endpoint, route => route.fulfill({ json: { ...example(), today: [first, last] } }));
  const slow = page.waitForEvent('requestfinished', req => req.url().endsWith('/schedules/first'))
    .catch(() => null);
  const stopped = page.waitForEvent('requestfailed', req => req.url().endsWith('/schedules/first'))
    .catch(() => null);
  for (const row of [first, last]) {
    await page.route('**/api/schedules/' + row.sourceId, async route => {
      const request = route.request();
      const schedule = eventData(row.sourceId, row.title);
      if (request.method() === 'PUT') {
        const update = request.postDataJSON();
        saves.push([row.sourceId, update.title]);
        return route.fulfill({ json: { schedule: { ...schedule, ...update } } });
      }
      if (row === first) { waiting.resolve(); await release.promise; }
      await route.fulfill({ json: { schedule } });
    });
  }
  await page.goto(base + '/today');
  await page.getByRole('button', { name: '编辑日程：周会' }).click();
  await waiting.promise;
  try {
    await page.getByRole('button', { name: '编辑日程：午餐' }).click();
    const title = page.getByLabel('日程标题', { exact: true });
    await expect(title).toHaveValue('午餐');
    await title.fill('午餐改到明天');
    release.resolve();
    expect(await Promise.race([slow, stopped])).not.toBeNull();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(title).toHaveValue('午餐改到明天');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '编辑日程' })).toHaveCount(0);
    expect(saves).toEqual([['last', '午餐改到明天']]);
  } finally { release.resolve(); }
});

test('Today actions reject mismatched detail data and let the reader retry the right item', async ({ context, page }) => {
  await setup(context, page, 320);
  const item = { ...makeItem('selected'), title: '开会' };
  let reads = 0;
  await page.route(endpoint, route => route.fulfill({ json: { ...example(), today: [item] } }));
  await page.route('**/api/schedules/selected', route => {
    const schedule = ++reads === 1 ? eventData('other', '购物') : eventData('selected', '开会');
    return route.fulfill({ json: { schedule } });
  });
  await page.goto(base + '/today');
  await page.getByRole('button', { name: '编辑日程：开会' }).click();
  const main = page.locator('.action-center-page');
  await expect(main.getByRole('alert')).toContainText('日程');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await main.getByRole('button', { name: '重新读取' }).click();
  await expect(page.getByLabel('日程标题', { exact: true })).toHaveValue('开会');
  expect(reads).toBe(2);
});

for (const key of ['Enter', 'Space']) {
  test('Today actions keep the completed schedule button independent with ' + key, async ({ context, page }) => {
    await setup(context, page, key === 'Enter' ? 320 : 1440, key === 'Space' ? 'dark' : 'light');
    const item = { ...makeItem('archived'), title: '归还图书', status: 'completed', completedAt: epoch };
    const writes: unknown[] = [];
    let details = 0;
    await page.route(endpoint, route => route.fulfill({ json: { ...example(), completedToday: writes.length ? [] : [item] } }));
    await page.route('**/api/schedules/archived', route => {
      details++;
      return route.fulfill({ json: { schedule: eventData('archived', item.title, true) } });
    });
    await page.route('**/api/schedules/archived/toggle', route => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { schedule: eventData('archived', item.title) } });
    });
    await page.goto(base + '/today');
    const main = page.locator('.action-center-page');
    await main.getByRole('button', { name: '今天已完成 1 项' }).click();
    const reopen = main.getByRole('button', { name: '设为未完成', exact: true });
    await main.getByRole('button', { name: '今天已完成 1 项' }).focus();
    await page.keyboard.press('Tab');
    await expect(main.getByRole('button', { name: '查看已完成事项：归还图书' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(main.getByRole('button', { name: '详情', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(reopen).toBeFocused();
    await expect(reopen).toBeInViewport({ ratio: 1 });
    expect(await reopen.evaluate(node => Math.min(node.offsetWidth, node.offsetHeight))).toBeGreaterThanOrEqual(44);
    await capture(page, 'keyboard-reopen-' + key);
    await reopen.press(key);
    await expect.poll(() => details + writes.length).toBeGreaterThan(0);
    expect(details).toBe(0);
    expect(writes).toEqual([{ completed: false }]);
    await expect(main.getByRole('button', { name: '今天已完成 0 项' })).toBeVisible();
    await expect(main.getByRole('button', { name: '今天已完成 0 项' })).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('Today actions require a fresh check after an unconfirmed completion, without replay', async ({ context, page }) => {
  await setup(context, page, 390);
  const pending = { ...makeItem('try'), title: '准备清单' };
  let reads = 0, writes = 0;
  await page.route(endpoint, route => {
    reads++;
    if (reads === 2) return route.fulfill({ status: 503, json: { error: '核对暂不可用' } });
    return route.fulfill({ json: reads === 1 ? { ...example(), today: [pending] } : {
      ...example(), completedToday: [{ ...pending, status: 'completed', completedAt: epoch, completionId: 'receipt' }],
    } });
  });
  await page.route('**/api/completions', route => {
    writes++;
    return route.fulfill({ json: { completion: { sourceId: 'unrelated' } } });
  });
  await page.goto(base + '/today');
  const main = page.locator('.action-center-page');
  const mark = main.getByRole('button', { name: '完成：准备清单', exact: true });
  await mark.click();
  await expect(main).toContainText(/待核对|尚未确认/);
  await expect(mark).toBeDisabled();
  await main.getByRole('button', { name: '核对今日事项' }).click();
  await expect(main).toContainText('核对暂不可用');
  await expect(mark).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(main.getByRole('button', { name: '今天已完成 1 项' })).toBeVisible();
  await expect(mark).toHaveCount(0);
  expect([reads, writes]).toEqual([3, 1]);
});

test('Today actions keep a single in-flight operation even when the task is shown in two groups', async ({ context, page }) => {
  await setup(context, page, 1440, 'dark');
  const item = { ...makeItem('twice'), title: '明天汇报', status: 'upcoming', dueAt: '2033-01-02T09:00:00', endAt: null };
  const wait = signal(), release = signal();
  let calls = 0;
  await page.route(endpoint, route => route.fulfill({ json: { ...example(),
    tomorrow: calls > 0 ? [] : [item], upcoming: [calls > 0 ? { ...item, dueAt: '2033-01-03T09:00:00' } : item] } }));
  await page.route('**/api/schedules/twice/actions', async route => {
    calls++;
    wait.resolve();
    await release.promise;
    return route.fulfill({ json: { action: 'defer-one-day',
      schedule: { ...eventData('twice', item.title), start_time: '2033-01-03T09:00:00', end_time: null } } });
  });
  await page.goto(base + '/today');
  const menu = page.getByRole('button', { name: '打开 明天汇报 的更多操作' });
  await expect(menu).toHaveCount(2);
  await menu.last().click();
  await page.getByRole('menuitem', { name: '顺延一天' }).click();
  await wait.promise;
  try {
    await expect(menu.first()).toBeDisabled();
    await expect(menu.last()).toBeDisabled();
  } finally { release.resolve(); }
  await expect(menu).toHaveCount(1);
  await expect(menu).toBeEnabled();
  await expect(page.locator('.action-row').filter({ hasText: item.title })).toContainText('01/03');
  expect(calls).toBe(1);
});

test('Today actions register and reopen the same real completion from the detail dialog', async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  const headers = { Authorization: `Bearer ${token}` };
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const title = '合成今日回执核对';
  const created = await context.request.post(base + '/api/schedules', { headers, data: {
    title, type: 'todo', is_unscheduled: true, start_time: '2030-04-12T09:00:00',
    calendar_id: 'personal', priority: 'medium', category: 'other',
  } });
  expect(created.ok()).toBe(true);
  const id = (await created.json()).schedule.id;
  const writes: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && /^\/api\/(completions|schedules)\b/.test(path)) writes.push(path);
  });
  try {
    await page.setViewportSize({ width: 390, height: 680 });
    await page.goto(base + '/today');
    const mark = page.getByRole('button', { name: '完成：' + title, exact: true });
    await mark.click();
    await expect(mark).toHaveCount(0);
    await page.getByRole('button', { name: /今天已完成/ }).click();
    const active = page.getByRole('button', { name: '查看已完成事项：' + title });
    await active.click();
    const detail = page.getByRole('dialog', { name: title });
    await expect(detail).toContainText('无固定日期');
    await detail.getByRole('button', { name: '标记未完成', exact: true }).click();
    await expect(detail).toHaveCount(0);
    await expect(mark).toBeEnabled();
    const history = await context.request.get(base + '/api/history?sourceType=schedule&sourceId=' + id, { headers });
    const results = (await history.json()).completions;
    expect(results).toHaveLength(1);
    expect(results[0].reopenedAt).toBeTruthy();
    expect(writes).toEqual(['/api/completions', '/api/completions/' + results[0].id + '/reopen']);
  } finally {
    expect((await context.request.delete(base + '/api/schedules/' + id, { headers })).ok()).toBe(true);
  }
});

test('Today actions return to the triggering group and never repeat a conversion with an invalid receipt', async ({ context, page }) => {
  await setup(context, page, 390);
  const item = { ...makeItem('two'), title: '核对样本', status: 'upcoming', dueAt: '2033-01-02T09:00:00', endAt: null };
  let writes = 0, reads = 0;
  await page.route(endpoint, route => {
    reads++;
    return route.fulfill({ json: { ...example(), tomorrow: [item], upcoming: [item] } });
  });
  await page.route('**/api/schedules/two/actions', route => {
    expect(route.request().postDataJSON()).toEqual({ action: 'convert-to-unscheduled' });
    writes++;
    return route.fulfill({ json: { action: 'convert-to-unscheduled', schedule: eventData('two', item.title) } });
  });
  await page.goto(base + '/today');
  const menus = page.getByRole('button', { name: '打开 核对样本 的更多操作' });
  await expect(menus).toHaveCount(2);
  const open = async () => {
    await menus.last().click();
    await page.getByRole('menuitem', { name: '转为无固定期限' }).click();
    const confirm = page.getByRole('dialog', { name: '转为无固定期限待办？' });
    await expect(confirm).toBeVisible();
    return confirm;
  };
  await (await open()).getByRole('button', { name: '取消' }).click();
  await expect(menus.last()).toBeFocused();
  expect(writes).toBe(0);
  await (await open()).getByRole('button', { name: '确认转换' }).click();
  await expect(page.getByRole('dialog', { name: '转为无固定期限待办？' })).toHaveCount(0);
  await expect(menus.first()).toBeDisabled();
  const check = page.getByRole('button', { name: '核对今日事项' });
  await expect(check).toBeInViewport({ ratio: 1 });
  await check.click();
  await expect(menus.last()).toBeEnabled();
  expect([reads, writes]).toEqual([2, 1]);
});

test('Today actions cannot use an in-flight earlier list to confirm a later write', async ({ context, page }) => {
  await setup(context, page, 430);
  const task = { ...makeItem('check'), title: '等待读回' };
  let reads = 0, writes = 0;
  const waiting = signal(), release = signal();
  await page.route(endpoint, async route => {
    if (++reads === 2) { waiting.resolve(); await release.promise; }
    return route.fulfill({ json: { ...example(), today: [task] } });
  });
  await page.route('**/api/completions', route => {
    writes++;
    return route.abort();
  });
  await page.goto(base + '/today');
  const mark = page.getByRole('button', { name: '完成：等待读回' });
  await expect(mark).toBeEnabled();
  try {
    const canceled = page.waitForEvent('requestfailed', request => request.url().includes('/api/action-center?'));
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await waiting.promise;
    await mark.click();
    const check = page.getByRole('button', { name: '核对今日事项' });
    await expect(check).toBeVisible();
    release.resolve();
    await canceled;
    await expect(mark).toBeDisabled();
    await check.click();
    await expect(mark).toBeEnabled();
    expect([reads, writes]).toEqual([3, 1]);
  } finally { release.resolve(); }
});

test('Today actions expose the retry after a successful write with a failed refresh below a long agenda', async ({ context, page }) => {
  await setup(context, page, 320, 'dark');
  await page.setViewportSize({ width: 320, height: 520 });
  const item = { ...makeItem('last'), title: '核实车次', status: 'completed', completedAt: epoch };
  let reads = 0, writes = 0;
  const today = Array.from({ length: 15 }, (_, i) => makeItem('出发前的准备' + i));
  await page.route(endpoint, route => {
    if (++reads === 2) return route.fulfill({ status: 503, json: { error: '明细暂时不可用' } });
    return route.fulfill({ json: { ...example(), today, completedToday: writes ? [] : [item] } });
  });
  await page.route('**/api/schedules/last/toggle', route => {
    writes++;
    return route.fulfill({ json: { schedule: eventData('last', item.title) } });
  });
  await page.goto(base + '/today');
  const main = page.locator('.action-center-page');
  await main.getByRole('button', { name: '今天已完成 1 项' }).click();
  const reopen = main.getByRole('button', { name: '设为未完成', exact: true });
  await reopen.click();
  await expect(reopen).toBeDisabled();
  const retry = main.getByRole('button', { name: '重新读取', exact: true });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(main).toContainText('操作已完成');
  await expect(reopen).toHaveAccessibleDescription(item.title);
  await expect(main.getByRole('button', { name: '详情', exact: true })).toHaveAccessibleDescription(item.title);
  await capture(page, 'after-write-retry');
  await retry.click();
  await expect(main.getByRole('button', { name: '今天已完成 0 项' })).toBeVisible();
  await expect(reopen).toHaveCount(0);
  expect([reads, writes]).toEqual([3, 1]);
});

test.describe('Today schedule comparison', () => {
  test.use({ timezoneId: 'America/New_York' });
  test('an unsaved choice between repeated hours survives a reminder conflict and a discard check', async ({ page, context }) => {
    await setup(context, page, 390, 'dark');
    await page.clock.setFixedTime(new Date('2030-11-03T05:00:00Z'));
    const start = '2030-11-03T01:10:25.123-04:00', later = '2030-11-03T01:10:25.123-05:00';
    const end = '2030-11-03T01:40:37.234-05:00';
    const scheduled = { ...makeItem('fold'), title: '接车', dueAt: start, endAt: end };
    const schedule = { ...eventData('fold', scheduled.title), start_time: start, end_time: end, reminders: ['15', '30'] };
    const puts: Array<Record<string, unknown>> = [];
    await page.route(endpoint, route => route.fulfill({ json: {
      ...example(), date: '2030-11-03', timezone: 'America/New_York', today: [scheduled],
    } }));
    await page.route('**/api/schedules/fold', route => {
      if (route.request().method() === 'PUT') {
        const fields = route.request().postDataJSON();
        puts.push(fields);
        return puts.length === 1 ? route.fulfill({ status: 409, json: { error: '时间已改动' } })
          : route.fulfill({ json: { schedule: { ...schedule, ...fields } } });
      }
      return route.fulfill({ json: puts.length
        ? { schedule: { ...schedule, start_time: later, reminders: ['60'] }, expectedState: 'later' }
        : { schedule, expectedState: 'first' } });
    });
    await page.goto(base + '/today');
    await page.getByRole('button', { name: '编辑日程：接车', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '编辑日程', exact: true });
    const save = dialog.getByRole('button', { name: '保存修改', exact: true });
    await dialog.getByRole('radio', { name: '1 小时', exact: true }).check();
    await save.click();
    await dialog.getByRole('button', { name: '对照最新内容' }).click();
    await expect(dialog.getByRole('heading', { name: '对照最新内容' })).toBeFocused();
    await expect(dialog).toContainText('01:10:25.123-04:00');
    await expect(dialog).toContainText('01:10:25.123-05:00');
    await capture(page, 'compare-fold');
    await dialog.getByRole('button', { name: '保留我的时间安排' }).click();
    await dialog.getByRole('button', { name: '更新草稿' }).click();
    await expect(dialog.getByRole('textbox', { name: '开始', exact: true })).toHaveValue('01:10');
    await expect(dialog.getByRole('radio', { name: '1 小时' })).toBeChecked();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: '放弃未保存的修改？' }).getByRole('button', { name: '取消' }).click();
    expect(puts).toHaveLength(1);
    await save.click();
    await expect(dialog).toHaveCount(0);
    expect(puts).toHaveLength(2);
    expect(puts[0]).toMatchObject({ expectedState: 'first', reminder_enabled: true, reminders: ['60'] });
    expect(puts[1]).toMatchObject({ expectedState: 'later', start_time: start, end_time: end, reminders: ['60'] });
    expect(puts[1]).not.toHaveProperty('reminder_enabled');
  });
});

test('a conflicting return to all-day explains the timed reminder cancellation before saving', async ({ page, context }) => {
  await setup(context, page, 430);
  const scheduled = { ...makeItem('all'), title: '图书展', dueAt: '2033-01-01', endAt: null, allDay: true };
  const schedule = { ...eventData('all', scheduled.title), start_time: '2033-01-01', all_day: true, end_time: '', reminders: ['30'] };
  const latest = { ...schedule, all_day: false, start_time: '2033-01-01T09:30:00', reminders: ['15'] };
  const puts: Record<string, unknown>[] = [];
  await page.route(endpoint, route => route.fulfill({ json: { ...example(), today: [scheduled] } }));
  await page.route('**/api/schedules/all', route => {
    if (route.request().method() === 'PUT') {
      const fields = route.request().postDataJSON();
      puts.push(fields);
      return puts.length === 1 ? route.fulfill({ status: 409, json: { error: '日期已改动' } })
        : route.fulfill({ json: { schedule: { ...latest, ...fields, reminders: [] } } });
    }
    return route.fulfill({ json: puts.length ? { schedule: latest, expectedState: 'timed' } : { schedule, expectedState: 'day' } });
  });
  await page.goto(base + '/today');
  await page.getByRole('button', { name: '编辑日程：图书展', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '编辑日程', exact: true });
  await dialog.getByLabel('日期', { exact: true }).fill('2033-01-02');
  const save = dialog.getByRole('button', { name: '保存修改' });
  await save.click();
  await dialog.getByRole('button', { name: '对照最新内容' }).click();
  await expect(dialog).toContainText('改为全天会取消提醒');
  await dialog.getByRole('button', { name: '保留我的时间安排' }).click();
  await dialog.getByRole('button', { name: '更新草稿' }).click();
  await expect(dialog.getByLabel('日期', { exact: true })).toHaveValue('2033-01-02');
  expect(puts).toHaveLength(1);
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(puts).toHaveLength(2);
  expect(puts[0]).toMatchObject({ expectedState: 'day', all_day: true, reminders: ['30'] });
  expect(puts[1]).toMatchObject({ expectedState: 'timed', all_day: true, reminders: [] });
});

test('Today requires a full read to reconcile an accepted write without replay', async ({ context, page }) => {
  await setup(context, page, 320);
  const item = { ...makeItem('notice'), title: '核对清单' };
  const receipt = { id: 'checked', sourceId: item.sourceId, sourceType: item.sourceType,
    instanceId: null, completedAt: epoch, reopenedAt: null };
  const done = { ...item, status: 'completed', completionId: receipt.id, completedAt: epoch };
  const methods: string[] = [];
  let reads = 0;
  await page.route(endpoint, route => {
    methods.push(route.request().method());
    reads++;
    return route.fulfill({ status: reads === 2 ? 206 : 200, json: reads === 1
      ? { ...example(), today: [item] }
      : { ...example(), completedToday: [done] } });
  });
  await page.route('**/api/completions', route => {
    methods.push(route.request().method());
    return route.fulfill({ status: 202, json: { completion: receipt } });
  });

  await page.goto(base + '/today');
  const main = page.locator('.action-center-page');
  const mark = main.getByRole('button', { name: '完成：核对清单', exact: true });
  const completed = main.getByRole('button', { name: '今天已完成 1 项' });
  await mark.click();
  await expect(main).toContainText(/待核对|尚未确认/);
  await expect(mark).toBeDisabled();
  expect(methods).toEqual(['GET', 'POST']);
  await main.getByRole('button', { name: '核对今日事项' }).click();
  await expect(main).toContainText('今日事项返回不完整');
  await expect(completed).toHaveCount(0);
  await expect(mark).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(completed).toBeVisible();
  await expect(mark).toHaveCount(0);
  expect(methods).toEqual(['GET', 'POST', 'GET', 'GET']);
});
