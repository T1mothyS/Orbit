import { dateKeyDay } from '../src/utils/date-key.js';
import { zonedClockOrder } from '../src/utils/schedule-time.js';
import { scheduleDateInTimezone, scheduleFields, scheduleRangeText } from './schedule-time.js';

type QuerySchedule = {
  start_time: string;
  end_time?: string | null;
  all_day?: boolean;
  is_unscheduled?: boolean;
  type?: string;
};

export function queryDateLabel(day: string, padded = false): string {
  const date = dateKeyDay(day);
  if (!date) return '日期待核对';
  const weekday = '周' + '日一二三四五六'[date.getUTCDay()];
  return padded ? `${day.slice(5, 7)}月${day.slice(8, 10)}日(${weekday})`
    : `${date.getUTCMonth() + 1}月${date.getUTCDate()}日（${weekday}）`;
}

export function orderedQuerySchedules<T extends QuerySchedule>(items: readonly T[], timezone: string) {
  return items.map(item => {
    const order = item.is_unscheduled ? { at: Infinity, gap: 0 }
      : zonedClockOrder(item.start_time, timezone, item.all_day);
    return { item, ...order };
  })
    .sort((a, b) => a.at - b.at || a.gap - b.gap || Number(!!b.item.all_day) - Number(!!a.item.all_day))
    .map(row => row.item);
}

export function queryPeriod(item: QuerySchedule, days: string[], timezone: string) {
  if (item.is_unscheduled) return;
  if (item.all_day) return 'allDay';
  const first = scheduleFields(item.start_time, timezone);
  if (!first?.time) return;
  if (!days.includes(first.date) && item.type !== 'todo' && item.end_time) {
    const last = scheduleFields(item.end_time, timezone);
    if (last && days.some(day => first.date < day && day <= last.date)) return 'ongoing';
  }
  const hour = Number(first.time.slice(0, 2));
  return hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
}

export function queryTimeLabel(item: QuerySchedule, timezone: string) {
  if (item.is_unscheduled) return '无固定日期';
  const day = scheduleDateInTimezone(item.start_time, timezone, item.all_day);
  if (!day) return '时间待核对';
  const label = queryDateLabel(day, true);
  if (item.all_day) return label + ' 全天';
  const clock = scheduleRangeText(item.start_time, item.type === 'todo' ? null : item.end_time, timezone, '~');
  return clock ? label + ' ' + clock : label;
}
