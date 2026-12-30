import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { base, prepare } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';

const path = base + '/api/schedules/album';
const cyclePath = base + '/api/cycle-reminders/album';
const when = '2031-05-03T02:00:00Z';
const row = { id: 'schedule:album', sourceType: 'schedule', sourceId: 'album', type: 'todo', title: '整理相册',
  scheduleId: 'album', instanceId: null, startTime: when, endTime: null, dueDate: null, allDay: false,
  completed: false, current: { available: true, completed: false, editable: true, scheduleId: 'album', href: '/schedule' } };
const schedule = { id: 'album', type: 'todo', title: '整理相册', start_time: when,
  category: 'other', priority: 'medium', calendar_id: 'personal', all_day: false, is_completed: false };
const cycle = { ...row, id: 'reminder:album:blue', sourceType: 'reminder', instanceId: 'blue', scheduleId: null,
  type: 'reminder', current: { ...row.current, scheduleId: null, href: '/reminders' } };

async function show(page: Page, context: BrowserContext, period = false, sibling = false, oldId = cycle.id) {
  const { errors } = await prepare(page, context, period ? 1440 : 320);
  const other = { ...row, id: 'schedule:frame', title: '选择相框', sourceId: 'frame', scheduleId: 'frame',
    current: { ...row.current, scheduleId: 'frame' } };
  const dailyAction = { schemaVersion: 1, date: '2031-05-03', timezone: 'Asia/Shanghai', capturedAt: when,
    items: sibling ? [row, other] : [period ? { ...cycle, id: oldId } : row], weather: { state: 'unconfigured' } };
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: {
    messages: [{ id: 'daily', type: 'text', role: 'assistant', timestamp: when, text: '',
      orbitMeta: { origin: 'notification', dailyAction } }],
  } }));
  await page.goto(base + '/assistant?conversation=album');
  const card = page.getByRole('region', { name: '今日行动提醒' });
  const complete = card.getByRole('button', { name: period ? '完成周期事务：整理相册' : '完成待办：整理相册' });
  await expect(complete).toBeEnabled();
  return { errors, card, complete };
}

for (const [label, reply] of [
  ['missing', { json: {} }],
  ['other', { json: { schedule: { ...schedule, is_completed: true, id: 'other' } } }],
  ['partial', { status: 206, json: { schedule: { ...schedule, is_completed: true } } }],
] as const) {
  test('daily completion rechecks the selected item after ' + label + ' result', async ({ page, context }) => {
    const actions: unknown[] = [];
    await page.route(path + '/toggle', route => {
      actions.push(route.request().postDataJSON());
      return route.fulfill(reply);
    });
    await page.route(path, route => {
      actions.push(route.request().method());
      return route.fulfill({ json: { schedule } });
    });
    const { card, complete, errors } = await show(page, context);
    await complete.click();
    await expect(card.getByRole('alert')).toContainText('已核对当前状态');
    await expect(complete).toBeEnabled();
    await expect(complete).toHaveAttribute('aria-pressed', 'false');
    await expect(card).toContainText('1 项待处理');
    expect(actions).toEqual([{ completed: true }, 'GET']);
    expect(errors).toEqual([]);
  });
}

