import { dateInZone as zonedDate, parseScheduleStart, zonedDayStart, scheduleDateInTimezone } from './schedule-time.js';
import { isValidDateKey, shiftedDateKey } from './date-key.js';

const clock = String.raw`(?:(?:凌晨|早上|上午|中午|下午|傍晚|晚上)\s*)?(?<![\d:：])\d{1,2}\s*(?:[:：]\s*\d{2}|[点时](?:\s*(?:半|\d{1,2}(?:\s*分|(?!\s*[\d月日号点时:：]))))?)(?![\d:：])`;
const absoluteDate = /(?<![\d:：])(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})(?:[日号]|(?![\d:：]))/g;
const relativeDate = /大后天|后天|明天|明日|tomorrow|大前天|前天|昨天|昨日|yesterday|今天|今日|本日|today/g;
const weekdayDate = /(上|下|本|这)?(?:周|星期)([一二三四五六日天])/g;
const dayOffset = /(\d{1,3}|[一二两三四五六七八九十])天(后|前)/g;

function withoutClocks(text: string) {
  return text.toLowerCase().replace(new RegExp(clock, 'g'), ' ');
}

export function findClockRange(text: string) {
  return new RegExp(`${clock}\\s*(?:[-–—－~～]|至|到)\\s*${clock}`).exec(text)?.[0];
}

export function dateInZone(now: Date, timezone = 'Asia/Shanghai'): string {
  return zonedDate(now, timezone);
}

export function addDateDays(date: string, days: number): string {
  const next = shiftedDateKey(date, days);
  if (!next) throw new RangeError('日期超出支持范围');
  return next;
}

