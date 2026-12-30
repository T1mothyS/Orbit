import { test, expect } from '@playwright/test';
import { base, prepare } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';
import { checkAlert } from './contrast';

for (const [width, device] of [[320, 'America/New_York'], [1440, 'Africa/Cairo']] as const) {
  test.describe('daily action clocks on ' + device, () => {
    test.use({ timezoneId: device });
    test('snapshot and current rows each use their own display zone at ' + width, async ({ page, context }) => {
      const { errors, writes } = await prepare(page, context, width);
      const date = '2032-03-01';
      const capturedAt = '2032-02-29T20:07:00+0000';
      const items = ['2032-02-29T18:41:00.000+0000', '2032-02-29t18:41:00z',
        '2032-03-01T06:41:00+1200', '2032-03-01T06:45:00', '2032-03-01'].map((startTime, index) => {
        const key = 'album-' + index;
        return { id: 'schedule:' + key, sourceId: key, scheduleId: key, type: 'event', sourceType: 'schedule',
          title: '安排 ' + (index + 1), instanceId: null, startTime, endTime: null, dueDate: null, allDay: index === 4,
          completed: false, current: { available: true, editable: true, completed: false, scheduleId: key, href: '/schedule' } };
      });
      const snapshot = { date, capturedAt, timezone: 'Asia/Kathmandu', items };
      const dailyAction = { ...snapshot, schemaVersion: 1, weather: { state: 'unconfigured' } };
      await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: { messages: [
        { id: 'daily', type: 'text', role: 'assistant', timestamp: '2032-02-29T20:07:00Z', text: '',
          orbitMeta: { origin: 'notification', dailyAction } },
      ] } }));
      await page.route(base + '/api/action-center/daily-action?*', route =>
        route.fulfill({ json: { ...snapshot, timezone: 'Asia/Shanghai' } }));
      await page.goto(base + '/assistant?conversation=album');
      const card = page.getByRole('region', { name: '今日行动提醒' });
      const times = card.locator('.orbit-daily-task time');
      const old = ['00:26', '00:26', '00:26', '06:45', '全天'];
      await expect(times).toHaveText(old);
      await expect(card).toContainText('推送于 01:52');
      if (width === 320) await diagnosticScreenshot(page, { path: test.info().outputPath('snapshot-320.png'), animations: 'disabled' });
      await card.getByRole('button', { name: '查看今日最新' }).click();
      await expect(times).toHaveText(['02:41', '02:41', '02:41', '06:45', '全天']);
      await expect(card).toContainText('更新于 04:07');
      await card.locator('footer').scrollIntoViewIfNeeded();
      await expect(card.locator('footer')).toBeInViewport({ ratio: 1 });
      if (width === 320) await diagnosticScreenshot(page, { path: test.info().outputPath('latest-320.png'), animations: 'disabled' });
      await card.getByRole('button', { name: '返回今日快照' }).click();
      await expect(times).toHaveText(old);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
    });
  });
}

for (const [width, colorScheme] of [[390, 'dark'], [1440, 'light']] as const) {
  test('daily action clocks keep the floating hour when the old snapshot has no usable zone at ' + width, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, width);
    await page.emulateMedia({ colorScheme });
    const day = '2032-03-01';
    const dailyAction = {
      schemaVersion: 1, weather: { state: 'unconfigured' }, date: day,
      capturedAt: '2032-03-01T05:00:00Z', timezone: 'Unavailable/Place',
      items: ['2032-03-01T06:37:00Z', '2032-03-01T15:04:00', '2032-03-01'].map((startTime, i) => ({
        id: 'schedule:h' + i, type: 'event', sourceId: 'h' + i, sourceType: 'schedule', scheduleId: 'h' + i,
        title: '旧记录 ' + i, startTime, endTime: null, dueDate: null, instanceId: null, completed: false, allDay: i === 2,
      })),
    };
    await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: {
      messages: [{ id: 'historic', type: 'text', role: 'assistant', timestamp: '2032-03-01T05:00:00Z', text: '',
        orbitMeta: { origin: 'notification', dailyAction } }],
    } }));
    await page.goto(base + '/assistant?conversation=album');
    const card = page.getByRole('region', { name: '今日行动提醒' });
    await expect(card).toContainText('旧记录 0');
    await expect(card.getByRole('status')).toContainText('无法识别记录的时区');
    await expect(card.locator('.orbit-daily-task time')).toHaveText(['', '15:04', '全天']);
    await expect(card).toContainText('推送于 当日');
    await expect(card.getByRole('button', { name: '查看今日最新' })).toBeEnabled();
    await card.getByRole('status').scrollIntoViewIfNeeded();
    await expect(card.getByRole('status')).toBeInViewport({ ratio: 1 });
    await diagnosticScreenshot(page, { path: test.info().outputPath('old-zone-' + width + '.png'), animations: 'disabled' });
    await checkAlert(card.getByRole('status'), 'daily clock ' + colorScheme);
    expect({ errors, writes }).toEqual({ errors: [], writes: [] });
  });
}
