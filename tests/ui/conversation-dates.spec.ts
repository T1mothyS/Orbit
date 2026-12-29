import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { diagnosticScreenshot } from './visual-check';
import { base, endpoint, list, input, prepare } from './conversation-fixture';

function item(title: string, start: string, extra: Record<string, unknown> = {}) {
  return { id: title, title, type: 'event', calendar_id: 'personal', start_time: start, all_day: false,
    priority: 'medium', category: 'work', is_completed: false, ...extra };
}
const day = '2032-12-31';
const card = (page: Page, title: string) => page.getByRole('button', { name: '打开日程详情：' + title, exact: true });
async function show(page: Page, context: BrowserContext, width: number, rows: object[]) {
  const state = await prepare(page, context, width);
  await page.addInitScript(theme => localStorage.setItem('theme', theme), width < 768 ? 'dark' : 'light');
  const messages = rows.map((row, i) => ({ id: 'row-' + i, role: 'assistant', type: 'schedules',
    text: '日程时间', timestamp: '2032-12-30T18:00:00Z', ...row }));
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: { messages } }));
  await page.goto(base + '/assistant?conversation=album');
  await expect(page.locator('#orbit-message-row-0')).toBeVisible();
  return state;
}

test.describe('device dates in conversation cards', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  for (const width of [320, 390, 768, 1440]) {
    test('cards keep written days, wall times and both ends of a range at ' + width, async ({ context, page }) => {
      await page.clock.setFixedTime(new Date('2032-12-30T18:00Z'));
      const scheduleItems = [
        item('全天活动', day, { all_day: true }),
        item('旧版全天', day + 'T00:00:00Z', { all_day: true, end_time: '2033-01-02T00:00:00Z' }),
        item('设备时间', '2032-12-31T03:30:00Z'),
        item('跨年活动', day + 'T23:55', { end_time: '2033-01-01T00:05' }),
        item('浮动钟点', '2026-03-08T02:30'),
        item('回拨时段', '2026-11-01T08:30Z', { end_time: '2026-11-01T09:30Z' }),
        item('无固定期', '2000-01-01T00:00', { type: 'todo', is_unscheduled: true }),
        item('单个待办', '2032-12-30T09:00', { type: 'todo', end_time: '2032-12-30T11:00' }),
      ];
      const { errors, writes } = await show(page, context, width, [{ scheduleItems }]);
      await expect(card(page, '全天活动')).toContainText('明天 全天');
      await expect(card(page, '旧版全天')).toContainText('全天 · 开始 2032/12/31 · 周五 · 结束 2033/01/02 · 周日');
      await expect(card(page, '设备时间')).toContainText('今天 19:30');
      await expect(card(page, '跨年活动')).toContainText('2032/12/31 · 周五 23:55 – 2033/01/01 · 周六 00:05');
      await expect(card(page, '浮动钟点')).toContainText('2026/03/08 · 周日 02:30');
      await expect(card(page, '回拨时段')).toContainText('01:30 (UTC-07:00)–01:30 (UTC-08:00)');
      await expect(card(page, '无固定期')).toContainText('无固定日期');
      await expect(card(page, '无固定期')).not.toContainText('2000');
      await expect(card(page, '单个待办')).toContainText('今天 09:00');
      await expect(card(page, '单个待办')).not.toContainText('11:00');
      const clipped = await page.locator('.orbit-chat-task, .orbit-chat-task-content, .orbit-chat-task-content > span')
        .evaluateAll(elements => elements.some(el => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0));
      expect(clipped).toBe(false);
      await card(page, '跨年活动').focus();
      await expect(card(page, '跨年活动')).toBeFocused();
      if (width === 320 || width === 1440) {
        await diagnosticScreenshot(page, { path: test.info().outputPath('conversation-day-' + width + '.png'), animations: 'disabled' });
      }
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
    });
  }

  test('an open conversation updates relative dates across midnight without resetting the draft', async ({ context, page }) => {
    await page.clock.install({ time: new Date('2032-12-31T07:59:40Z') });
    const operation = { key: 'one', type: 'create', title: '跨日草稿', startTime: day + 'T23:55', endTime: '2033-01-01T00:05' };
    const { errors, writes } = await show(page, context, 390, [
      { scheduleItems: [item('晚间安排', day + 'T19:30')] },
      { type: 'plan', plan: { id: 'preview', warnings: [], operations: [operation] } },
    ]);
    await expect(card(page, '晚间安排')).toContainText('明天 19:30');
    await input(page).fill('明早核对');
    await page.clock.fastForward(22_000);
    await expect(card(page, '晚间安排')).toContainText('今天 19:30');
    await expect(page.locator('.orbit-plan-item-time')).toContainText('2032/12/31 · 周五 23:55 – 2033/01/01 · 周六 00:05');
    await expect(input(page)).toHaveValue('明早核对');
    await expect(input(page)).toBeFocused();
    await expect(page.getByRole('button', { name: '确认执行', exact: true })).toBeEnabled();
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
});

test.describe('comparing the original time in an update plan', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  test('before and after use the same device calendar, with no guessed fields for a legacy snapshot', async ({ context, page }) => {
    await page.clock.setFixedTime(new Date('2032-12-30T18:00Z'));
    const original = item('资料整理', '2032-12-31T03:30:00Z');
    const change = { key: 'one', type: 'update', title: '整理', startTime: '2032-12-31T04:30:00Z',
      before: { title: original.title, startTime: original.start_time, allDay: false, isUnscheduled: false,
        scheduleType: 'event' }, scheduleId: original.id };
    const { errors, writes } = await show(page, context, 320, [
      { type: 'plan', scheduleItems: [original], plan: { id: 'preview', warnings: [], operations: [
        change, { ...change, key: 'two', scheduleId: 'historical', before: { title: '旧项目', startTime: day } },
      ] } },
    ]);
    const changes = page.locator('.orbit-plan-item');
    await expect(changes.first()).toContainText('原事项：资料整理 · 今天 19:30 → 今天 20:30');
    await expect(changes.last()).toContainText('原事项：旧项目 · 原记录 2032-12-31 → 今天 20:30');
    await expect(card(page, original.title)).toBeVisible();
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test.describe('original plan time and projected changes', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  const instant = '2032-12-31T03:30:00Z';
  const prior = { title: '走访', startTime: instant, endTime: '2032-12-31T04:00:00Z',
    allDay: false, isUnscheduled: false, scheduleType: 'event' };
  for (const all_day of [false, true]) {
    test('live schedule cannot replace an update snapshot even with the same start, allDay=' + all_day, async ({ context, page }) => {
      await page.clock.setFixedTime(new Date('2032-12-30T18:00Z'));
      const now = item('走访', instant, { all_day, end_time: '2032-12-31T05:00:00Z' });
      const op = { key: '1', type: 'update', title: '走访', scheduleId: now.id,
        before: prior, startTime: '2032-12-31T06:00:00Z', endTime: '2032-12-31T07:00:00Z' };
      const { errors, writes } = await show(page, context, 390, [{ type: 'plan', scheduleItems: [now],
        plan: { id: 'schedule', warnings: [], operations: [op,
          { ...op, key: '2', before: { title: '旧走访', startTime: instant } }] } }]);
      const rows = page.locator('.orbit-plan-item');
      await expect(rows.first()).toContainText('原事项：走访 · 今天 19:30–20:00 → 今天 22:00–23:00');
      await expect(rows.last()).toContainText('原事项：旧走访 · 原记录 2032-12-31 03:30:00Z');
      await expect(rows.first()).not.toContainText('21:00');
      await expect(card(page, now.title)).toHaveCount(2);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  test('an update of only the end can never promise unchanged time', async ({ context, page }) => {
    await page.clock.setFixedTime(new Date('2032-12-30T18:00Z'));
    const operation = { key: '1', type: 'update', title: '探访', scheduleId: 's1', endTime: '2032-12-31T06:00:00Z',
      before: { title: '探访', startTime: instant } };
    const captured = { ...operation, key: '2', scheduleId: 'walk', before: prior,
      effectiveTime: { ...prior, endTime: operation.endTime } };
    const { errors, writes } = await show(page, context, 320, [
      { type: 'plan', plan: { id: 'shift', warnings: [], operations: [operation, captured] } },
    ]);
    const rows = page.locator('.orbit-plan-item');
    await expect(rows.first()).not.toContainText('保留原时间');
    await expect(rows.first().locator('.orbit-plan-item-time')).toContainText('结束改为 今天 22:00');
    await expect(rows.last()).toContainText('原事项：走访 · 今天 19:30–20:00 → 今天 19:30–22:00');
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a cycle update shows its written date even when a UTC instant falls on the previous device day', async ({ context, page }) => {
    await page.clock.setFixedTime(new Date('2032-12-30T18:00Z'));
    const operation = { key: 'one', type: 'update', scheduleId: 'reminder-cycle:one', title: '整理账单',
      startTime: day + 'T00:00:00Z', before: { title: '账单', startTime: '2032-12-30T00:00:00Z' } };
    const { errors, writes } = await show(page, context, 390, [
      { type: 'plan', plan: { id: 'cycle', warnings: [], operations: [operation] } },
    ]);
    const row = page.locator('.orbit-plan-item');
    await expect(row.locator('.orbit-plan-item-time')).toContainText('明天');
    await expect(row).toContainText('原事项：账单 · 今天 → 明天（仅本周期安排日期）');
    await expect(row).not.toContainText('16:00');
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
