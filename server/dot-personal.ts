import { createHash } from 'node:crypto';
import * as db from './db.js';
import { canDeliverDot } from './dot-daily.js';
import { getDailyActionSnapshot, dailyActionScheduleDate } from './daily-action.js';
import { getAllSchedules } from './schedule-store.js';
import { parseScheduleStart, scheduleDateInTimezone } from './schedule-time.js';
import { getDailyWeather, reminderWeatherLocation } from './weather-service.js';
import { dotInbox } from './user-mail-service.js';
import { orbitObjectPath } from '../src/utils/orbit-links.js';
import type { DotDay, DotPersonal } from '../src/utils/dot-reader.js';

export function dotDay(userId: string, date: string, now = new Date()): DotDay {
  try {
    const { items, timezone } = getDailyActionSnapshot(userId, date, now);
    const all = getAllSchedules(userId).filter(s => !s.is_completed && !s.id.startsWith('reminder-cycle:'));
    const tomorrow = new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0,10);
    const tasks = all.filter(s => s.type === 'todo').map(s => ({
      entry: s, due: s.is_unscheduled ? null : dailyActionScheduleDate(s, timezone),
    })).filter(t => !t.due || t.due <= tomorrow)
      .sort((a,b) => {
        const rank = (day: string | null) => !day ? 2 : day < date ? 0 : day === date ? 1 : 3;
        const priority = { high: 0, medium: 1, low: 2 };
        return rank(a.due) - rank(b.due) || priority[a.entry.priority] - priority[b.entry.priority] ||
          a.entry.start_time.localeCompare(b.entry.start_time);
      }).map(({entry:s, due}) => ({
        id: s.id, title: s.title.slice(0,120), href: orbitObjectPath({type:'schedule', id:s.id, date:due ?? undefined}),
        label: !due ? '挂起待办' : due < date ? due.slice(5).replace('-', '/') + ' 逾期' : due === date ? '今日' : '明日',
      }));
    const events = items.filter(s => s.type !== 'todo').map(s => {
      const start = parseScheduleStart(s.startTime, timezone);
      const end = s.endTime ? parseScheduleStart(s.endTime, timezone) : start;
      return { title: s.title.slice(0,120), href: s.current?.href ?? undefined,
        startMs: !s.allDay && start ? +start : null, endMs: !s.allDay && end ? +end : null,
        location: s.type === 'event' ? all.find(a => a.id === s.sourceId)?.location?.slice(0,60) : undefined,
        time: s.allDay || !start ? '全天' : start.toLocaleTimeString('zh-CN', {
          hour:'2-digit',minute:'2-digit', hourCycle:'h23',timeZone:timezone }),
        ended: !s.allDay && !!end && end.getTime() < now.getTime() };
    });
    // Today's action snapshot is start-date based. Include events already in progress at midnight.
    for (const s of all) {
      if (s.type !== 'event' || !s.end_time || s.is_unscheduled) continue;
      const from = dailyActionScheduleDate(s, timezone);
      const end = parseScheduleStart(s.all_day && /^\d{4}-\d\d-\d\d$/.test(s.end_time)
        ? s.end_time+'T00:00:00' : s.end_time, timezone);
      if (!from || from >= date || !end || scheduleDateInTimezone(new Date(+end - 1).toISOString(), timezone, false) < date) continue;
      events.unshift({title:s.title.slice(0,120), time:'跨日', location:s.location?.slice(0,60),
        startMs:s.all_day ? null : Number.NEGATIVE_INFINITY,endMs:s.all_day ? null : +end,
        href:orbitObjectPath({type:'schedule',id:s.id,date:from}), ended:+end <= +now});
    }
    events.sort((a,b) => Number(a.ended) - Number(b.ended));
    const visible = events.slice(0,5).map(({startMs,endMs,...event},i)=>({
      ...event, conflict:startMs!==null && endMs!==null && endMs>startMs && events.some((other,j)=>
        i!==j && other.startMs!==null && other.endMs!==null && other.endMs>other.startMs &&
        other.startMs<endMs && other.endMs>startMs),
    }));
    return { tasks:tasks.slice(0,6), events:visible,
      remaining: Math.max(0, tasks.length-6) + Math.max(0,events.length-5) };
  } catch { return {tasks:[], events:[], remaining:0, error:'日程与待办读取失败'}; }
}

export async function dotWeather(userId: string, date: string): Promise<DotPersonal['weather']> {
  const pref = db.getReminder(userId);
  const location = reminderWeatherLocation(pref);
  if (!location) return { state:'unconfigured' };
  const place = pref?.home_location_name || '';
  try {
    const w = await getDailyWeather(location, date, {totalTimeoutMs:6000});
    return {state:'available',place,code:w.weatherCode,description:w.description,
      low:w.temperatureMin,high:w.temperatureMax,rain:w.precipitationProbabilityMax,cached:w.source === 'cache' || w.isStale};
  } catch { return {state:'unavailable', place}; }
}

// Coalesce only concurrent reads. No cache in the issue, browser storage, logs or send queue.
const active = new Map<string, Promise<DotPersonal>>();
export async function dotPersonal(userId: string, recipient: string, date: string): Promise<DotPersonal> {
  function permitted() {
    return canDeliverDot(userId, date, recipient) && db.getReminderEmail(userId) === recipient;
  }
  if (!permitted()) throw Error('DOT_BINDING_CHANGED');
  // A binding can change within one millisecond. Keep addresses and credentials out of map keys.
  function bindingKey() {
    const account = db.getUserMailAccount(userId);
    return createHash('sha256').update(JSON.stringify([
      userId, date, recipient, account?.id, account?.updated_at, account?.provider,
      account?.enabled, account?.username, account?.encrypted_auth_code,
    ])).digest('hex');
  }
  const key = bindingKey();
  let pending = active.get(key);
  if (!pending) {
    pending = Promise.all([dotWeather(userId,date),dotInbox(userId,recipient,undefined,permitted)])
      .then(([weather,inbox]) => ({weather,inbox})).finally(() => active.delete(key));
    active.set(key,pending);
  }
  const data = await pending;
  if (!permitted()) throw Error('DOT_BINDING_CHANGED');
  if (key !== bindingKey())
    return {weather:data.weather,inbox:{label:'邮箱设置已变更',rows:[]}};
  return data;
}
