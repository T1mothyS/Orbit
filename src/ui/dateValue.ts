import { dateKeyDay } from '../utils/date-key';

/** Date-only values use Gregorian calendar arithmetic without parsing a local timestamp. */
export function calendarDay(value: string): Date | undefined {
  const day = dateKeyDay(value);
  return day && day.getUTCFullYear() > 0 ? day : undefined;
}

export function isCalendarDate(value: string) { return calendarDay(value) !== undefined; }

export const calendarValue = (day: Date) => day.toISOString().slice(0, 10);

export function addCalendarDays(day: Date, count: number) {
  const next = new Date(day);
  next.setUTCDate(day.getUTCDate() + count);
  return next;
}

export function addCalendarMonths(day: Date, count: number) {
  const next = new Date(day);
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + count + 1, 0);
  next.setUTCDate(Math.min(day.getUTCDate(), next.getUTCDate()));
  return next;
}