test('a daily write with no confirmation leaves a read-only retry and preserves the historical count', async ({ page, context }) => {
  const actions: unknown[] = [];
  let readable = false;
  await page.route(path + '/toggle', route => {
    actions.push(route.request().postDataJSON());
    return route.abort('failed');
  });
  await page.route(path, route => {
    actions.push(route.request().method());
    return route.fulfill(readable ? { json: { schedule } } : { status: 503, json: {} });
  });
  const { card, complete, errors } = await show(page, context, false, true);
  await complete.click();
  await expect(card.getByRole('alert')).toContainText('尚未确认');
  await expect(card.getByRole('button', { name: '完成待办：选择相框' })).toBeEnabled();
  await expect(card).toContainText('2 项待处理');
  await expect(complete).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const check = card.getByRole('button', { name: '核对完成状态' });
  await expect(check).toBeEnabled();
  await check.scrollIntoViewIfNeeded();
  await expect(check).toBeInViewport({ ratio: 1 });
  await expect(card.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await diagnosticScreenshot(page, { path: test.info().outputPath('daily-check.png'), animations: 'disabled' });
  readable = true;
  await check.click();
  await expect(card.getByRole('alert')).toContainText('已核对当前状态');
  await expect(complete).toBeEnabled();
  await expect(check).toHaveCount(0);
  expect(actions).toEqual([{ completed: true }, 'GET', 'GET']);
  expect(errors).toEqual([]);
});

test('a daily completion cannot use the next period as a receipt', async ({ page, context }) => {
  const actions: unknown[] = [];
  await page.route(cyclePath + '/complete', route => {
    actions.push(route.request().postDataJSON());
    return route.fulfill({ json: { task: { id: 'album' }, completion: {
      id: 'done', sourceType: 'reminder', sourceId: 'album', instanceId: 'next', completedAt: when, reopenedAt: null,
    } } });
  });
  await page.route(cyclePath + '/history', route => {
    actions.push(route.request().method());
    const selected = { taskId: 'album', periodStart: '2031-05-01', dueDate: '2031-05-03', completedAt: null };
    return route.fulfill({ json: { history: [
      { ...selected, id: 'next', status: 'completed', completedAt: when }, { ...selected, id: 'blue', status: 'pending' },
    ] } });
  });
  const { card, complete, errors } = await show(page, context, true);
  await complete.click();
  await expect(card.getByRole('alert')).toContainText('已核对当前状态');
  await expect(complete).toHaveAttribute('aria-pressed', 'false');
  await expect(card).toContainText('1 项待处理');
  expect(actions).toEqual([{ cycleId: 'blue' }, 'GET']);
  expect(errors).toEqual([]);
});

test('the latest list reflects an external undo of an item missing from the snapshot', async ({ page, context }) => {
  const actions: unknown[] = [];
  const frame = { ...row, id: 'schedule:frame', title: '选择相框', sourceId: 'frame', scheduleId: 'frame',
    current: { ...row.current, scheduleId: 'frame' } };
  let done = false;
  await page.route(base + '/api/action-center/daily-action?*', route => route.fulfill({ json: {
    date: '2031-05-03', timezone: 'Asia/Shanghai', capturedAt: when, items: done ? [] : [frame],
  } }));
  await page.route(base + '/api/schedules/frame/toggle', route => {
    actions.push(route.request().postDataJSON());
    done = true;
    return route.fulfill({ json: { schedule: { ...schedule, title: frame.title, id: 'frame', is_completed: true } } });
  });
  const { card, errors } = await show(page, context);
  await card.getByRole('button', { name: '查看今日最新' }).click();
  const finish = card.getByRole('button', { name: '完成待办：选择相框' });
  await finish.click();
  await expect(card).toContainText('今天的事项都处理好了');
  done = false;
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(card).toContainText('选择相框');
  await expect(finish).toHaveAttribute('aria-pressed', 'false');
  await expect(finish).toBeEnabled();
  await card.getByRole('button', { name: '返回今日快照' }).click();
  await expect(card).toContainText('整理相册');
  await expect(card).not.toContainText('选择相框');
  expect({ actions, errors }).toEqual({ actions: [{ completed: true }], errors: [] });
});

test('the same pending period stays locked when switching between earlier and current rows', async ({ page, context }) => {
  const calls: unknown[] = [];
  const link = base + '/api/action-center/daily-action?*';
  let readable = false;
  await page.route(link, route => route.fulfill({ json: {
    date: '2031-05-03', timezone: 'Asia/Shanghai', capturedAt: when, items: [{ ...cycle, title: '相册新名字' }],
  } }));
  await page.route(cyclePath + '/complete', route => {
    calls.push(route.request().postDataJSON());
    return route.abort('failed');
  });
  await page.route(cyclePath + '/history', route => {
    calls.push(route.request().method());
    return route.fulfill(readable ? { json: { history: [{
      id: 'blue', taskId: 'album', periodStart: '2031-05-01', dueDate: '2031-05-03', status: 'pending', completedAt: null,
    }] } } : { status: 503, json: { error: '暂时无法读取本期记录' } });
  });
  const { card, complete, errors } = await show(page, context, true, false, 'reminder:blue');
  await complete.click();
  await expect(card.getByRole('alert')).toContainText('尚未确认');
  await card.getByRole('button', { name: '查看今日最新' }).click();
  const same = card.getByRole('button', { name: '完成周期事务：相册新名字' });
  await expect(same).toBeDisabled();
  const check = card.getByRole('button', { name: '核对完成状态：整理相册' });
  await check.click();
  await expect(card).toContainText('仍未能核对');
  await expect(same).toBeDisabled();
  readable = true;
  await check.click();
  await expect(same).toBeEnabled();
  await expect(check).toHaveCount(0);
  await expect(card).not.toContainText('仍未能核对');
  await card.getByRole('button', { name: '返回今日快照' }).click();
  await expect(complete).toHaveAttribute('aria-pressed', 'false');
  expect({ calls, errors }).toEqual({ calls: [{ cycleId: 'blue' }, 'GET', 'GET', 'GET'], errors: [] });
});

test('a second click after a fast daily recheck cannot immediately undo completion', async ({ page, context }) => {
  let done = false;
  const calls: unknown[] = [];
  await page.route(path + '/toggle', route => {
    const body = route.request().postDataJSON();
    calls.push(body);
    done = body.completed;
    return route.fulfill(done ? { status: 202, json: {} } : { json: { schedule } });
  });
  await page.route(path, route => {
    calls.push(route.request().method());
    return route.fulfill({ json: { schedule: { ...schedule, is_completed: done } } });
  });
  const { card, complete, errors } = await show(page, context);
  await page.route(base + '/api/ai-schedule/history?*', route => {
    const dailyAction = { schemaVersion: 1, date: '2031-05-03', timezone: 'Asia/Shanghai', capturedAt: when,
      items: [{ ...row, current: { ...row.current, completed: done } }], weather: { state: 'unconfigured' } };
    return route.fulfill({ json: { messages: [{ id: 'daily', type: 'text', role: 'assistant', timestamp: when, text: '',
      orbitMeta: { origin: 'notification', dailyAction } }] } });
  });
  await complete.click();
  const reopen = card.getByRole('button', { name: '恢复待办：整理相册' });
  await expect(reopen).toBeEnabled();
  await reopen.scrollIntoViewIfNeeded();
  const box = (await reopen.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(calls).toEqual([{ completed: true }, 'GET']);
  await expect(reopen).toBeFocused();
  await reopen.press('Enter');
  await expect(complete).toBeEnabled();
  expect(calls).toEqual([{ completed: true }, 'GET', { completed: false }]);
  expect(errors).toEqual([]);
});

for (const origin of ['snapshot', 'latest']) test('empty list after an unconfirmed update from ' + origin, async ({ page, context }) => {
  const calls: string[] = [];
  let submitted = false, readable = false;
  await page.route(base + '/api/action-center/daily-action?*', route => route.fulfill({ json: {
    date: '2031-05-03', timezone: 'Asia/Shanghai', capturedAt: when, items: submitted ? [] : [row],
  } }));
  await page.route(path + '/toggle', route => {
    calls.push(route.request().method());
    submitted = true;
    return route.abort('failed');
  });
  await page.route(path, route => {
    calls.push(route.request().method());
    return route.fulfill(readable ? { json: { schedule: { ...schedule, is_completed: true } } }
      : { status: 503, json: { error: '暂时无法读取' } });
  });
  const { card, complete, errors } = await show(page, context);
  const latest = card.getByRole('button', { name: '查看今日最新' });
  if (origin === 'latest') {
    await latest.click();
    await expect(card.getByRole('button', { name: '返回今日快照' })).toBeVisible();
  }
  await complete.click();
  await expect(card.getByRole('alert')).toContainText('尚未确认');
  if (origin === 'snapshot') await latest.click();
  await expect(card).toContainText('0 项待处理');
  await expect(card).toHaveAttribute('aria-busy', 'false');
  await expect(card).not.toContainText('今天的事项都处理好了');
  await expect(card).toContainText('当前清单没有待处理事项');
  await expect(card.getByRole('alert')).toContainText('尚未确认');
  const check = card.getByRole('button', { name: '核对完成状态：整理相册' });
  await check.scrollIntoViewIfNeeded();
  await expect(check).toBeInViewport({ ratio: 1 });
  if (origin === 'latest') await diagnosticScreenshot(page, { path: test.info().outputPath('pending-empty.png'), animations: 'disabled' });
  readable = true;
  await check.click();
  await expect(card.getByRole('alert')).toHaveCount(0);
  await expect(card).toContainText('今天的事项都处理好了');
  expect({ calls, errors }).toEqual({ calls: ['POST', 'GET', 'GET'], errors: [] });
});
