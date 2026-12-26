import type { DbReminder } from './database/types.js';
import { timePartsInTimezone } from './schedule-time.js';

function timeInTimezone(date: Date, timezone: string): string {
  const { hour, minute } = timePartsInTimezone(date, timezone);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function inQuietHours(value: string, start: string, end: string): boolean {
  if (start === end) return false;
  return start < end ? value >= start && value < end : value >= start || value < end;
}

export function adjustQuietTime(preference: DbReminder | undefined, scheduledAt: string): string {
  if (!preference?.quiet_hours_enabled) return scheduledAt;
  const timezone = preference.timezone || 'Asia/Shanghai';
  const date = new Date(scheduledAt);
  const localTime = timeInTimezone(date, timezone);
  const start = preference.quiet_start ?? '22:00';
  const end = preference.quiet_end ?? '08:00';
  const validClock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!validClock.test(start) || !validClock.test(end)) throw new RangeError('静默时段无效');
  if (!inQuietHours(localTime, start, end)) return scheduledAt;
  const [endHour, endMinute] = end.split(':').map(Number);
  const [hour, minute] = localTime.split(':').map(Number);
  let minutesUntilEnd = (endHour * 60 + endMinute) - (hour * 60 + minute);
  if (minutesUntilEnd <= 0) minutesUntilEnd += 24 * 60;
  const minuteStart = Math.floor(date.getTime() / 60_000) * 60_000;
  const candidate = new Date(minuteStart + minutesUntilEnd * 60_000);
  if (timeInTimezone(candidate, timezone) === end) return candidate.toISOString();

  // An offset change can skip the requested end or repeat it. Use the first actual
  // open minute. If a whole window is skipped, recheck at the next scan boundary.
  for (let i = 1; i <= 26 * 60; i++) {
    const boundary = new Date(minuteStart + i * 60_000);
    if (!inQuietHours(timeInTimezone(boundary, timezone), start, end)) return boundary.toISOString();
  }
  return new Date(minuteStart + 26 * 3_600_000).toISOString();
}

export function quietDeadline(preference: DbReminder | undefined, at: string): string | null {
  try { return adjustQuietTime(preference, at); }
  catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

// Preference writes may run without a notification worker. Preserve the actual
// release time in the same transaction whenever the activity store is open.
type QuietEdit = (preference: DbReminder, at: string) => void;
let editSink: QuietEdit | undefined;
export function setQuietEditSink(sink: QuietEdit) { editSink = sink; }
export function quietEditSink(before: DbReminder | undefined, change: DbReminder): QuietEdit | undefined {
  if (!editSink || (!before?.quiet_hours_enabled && !change.quiet_hours_enabled)) return;
  const fields = ['quiet_hours_enabled', 'quiet_start', 'quiet_end', 'timezone'] as const;
  if (fields.some(key => change[key] !== undefined && change[key] !== before?.[key])) return editSink;
}
