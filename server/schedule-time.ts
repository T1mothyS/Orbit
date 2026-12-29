import { hasScheduleOffset, parseScheduleStart, scheduleOrder } from '../src/utils/schedule-time.js';
import { isValidDateKey } from './date-key.js';
export { hasScheduleOffset, parseScheduleStart };
export { dateInZone, zonedDayStart, scheduleDateInTimezone, scheduleFields, scheduleRangeText, timePartsInTimezone } from '../src/utils/schedule-time.js';

/** Shared by normal writes; legacy backup restoration deliberately bypasses this check. */
type ScheduleTime = { type?: string; is_unscheduled?: boolean; all_day?: boolean; start_time?: string; end_time?: string };

export function validateScheduleTime(value: ScheduleTime, existing?: ScheduleTime): void {
  if (value.is_unscheduled) {
    if (value.type !== 'todo' || value.all_day) throw new Error('无固定期限仅适用于非全天待办');
    return;
  }
  const start = value.start_time || '';
  // An unchanged imported value can retain its original sub-millisecond precision or offset.
  // A new or changed value must always pass the normal write grammar.
  const old = !value.all_day && existing && !existing.all_day && !existing.is_unscheduled && existing.type === value.type
    ? existing : undefined;
  validateDateTime(start, Boolean(value.all_day), '开始', old?.start_time);
  // 待办没有持续时长，结束字段在所有正常写入入口统一丢弃。
  const end = value.type === 'todo' ? undefined : value.end_time;
  if (end) {
    validateDateTime(end, Boolean(value.all_day), '结束', old?.end_time);
    if (!value.all_day && hasScheduleOffset(start) !== hasScheduleOffset(end)) {
      throw new Error('开始和结束时间必须使用一致的时区格式');
    }
    const reversed = value.all_day
      ? end.slice(0, 10) < start.slice(0, 10)
      : scheduleOrder(end) < scheduleOrder(start);
    if (reversed) throw new Error('结束时间不能早于开始时间');
  }
}

function validateDateTime(value: string, allDay: boolean, label: string, previous?: string): void {
  if (value === previous && parseScheduleStart(value, 'UTC')) return;
  const format = allDay
    ? /^\d{4}-\d{2}-\d{2}(?:T00:00(?::00(?:\.000)?)?)?$/
    : /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/;
  if (typeof value !== 'string' || value.length > 64 || !format.test(value)) {
    throw new Error(allDay ? '全天事项必须使用日期或当天零点；请明确选择全天或定时' : `${label}时间格式不正确，请明确日期、时间及全天状态`);
  }
  if (!isValidDateKey(value.slice(0, 10)) || !Number.isFinite(scheduleOrder(value))) {
    throw new Error(`${allDay ? '全天' : label}日期不正确`);
  }
}
