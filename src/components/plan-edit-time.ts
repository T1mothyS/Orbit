import { dateKeyDay, shiftedDateKey } from '../utils/date-key';
import type { AiPlanOperation } from '../utils/chat-types';
import { isCycleMove } from '../utils/schedule-label';
import { hasScheduleOffset } from '../utils/schedule-time';
import { initialTimes, savedTimes } from './calendar/schedule-edit-time';

export function timing(operation: AiPlanOperation) {
  const source = operation.effectiveTime ?? operation;
  if (isCycleMove(operation)) return {
    type: operation.scheduleType ?? 'todo', all_day: true, is_unscheduled: false,
    start_time: operation.startTime || '', end_time: undefined,
  };
  return {
    type: source.scheduleType ?? (source.isUnscheduled ? 'todo' : 'event'),
    start_time: source.startTime || '',
    end_time: source.endTime || undefined,
    all_day: !!source.allDay,
    is_unscheduled: !!source.isUnscheduled,
  };
}

export function planEditTimes(operation: AiPlanOperation, zone: string) {
  const original = timing(operation);
  const { date, startTime, endDate, endTime } = initialTimes(original, new Date(), zone);
  return {
    type: original.type, allDay: original.all_day, isUnscheduled: original.is_unscheduled,
    startDate: date, startTime: startTime || '09:00', endDate,
    endTime: original.type === 'todo' || original.all_day || original.is_unscheduled ? '' : endTime,
  };
}

export function absolutePlanTime(operation: AiPlanOperation) {
  const original = timing(operation);
  return !original.all_day && !original.is_unscheduled && hasScheduleOffset(original.start_time);
}

type PlanTimes = ReturnType<typeof planEditTimes>;

/** The end date of an all-day plan is read-only. Keep its written span when moving it. */
export function movedPlanEnd(operation: AiPlanOperation, day: string) {
  const source = timing(operation);
  if (!source.all_day || !source.end_time || source.type !== 'event') return day;
  const start = dateKeyDay(source.start_time.slice(0, 10));
  const end = dateKeyDay(source.end_time.slice(0, 10));
  if (!start || !end || end < start) return '';
  return shiftedDateKey(day, (end.getTime() - start.getTime()) / 86_400_000) || '';
}

/** Send only the changed fields. A missing end is distinct from removing one. */
export function changedPlanTimes(operation: AiPlanOperation, form: PlanTimes, zone: string) {
  const original = timing(operation);
  const before = planEditTimes(operation, zone);
  const type = form.isUnscheduled ? 'todo' : form.type;
  const allDay = !form.isUnscheduled && form.allDay;
  const patch = {
    ...(type !== before.type && { type }),
    ...(allDay !== before.allDay && { allDay }),
    ...(form.isUnscheduled !== before.isUnscheduled && { isUnscheduled: form.isUnscheduled }),
  };
  if (form.isUnscheduled) return patch;
  // The timed input keeps its own end even when temporarily hidden.
  const endDate = allDay ? movedPlanEnd(operation, form.startDate) : form.endDate;
  if (!Object.keys(patch).length && form.startDate === before.startDate && form.startTime === before.startTime
    && endDate === before.endDate && (allDay || form.endTime === before.endTime)) return patch;

  if (type === 'event' && (allDay ? original.all_day && original.end_time : form.endTime)
    && !endDate) throw new Error('请选择有效的结束日期。');
  const { startTime, endTime } = savedTimes(original, {
    ...form, date: form.startDate, endDate, type, all_day: allDay,
  }, zone);
  return {
    ...patch,
    ...(startTime !== original.start_time || original.is_unscheduled ? { startTime } : {}),
    ...(endTime !== (original.end_time || '') && { endTime: endTime || null }),
  };
}
