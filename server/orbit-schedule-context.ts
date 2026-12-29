import * as schedules from './schedule-store.js';
import { hasScheduleOffset, parseScheduleStart, zonedDayStart } from './schedule-time.js';
import { addDateDays } from './orbit-time.js';

export function schedulesForQuery(userId: string, date: string, timezone: string) {
  const next = addDateDays(date, 1);
  const start = zonedDayStart(date, timezone).getTime();
  const end = zonedDayStart(next, timezone).getTime();
  // UTC is just a coordinate for written clocks. Trigger conversion can
  // move a floating 00:30 to yesterday when the zone skipped midnight.
  const wallStart = Date.parse(date + 'T00:00:00Z');
  const wallEnd = Date.parse(next + 'T00:00:00Z');
  return schedules.getAllSchedules(userId).filter(item => {
    if (item.is_unscheduled) return false;
    if (item.all_day) return item.start_time.slice(0,10) <= date && (item.end_time || item.start_time).slice(0,10) >= date;
    if (start === end) return false;
    const until = item.type === 'todo' ? undefined : item.end_time;
    const floating = !hasScheduleOffset(item.start_time) && (!until || !hasScheduleOffset(until));
    const zone = floating ? 'UTC' : timezone;
    const left = floating ? wallStart : start;
    const right = floating ? wallEnd : end;
    const begins = parseScheduleStart(item.start_time, zone)?.getTime();
    if (begins === undefined) return false;
    const finishes = until ? parseScheduleStart(until, zone)?.getTime() ?? begins : begins;
    return finishes === begins ? begins >= left && begins < right : begins < right && finishes > left;
  });
}
