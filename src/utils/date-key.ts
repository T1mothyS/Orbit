/** A calendar key has no offset. UTC here is only a coordinate for Gregorian arithmetic. */
export function dateKeyDay(value: string): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value ? day : undefined;
}

export function isValidDateKey(value: string): boolean {
  return dateKeyDay(value) !== undefined;
}

export function shiftedDateKey(value: string, days: number): string | null {
  const day = dateKeyDay(value);
  if (!day || !Number.isSafeInteger(days)) return null;
  day.setUTCDate(day.getUTCDate() + days);
  const year = day.getUTCFullYear();
  return year >= 0 && year <= 9999 ? day.toISOString().slice(0, 10) : null;
}

export function localDateKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
