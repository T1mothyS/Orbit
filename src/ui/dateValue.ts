/** Date-only values use Gregorian calendar arithmetic without parsing a local timestamp. */
export function calendarDay(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return undefined;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value ? day : undefined;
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
