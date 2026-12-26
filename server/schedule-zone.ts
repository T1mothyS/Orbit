import { getReminder } from './database/queries/preferences.js';

export function effectiveScheduleTimezone(configured?: string | null): string {
  return configured || process.env.APP_TIMEZONE || 'Asia/Shanghai';
}

/** Calendar queries and action projections use the owner's effective reminder timezone. */
export function scheduleTimezone(userId: string): string {
  return effectiveScheduleTimezone(getReminder(userId)?.timezone);
}
