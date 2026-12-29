import { isValidDateKey, localDateKey } from './date-key';
import { hasScheduleOffset, parseScheduleDate, timePartsInTimezone } from './schedule-time';

/** URL and service boundaries are instants. Only the picker accepts local input. */
export function reportTimestamp(value: string) {
  // Match the service's exception for UTC instants crossing year zero.
  if (/^(?:-000001-12-31|\+010000-01-01)T/.test(value)) {
    const stored = new Date(value);
    return Number.isFinite(stored.getTime()) && stored.toISOString() === value ? value : '';
  }
  if (!hasScheduleOffset(value)) return '';
  const instant = parseScheduleDate(value);
  return Number.isFinite(instant.getTime()) ? instant.toISOString() : '';
}

const pad = (n: number) => String(n).padStart(2, '0');

export function reportWallTime(value: string, timezone: string) {
  const date = new Date(reportTimestamp(value));
  const { year, month, day, hour, minute, second, millisecond } = timePartsInTimezone(date, timezone);
  const stamp = String(year).padStart(4, '0') + '-' + pad(month) + '-' + pad(day);
  const fraction = millisecond ? '.' + String(millisecond).padStart(3, '0') : '';
  return stamp + ' ' + pad(hour) + ':' + pad(minute) + ':' + pad(second) + fraction;
}

function localMinute(date: Date) {
  const key = localDateKey(date);
  // The shared picker accepts years 0001..9999. Reports themselves can
  // include year zero, even when the device is across a UTC year boundary.
  if (!isValidDateKey(key) || date.getFullYear() < 1) return '';
  return key + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function reportMinute(value: string) {
  const timestamp = reportTimestamp(value);
  return timestamp ? localMinute(new Date(timestamp)) : '';
}

export function resolveReportMinute(draft: string, original: string) {
  // A minute alone cannot distinguish a repeated hour or retain the
  // original sub-minute precision. Do not round untouched boundaries.
  if (!draft) return '';
  if (original && draft === reportMinute(original)) return reportTimestamp(original);
  const instant = parseScheduleDate(draft);
  // A skipped wall time must not move into a later part of the same day.
  if (!Number.isFinite(instant.getTime()) || localMinute(instant) !== draft) return '';
  return instant.toISOString();
}

export function reportRangeIssue(from: string, to: string) {
  const duration = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(duration)) return '请选择设备时区中有效的日期和时间。';
  if (duration <= 0) return '结束时刻须晚于开始。';
  if (duration > 367 * 86_400_000) return '时间范围不能超过 367 天。';
  return '';
}
