import { isValidDateKey, localDateKey } from '../../utils/date-key';
import { hasScheduleOffset, parseScheduleStart, scheduleFields, scheduleOrder } from '../../utils/schedule-time';
import { linkedEndTime } from './schedule-presentation';
import type { Schedule } from './schedule-types';

type Original = Pick<Schedule, 'type' | 'start_time' | 'end_time' | 'all_day' | 'is_unscheduled'>;
type Fields = {
  date: string; startTime: string; endDate: string; endTime: string;
  // An automatically linked endpoint needs its original instant through a repeated hour.
  linkedEndInstant?: string;
};

/** The start and end use the same display zone for the whole edit. */
export function initialTimes(original: Original | null | undefined, defaultDate: Date, zone: string): Fields {
  const date = original?.is_unscheduled ? '' : localDateKey(defaultDate);
  const defaults = { date, startTime: '09:00', endDate: date, endTime: '10:00' };
  if (!original || original.is_unscheduled) return defaults;
  if (original.all_day) return {
    ...defaults, date: original.start_time.slice(0, 10), endDate: (original.end_time || original.start_time).slice(0, 10),
  };
  const start = scheduleFields(original.start_time, zone);
  const end = original.end_time ? scheduleFields(original.end_time, zone) : null;
  return {
    date: start?.date ?? '', startTime: start?.time ?? '',
    endDate: end?.date ?? start?.date ?? '', endTime: original.type === 'event' ? end?.time ?? '' : defaults.endTime,
  };
}

function editedTime(day: string, time: string, previous: string | undefined, absolute: boolean, zone: string) {
  const wall = day + 'T' + time + ':00';
  const old = previous ? scheduleFields(previous, zone) : null;
  if (previous && old && absolute === hasScheduleOffset(previous)) {
    if (old.date === day && old.time === time) {
      // Minute controls must not discard seconds, precision or the selected side of a repeated hour.
      return previous;
    }
    if (absolute) {
      // Prefer the previous device offset if it still describes the edited clock.
      const delta = scheduleOrder(wall) - scheduleOrder(old.date + 'T' + old.time + ':00');
      const guess = new Date(Math.floor(scheduleOrder(previous) / 60000) * 60000 + delta);
      if (Number.isFinite(guess.getTime())) {
        const fields = scheduleFields(guess.toISOString(), zone);
        if (fields?.date === day && fields.time === time) return guess.toISOString();
      }
    }
  }
  if (!absolute) return wall;
  const instant = parseScheduleStart(wall, zone);
  if (instant) {
    const fields = scheduleFields(instant.toISOString(), zone);
    if (fields?.date === day && fields.time === time) return instant.toISOString();
  }
  throw new Error('设备时区内不存在这个时间，请重新选择。');
}

function mixedEndpoints(original?: Original | null) {
  return !!original?.end_time && !original.all_day && !original.is_unscheduled
    && hasScheduleOffset(original.start_time) !== hasScheduleOffset(original.end_time);
}

/** A repeated device hour can end at a smaller clock reading than it began. */
export function linkedEditEnd(original: Original | null | undefined, fields: Fields, startTime: string, zone: string) {
  const { date, endDate, endTime } = fields;
  if (mixedEndpoints(original)) return { endDate, endTime };
  if (original && !original.all_day && !original.is_unscheduled && hasScheduleOffset(original.start_time)) {
    try {
      const start = editedTime(date, startTime, original.start_time, true, zone);
      const end = editedTime(endDate, endTime, fields.linkedEndInstant ?? original.end_time, true, zone);
      if (scheduleOrder(end) > scheduleOrder(start)) return { endDate, endTime };
      const linkedEndInstant = new Date(scheduleOrder(start) + 3_600_000).toISOString();
      const next = scheduleFields(linkedEndInstant, zone);
      if (next) return { endDate: next.date, endTime: next.time, linkedEndInstant };
    } catch {
      // Keep the end draft. Save explains any invalid or skipped local time.
      return { endDate, endTime };
    }
  }
  return linkedEndTime(date, startTime, endDate, endTime);
}

function allDayValue(date: string, previous?: string) {
  return previous?.slice(0, 10) === date && /^(?:T00:00(?::00(?:\.000)?)?)?$/.test(previous.slice(10))
    ? previous : date + 'T00:00:00';
}

export function savedTimes(original: Original | null | undefined, form: Fields & {
  type: Schedule['type']; all_day: boolean; isUnscheduled: boolean;
}, zone: string) {
  if (form.type === 'todo' && form.isUnscheduled) {
    // Older stores require a non-null placeholder. It has no scheduling or display meaning.
    return { startTime: original?.start_time || new Date().toISOString(), endTime: '' };
  }
  if (!isValidDateKey(form.date)) throw new Error('请选择执行日期');
  const endDate = form.endDate || form.date;
  const previous = original && !original.is_unscheduled && !original.all_day ? original : null;
  const absolute = !!previous && hasScheduleOffset(previous.start_time);
  const startTime = form.all_day ? allDayValue(form.date, original?.all_day ? original.start_time : undefined)
    : editedTime(form.date, form.startTime, previous?.start_time, absolute, zone);
  if (form.type === 'event' && !form.all_day && form.endTime && previous?.end_time && mixedEndpoints(previous)) {
    const oldEnd = scheduleFields(previous.end_time, zone);
    if (oldEnd?.time === form.endTime && oldEnd.date === endDate) {
      throw new Error('原日程起止时区格式不一致，请更改结束时间或清空后保存。');
    }
  }
  if (form.type === 'event' && !form.all_day && !form.endTime
      && previous?.end_time && !scheduleFields(previous.end_time, zone)?.time) {
    throw new Error('原结束时间无法识别，请重新选择结束日期和时间。');
  }
  const hasEnd = form.type === 'event' && (form.all_day ? original?.all_day && original.end_time : form.endTime);
  if (!hasEnd) return { startTime, endTime: '' };
  if (!isValidDateKey(endDate)) throw new Error('请选择结束日期');
  const endTime = form.all_day ? allDayValue(endDate, original?.all_day ? original.end_time : undefined)
    : editedTime(endDate, form.endTime, form.linkedEndInstant ?? previous?.end_time, absolute, zone);
  if (scheduleOrder(endTime) < scheduleOrder(startTime)) throw new Error('结束时间不能早于开始时间');
  return { startTime, endTime };
}
