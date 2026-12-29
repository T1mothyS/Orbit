import type { AiPlanOperation } from './chat-types.js';
import { dateKeyDay, shiftedDateKey } from './date-key.js';
import { hasScheduleOffset, scheduleFields, scheduleOffsetLabel, scheduleOrder, scheduleRangeText } from './schedule-time.js';

export interface ScheduleCalendar {
  date?: string;
  timezone?: string;
  relative?: boolean;
}

function dayLabel(day: string, calendar: ScheduleCalendar, years = false) {
  const date = dateKeyDay(day);
  if (!date) return '日期待核对';
  if (calendar.relative && calendar.date && !years) {
    if (day === calendar.date) return '今天';
    if (day === shiftedDateKey(calendar.date, 1)) return '明天';
  }
  const includeYear = years || !calendar.date || day.slice(0, 4) !== calendar.date.slice(0, 4);
  return day.slice(includeYear ? 0 : 5).replace(/-/g, '/') + ' · 周' + '日一二三四五六'[date.getUTCDay()];
}

export function scheduleTimeLabel(value: string, calendar: ScheduleCalendar, end?: string | null) {
  const a = scheduleFields(value, calendar.timezone);
  if (!a) return '时间待核对';
  const label = dayLabel(a.date, calendar);
  if (!a.time) return label;
  const start = label + ' ' + a.time;
  if (!end) return start;
  const b = scheduleFields(end, calendar.timezone);
  if (!b?.time || hasScheduleOffset(value) !== hasScheduleOffset(end) || scheduleOrder(end) < scheduleOrder(value)) {
    return start + ' · 结束时间待核对';
  }
  if (b.date === a.date) return label + ' ' + scheduleRangeText(value, end, calendar.timezone);
  const years = b.date.slice(0, 4) !== a.date.slice(0, 4);
  if (b.date < a.date) {
    // A local clock can roll back past midnight while the instant advances.
    return dayLabel(a.date, calendar, years) + ' ' + a.time + ' (' + scheduleOffsetLabel(value, a) + ') – '
      + dayLabel(b.date, calendar, years) + ' ' + b.time + ' (' + scheduleOffsetLabel(end, b) + ')';
  }
  const last = !years && shiftedDateKey(a.date, 1) === b.date ? '次日' : dayLabel(b.date, calendar, years);
  return dayLabel(a.date, calendar, years) + ' ' + a.time + ' – ' + last + ' ' + b.time;
}

export function allDayLabel(due: string, calendar: ScheduleCalendar, end?: string | null, plan?: string) {
  if (end && end !== due) {
    if (!dateKeyDay(end) || end < due) return dayLabel(due, calendar) + ' 全天 · 结束日期待核对';
    // Older records do not specify whether the last day is inclusive.
    const years = due.slice(0, 4) !== end.slice(0, 4);
    return '全天 · 开始 ' + dayLabel(due, calendar, years) + ' · 结束 ' + dayLabel(end, calendar, years);
  }
  const years = !!plan && plan.slice(0, 4) !== due.slice(0, 4);
  const label = dayLabel(due, calendar, years);
  if (plan) return '安排 ' + dayLabel(plan, calendar, years) + ' · 到期 ' + label;
  return label + ' 全天';
}

/** Schedule and plan cards use device time for instants, the written clock for floating dates. */
export function conversationScheduleLabel(today: string, start: string, end?: string | null, allDay?: boolean, todo?: boolean) {
  const calendar = { date: today, relative: true };
  const until = todo ? undefined : end;
  if (allDay) {
    if (typeof start !== 'string' || !dateKeyDay(start.slice(0, 10))) return '日期待核对';
    const due = start.slice(0, 10);
    if (until != null && typeof until !== 'string') return dayLabel(due, calendar) + ' 全天 · 结束日期待核对';
    return allDayLabel(due, calendar, until?.slice(0, 10));
  }
  return scheduleTimeLabel(start, calendar, until);
}

/** Use the captured plan only. Related cards show today's live values. */
export function isCycleMove(operation: AiPlanOperation) {
  return operation.type === 'update' && typeof operation.scheduleId === 'string'
    && operation.scheduleId.startsWith('reminder-cycle:');
}

export function conversationPlanLabels(today: string, operation: AiPlanOperation) {
  const { before, recurrence } = operation;
  const cycle = isCycleMove(operation);
  const writtenDay = (value?: string | null) => typeof value === 'string'
    ? dayLabel(value.slice(0, 10), { date: today, relative: true }) : '日期待核对';
  function original() {
    if (cycle) return writtenDay(before?.startTime);
    if (before?.isUnscheduled) return '无固定日期';
    if (!before?.startTime || typeof before.startTime !== 'string') return '时间待核对';
    if (typeof before.allDay !== 'boolean' || typeof before.isUnscheduled !== 'boolean') {
      return '原记录 ' + before.startTime.replace('T', ' ');
    }
    return conversationScheduleLabel(today, before.startTime, before.endTime, before.allDay, before.scheduleType === 'todo');
  }
  function preview() {
    if (cycle) return writtenDay(operation.startTime);
    if (operation.type === 'delete' && before?.startTime) return original();
    const time = operation.effectiveTime ?? operation;
    if (time.isUnscheduled) return '无具体日期 · 挂起待办';
    if (recurrence) {
      const unit = recurrence.frequency === 'monthly' ? '月' : recurrence.frequency === 'yearly' ? '年'
        : recurrence.unit === 'month' ? '月' : recurrence.unit === 'year' ? '年' : '天';
      return `每 ${recurrence.interval || 1} ${unit} · 起始 ${recurrence.anchorDate || '待确认'}`;
    }
    if (time.startTime) return conversationScheduleLabel(today, time.startTime, time.endTime, time.allDay, time.scheduleType === 'todo');
    if (operation.type === 'update' && time.endTime && time.scheduleType !== 'todo') {
      return '结束改为 ' + conversationScheduleLabel(today, time.endTime, null, time.allDay);
    }
    return '时间待确认';
  }
  return { cycle, originalTime: original(), timeLabel: preview() };
}
