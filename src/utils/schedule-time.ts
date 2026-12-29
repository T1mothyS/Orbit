import { isValidDateKey, localDateKey } from './date-key.js';

/** Older imports may use a compact offset. Normal writes have their own stricter grammar. */
export function hasScheduleOffset(value: string): boolean {
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
}

// Date.parse accepts overflow (e.g. February 30 or 24:00). A restored bad
// row must never trigger a reminder on a different day.
function validTimestamp(value: string): boolean {
  return typeof value === 'string' && isValidDateKey(value.slice(0, 10))
    && /^[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/i.test(value.slice(10));
}

function normalizeTimestamp(value: string): string {
  return value.replace(/(\.\d{3})\d+/, '$1').replace(/[ t]/, 'T').replace(/z$/, 'Z').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
}

/** Compare two validated values of the same kind, irrespective of the host timezone. */
export function scheduleOrder(value: string): number {
  if (hasScheduleOffset(value)) return Date.parse(normalizeTimestamp(value));
  return Date.parse(value.length === 10 ? value + 'T00:00:00Z' : normalizeTimestamp(value) + 'Z');
}

function pad(value: number) { return String(value).padStart(2, '0'); }

export function dateInZone(instant: Date, zone: string): string {
  const { year, month, day } = timePartsInTimezone(instant, zone);
  return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
}

/** Date keys and floating times keep their written day. Only absolute instants can change dates. */
export function scheduleDateInTimezone(value: string, timezone: string, allDay = false): string {
  if (typeof value !== 'string') return '';
  if (allDay || value.length === 10) return isValidDateKey(value.slice(0, 10)) ? value.slice(0, 10) : '';
  if (!validTimestamp(value)) return '';
  if (!hasScheduleOffset(value)) return value.slice(0, 10);
  const instant = new Date(normalizeTimestamp(value));
  return Number.isFinite(instant.getTime()) ? dateInZone(instant, timezone) : '';
}

/** The date and time of an absolute instant must be projected as a pair, never sliced separately. */
export function scheduleFields(value: string, displayZone?: string) {
  if (isValidDateKey(value)) return { date: value, time: '' };
  if (!validTimestamp(value)) return null;
  if (hasScheduleOffset(value)) {
    const instant = new Date(normalizeTimestamp(value));
    if (!Number.isFinite(instant.getTime())) return null;
    if (!displayZone) return {
      date: localDateKey(instant), time: `${pad(instant.getHours())}:${pad(instant.getMinutes())}`,
    };
    const parts = timePartsInTimezone(instant, displayZone);
    return {
      date: `${String(parts.year).padStart(4, '0')}-${pad(parts.month)}-${pad(parts.day)}`,
      time: `${pad(parts.hour)}:${pad(parts.minute)}`,
    };
  }
  return { date: value.slice(0, 10), time: value.slice(11, 16) };
}

/** Local calendar navigation, including date-only keys, must never go through UTC midnight. */
export function parseScheduleDate(value: string): Date {
  if (isValidDateKey(value)) return new Date(value + 'T00:00:00');
  return new Date(validTimestamp(value) ? normalizeTimestamp(value) : NaN);
}

/** All-day dates are not instants, even in older data that includes an offset. */
export function scheduleDisplayDate(item: { start_time: string; all_day: boolean }): Date {
  return parseScheduleDate(item.all_day ? item.start_time?.slice(0, 10) : item.start_time);
}

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();

export function timePartsInTimezone(date: Date, timezone: string): LocalDateTimeParts {
  let formatter = timeFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      era: 'short',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    if (timeFormatters.size >= 64) timeFormatters.delete(timeFormatters.keys().next().value!);
    timeFormatters.set(timezone, formatter);
  }
  const parts = formatter.formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    year: values.era === 'BC' ? 1 - Number(values.year) : Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
    millisecond: date.getUTCMilliseconds(),
  };
}

function timezoneOffsetMs(date: Date, timezone: string): number {
  const parts = timePartsInTimezone(date, timezone);
  // Date.UTC(year, ...) would turn years 0–99 into 1900–1999.
  const localAsUtc = new Date(0);
  localAsUtc.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  localAsUtc.setUTCHours(parts.hour, parts.minute, parts.second, parts.millisecond);
  return localAsUtc.getTime() - date.getTime();
}

/** First instant of an account calendar day. A clock
 * change can skip midnight or make it occur twice. Skipping a whole
 * date gives it the same boundary as the next day. */