export function resolveQueryDates(text: string, anchor: string, options: { upcoming?: boolean } = {}): string[] {
  if (!isValidDateKey(anchor)) throw new Error('查询基准日期无效');
  const dates = new Set<string>();
  const add = (date: string) => { if (!isValidDateKey(date))throw new Error('查询日期无效，请核对年月日'); dates.add(date); };
  const now = new Date(`${anchor}T12:00:00Z`);
  const weekday = now.getUTCDay() || 7;
  let rest = withoutClocks(text).replace(absoluteDate, (_, y, m, d) => {
    add(`${y || anchor.slice(0, 4)}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
    return ' ';
  });
  const hasAbsoluteDate = dates.size > 0;
  if (hasAbsoluteDate) rest = rest.replace(/[（(]\s*(?:[上下本这])?(?:周|星期)[一二三四五六日天]\s*[）)]/g, ' ');
  rest = rest.replace(weekdayDate, (_, which, day) => {
    const index = '一二三四五六日'.indexOf(day === '天' ? '日' : day) + 1;
    const upcoming = options.upcoming && !hasAbsoluteDate && !which && index < weekday;
    add(addDateDays(anchor, index - weekday + (which === '下' || upcoming ? 7 : which === '上' ? -7 : 0)));
    return ' ';
  });
  rest = rest.replace(relativeDate, word => {
    const offset = /大后天/.test(word) ? 3 : /后天/.test(word) ? 2 : /明天|明日|tomorrow/.test(word) ? 1 : /大前天/.test(word) ? -3 : /前天/.test(word) ? -2 : /昨天|昨日|yesterday/.test(word) ? -1 : 0;
    add(addDateDays(anchor, offset)); return ' ';
  });
  rest = rest.replace(dayOffset, (_, n, direction) => {
    const count = /^\d+$/.test(n) ? Number(n) : ({一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10} as Record<string,number>)[n];
    if (count <= 365) add(addDateDays(anchor, count * (direction === '前' ? -1 : 1))); return ' ';
  });
  if(/周末/.test(rest)){const shift=/下周末/.test(rest)?7:/上周末/.test(rest)?-7:0;add(addDateDays(anchor,6-weekday+shift));add(addDateDays(anchor,7-weekday+shift));rest=rest.replace(/(?:下|上|本|这)?周末/g,' ');}
  const week = /(下周|下星期|next week|上周|上星期|last week|本周|这周|this week)/.exec(rest)?.[0];
  if (week) {
    const shift = /下|next/.test(week) ? 7 : /上|last/.test(week) ? -7 : 0;
    for (let i = 0; i < 7; i++) add(addDateDays(anchor, 1 - weekday + shift + i));
  }
  if (/本月|这月|下月|上月/.test(rest)) {
    const shift = /下月/.test(rest) ? 1 : /上月/.test(rest) ? -1 : 0;
    const first = new Date(now);
    first.setUTCMonth(first.getUTCMonth() + shift, 1);
    if (first.getUTCFullYear() < 0 || first.getUTCFullYear() > 9999) throw new RangeError('日期超出支持范围');
    const last = new Date(first);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    const end = last.getUTCDate();
    for (let i = 1; i <= end; i++) add(`${first.toISOString().slice(0, 8)}${String(i).padStart(2, '0')}`);
  }
  return dates.size ? [...dates].sort() : [anchor];
}

/** A date correction overrides earlier turns; a time-only reply keeps the preceding date. */
export function resolveDraftDates(texts: string[], anchor: string): string[] {
  const dated = texts.find(text => {
    const dateText = withoutClocks(text);
    return [absoluteDate, relativeDate, weekdayDate, dayOffset].some(pattern => !dateText.matchAll(pattern).next().done)
      || /周末|[上下本这](?:周|月)|(?:next|last|this) week/.test(dateText);
  });
  return resolveQueryDates(dated || texts[0] || '', anchor, { upcoming: true });
}

/** An annotation must agree with its absolute date, rather than add a second event. */
export function dateClarification(text: string, anchor: string): string | null {
  const [absolute] = withoutClocks(text).matchAll(absoluteDate);
  try { resolveQueryDates(text, anchor); } catch { return '这段日期无法确定，请核对具体年月日。'; }
  if (!absolute) return null;
  const year = absolute[1] || anchor.slice(0,4), month = absolute[2], day = absolute[3];
  const date = `${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`;
  const annotation = /[（(]\s*((?:上|下|本|这)?(?:周|星期)[一二三四五六日天])\s*[）)]/.exec(text)?.[1];
  if (annotation) {
    const expected = '一二三四五六日'.indexOf(annotation.at(-1)!.replace('天','日')) + 1;
    const actual = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
    if (expected !== actual || (/^[上下本这]/.test(annotation) && !resolveQueryDates(annotation,anchor).includes(date))) return `“${date}”与“${annotation}”不一致，请确认以哪个日期为准。`;
  }
  const crossYear=(Number(anchor.slice(5,7))>=11&&Number(month)<=2)||(Number(anchor.slice(5,7))<=2&&Number(month)>=11);
  if (!absolute[1] && (crossYear||date < anchor && /下|明年|将|即将|准备|计划/.test(text))) return `这里的${month}月${day}日是指哪一年？请确认完整日期。`;
  const relative=text.match(/大后天|后天|明天|明日|tomorrow|大前天|前天|昨天|昨日|yesterday|今天|今日|today|(?:上|下|本|这)(?:周|星期)[一二三四五六日天]/g)||[];
  if(relative.some(word=>!resolveQueryDates(word,anchor).includes(date)))return `“${date}”与相对日期描述不一致，请确认具体日期。`;
  return null;
}

export function statisticsPeriod(period: string, anchor: string): { start: string; end: string } {
  if (!isValidDateKey(anchor) || !['week', 'month', 'year'].includes(period)) throw new Error('统计日期或周期无效');
  const value = new Date(`${anchor}T12:00:00Z`);
  if (period === 'week') { const start = addDateDays(anchor, 1 - (value.getUTCDay() || 7)); return { start, end: addDateDays(start, 6) }; }
  if (period === 'year') return { start: `${anchor.slice(0,4)}-01-01`, end: `${anchor.slice(0,4)}-12-31` };
  value.setUTCMonth(value.getUTCMonth() + 1, 0);
  return { start: anchor.slice(0, 7) + '-01', end: value.toISOString().slice(0, 10) };
}

/** All-day starts are civil dates even if a legacy row includes a time.
 * A custom interval or an ordered list needs the corresponding instant.
 * This cache belongs to one report only. */
export function reportClock(timezone: string) {
  const days = new Map<string, number>();
  return (value: string, allDay = false): number => {
    if (!allDay) return parseScheduleStart(value, timezone)?.getTime() ?? NaN;
    const date = scheduleDateInTimezone(value, timezone, true);
    if (!date) return NaN;
    const cached = days.get(date);
    if (cached !== undefined) return cached;
    const start = zonedDayStart(date, timezone).getTime();
    days.set(date, start);
    return start;
  };
}
