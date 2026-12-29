import type { BrowserContext, Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

export const base = 'http://127.0.0.1:4187';
export const list = base + '/api/schedules';

export async function setup(context: BrowserContext, page: Page, width = 390, theme = 'light') {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  await page.setViewportSize({ width, height: width === 320 ? 600 : 820 });
}

export const attention = {
  id: 'album', type: 'event', title: '确认照片印数', calendar_id: 'personal', category: 'other', priority: 'medium', location: '家里',
  is_completed: false, all_day: false, start_time: '2031-01-02T15:00:45', end_time: '2031-01-02T16:00:58', reminders: ['17', '55'],
};
export const itemUrl = list + '/' + attention.id;

export async function homeItem(page: Page, customRule = false) {
  let homeReads = 0;
  await page.route(base + '/api/home', route => {
    homeReads++;
    return route.fulfill({ json: {
      date: '2031-01-02', timezone: 'Asia/Shanghai', aiAvailable: false, items: [{
        id: attention.id, source: 'schedule', title: attention.title, kind: 'event', explanation: '15:00 开始', href: '/today?schedule=' + attention.id,
      }],
    } });
  });
  await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
  if (!customRule) await page.route('**/api/orbit/schedules/album/reminder', route => route.fulfill({ json: {
    linked: false, applicable: true, enabled: true, minutes: 17, strong: true,
  } }));
  await page.goto(base + '/');
  const trigger = page.locator('.home-attention-item').filter({ hasText: attention.title }).first();
  await trigger.press('Enter');
  return { trigger, reads: () => homeReads };
}