export function zonedDayStart(day: string, timezone: string): Date {
  if (!isValidDateKey(day)) throw new RangeError('日期无效');
  const midnight = Date.parse(day + 'T00:00:00Z');
  const margin = 36 * 3_600_000;
  const candidates = [midnight - margin, midnight + margin]
    .map(probe => midnight - timezoneOffsetMs(new Date(probe), timezone))
    .sort((a, b) => a - b);
  for (const candidate of candidates) {
    const instant = new Date(candidate);
    if (candidate + timezoneOffsetMs(instant, timezone) === midnight) return instant;
  }
  // A forward jump straddles midnight. The old and new offset guesses
  // bracket the transition, even if it was not exactly at the hour.
  return firstAfterGap(candidates[0], candidates[1], midnight, timezone);
}

function firstAfterGap(lo: number, hi: number, wall: number, timezone: string): Date {
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (mid + timezoneOffsetMs(new Date(mid), timezone) < wall) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

/**
 * 解析日程保存的开始时间。表单产生的是不带偏移量的用户本地时间，AI/导入数据也可能带 Z 或显式偏移量。
 */
export function parseScheduleStart(value: string, timezone: string): Date | null {
  const input = typeof value === 'string' ? value.trim() : '';
  if (!validTimestamp(input)) return null;
  const wallTimeMs = scheduleOrder(input);
  if (!Number.isFinite(wallTimeMs)) return null;
  if (hasScheduleOffset(input)) return new Date(wallTimeMs);

  let candidate = new Date(wallTimeMs);
  try {
    // Preserve the existing three adjustments. A skipped wall time can oscillate between two
    // offsets, and a repeated wall time can converge to a different side in each zone.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const adjusted = new Date(wallTimeMs - timezoneOffsetMs(candidate, timezone));
      if (adjusted.getTime() === candidate.getTime()) return adjusted;
      candidate = adjusted;
    }
    return candidate;
  } catch {
    return null;
  }
}

/** Order real instants monotonically, even if a rollback crosses midnight.
 * Missing clocks sit just before the transition, in their written order. */
export function zonedClockOrder(value: string, timezone: string, allDay = false) {
  const undated = { at: Infinity, gap: 0 };
  const clock = allDay ? scheduleDateInTimezone(value, timezone, true) : value;
  if (allDay ? !clock : !validTimestamp(clock)) return undated;
  const instant = allDay ? zonedDayStart(clock, timezone) : parseScheduleStart(clock, timezone);
  if (!instant) return undated;
  const at = instant.getTime();
  if (hasScheduleOffset(clock)) return { at, gap: 0 };

  const wall = scheduleOrder(clock);
  const gap = wall - (at + timezoneOffsetMs(instant, timezone));
  if (allDay || !gap) return { at, gap };
  // The two offset guesses for a missing wall time straddle the jump.
  const other = at + gap;
  const edge = firstAfterGap(Math.min(at, other), Math.max(at, other), wall, timezone);
  return { at: edge.getTime(), gap: wall - (edge.getTime() + timezoneOffsetMs(edge, timezone)) };
}

/** Rank written wall clocks even in a spring gap. Count a repeated hour twice
 * so that the second 01:10 follows the first 01:45, including mixed lists. */
export function displayClockOrder(value: string): number {
  const instant = parseScheduleDate(value);
  if (!Number.isFinite(instant.getTime())) return -Infinity;
  const midnight = new Date(instant);
  midnight.setHours(0, 0, 0, 0);
  const offset = instant.getTimezoneOffset();
  const repeated = Math.max(0, offset - midnight.getTimezoneOffset());
  const wall = hasScheduleOffset(value) ? instant.getTime() - offset * 60_000 : scheduleOrder(value);
  return wall + repeated * 60_000;
}

export function scheduleOffsetLabel(value: string, fields: { date: string; time: string }) {
  const minutes = scheduleOrder(fields.date + 'T' + fields.time) / 60_000 - Math.floor(scheduleOrder(value) / 60_000);
  return 'UTC' + (minutes < 0 ? '-' : '+') + pad(Math.floor(Math.abs(minutes) / 60)) + ':' + pad(Math.abs(minutes) % 60);
}

/** Keep both endpoints visible across dates and repeated hours, even for equal clock labels. */
export function scheduleRangeText(start: string, end?: string | null, zone?: string, separator = '–'): string {
  const a = scheduleFields(start, zone);
  if (!a?.time) return '';
  const b = end ? scheduleFields(end, zone) : null;
  if (!end || !b?.time) return a.time;
  if (b.date !== a.date) return a.time + separator + b.date + ' ' + b.time;
  if (hasScheduleOffset(start) && hasScheduleOffset(end) && b.time <= a.time && scheduleOrder(end) > scheduleOrder(start)) {
    const first = scheduleOffsetLabel(start, a), last = scheduleOffsetLabel(end, b);
    if (first !== last) return a.time + ' (' + first + ')' + separator + b.time + ' (' + last + ')';
  }
  return b.time !== a.time ? a.time + separator + b.time : a.time;
}
