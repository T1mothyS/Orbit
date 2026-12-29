import type { BrowserContext, Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

export const base = 'http://127.0.0.1:4187';
export const list = base + '/api/schedules';
export const day = '2030-11-03';
export const entry = {
  id: 'book', type: 'event', title: '交换藏书', calendar_id: 'personal', priority: 'medium',
  category: 'other', is_unscheduled: false, is_completed: false, all_day: false,
  start_time: day + 'T12:00:45.123', end_time: day + 'T14:00:30', reminders: ['17', '30'], location: '图书馆',
};
export const url = list + '/' + entry.id;

export async function setup(context: BrowserContext, page: Page, width = 430) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width < 390 ? 520 : 810 });
}
