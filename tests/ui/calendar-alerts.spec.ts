import { expect, test } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const current = { browserEnabled: true, timezone: 'Asia/Shanghai' };
const samples = [
  ['pending', 202, { preference: current }, false],
  ['partial', 206, { preference: current }, false],
  ['reported failure', 200, { preference: current, error: '暂时不可用' }, false],
  ['string switch', 200, { preference: { browserEnabled: 'false' } }, false],
  ['empty', 200, { preference: {} }, false],
  ['disabled', 200, { preference: { browserEnabled: false } }, false],
  ['legacy preference', 200, { preference: { enabled: false, hour: 8 } }, true],
  ['compact preference', 200, { preference: { browserEnabled: true } }, true],
  ['current preference', 200, { preference: current }, true],
] as const;

test.use({ timezoneId: 'America/Los_Angeles' });
const schedule = {
  id: 'example', title: '计划中的日历提醒', type: 'event', start_time: '2026-12-09T10:15:20',
  all_day: false, is_completed: false, is_repeated: false, category: 'work',
  priority: 'medium', calendar_id: 'personal', reminders: ['15'],
};

test.beforeEach(async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-schedule-recovery@example.invalid');
  await context.addInitScript(value => {
    localStorage.setItem('aicalendar_token', value);
    const titles: string[] = [];
    Object.assign(window, { calendarTestAlerts: titles });
    class LocalNotice {
      static permission = 'granted';
      static requestPermission() { titles.push('不应请求系统权限'); }
      constructor(title: string) { titles.push(title); }
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: LocalNotice });
  }, token);
  await page.clock.install({ time: new Date('2026-12-09T02:00:00Z') });
  await page.route('**/api/schedules', route => route.fulfill({
    json: { schedules: [schedule], timezone: 'Asia/Shanghai' },
  }));
});

for (const [name, status, json, expected] of samples) {
  test('calendar alert uses the final channel preference, ' + name, async ({ page }) => {
    const requests: string[] = [];
    await page.route('**/api/notification-preferences', route => {
      requests.push(route.request().method());
      return route.fulfill({ status, json });
    });
    const response = page.waitForResponse(r => r.url() === base + '/api/notification-preferences');
    await page.goto(base + '/schedule');
    await (await response).finished();
    await expect(page.getByRole('button', { name: '添加日程', exact: true })).toBeVisible();
    await page.clock.runFor(21_000);
    const titles = await page.evaluate(() =>
      (window as typeof window & { calendarTestAlerts: string[] }).calendarTestAlerts);
    expect(titles).toEqual(expected ? [schedule.title] : []);
    expect(requests).toEqual(['GET']);
  });
}

test('calendar alert does not re-enable a disabled switch when a later response omits it', async ({ page }) => {
  const preferences = [{ browserEnabled: false }, { enabled: false, hour: 8 }, current];
  const requests: string[] = [];
  await page.route('**/api/notification-preferences', route => {
    requests.push(route.request().method());
    return route.fulfill({ json: { preference: preferences.shift() } });
  });
  const read = async (first = false) => {
    const response = page.waitForResponse(r => r.url() === base + '/api/notification-preferences');
    if (first) await page.goto(base + '/schedule');
    else await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (await response).finished();
    await page.clock.runFor(21_000);
    return page.evaluate(() => (window as typeof window & { calendarTestAlerts: string[] }).calendarTestAlerts);
  };
  const rewind = () => page.clock.setSystemTime(new Date('2026-12-09T02:00:00Z'));
  expect(await read(true)).toEqual([]);
  await rewind();
  expect(await read()).toEqual([]);
  await rewind();
  expect(await read()).toEqual([schedule.title]);
  expect(requests).toEqual(['GET', 'GET', 'GET']);
});
