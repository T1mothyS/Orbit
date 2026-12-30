import type { DailyActionItem, DailyActionSnapshot, DailyActionWeather } from '../utils/daily-action';
import { isValidDateKey } from '../utils/date-key';
import { isDisplayTimezone } from '../utils/display-timezone';
import { hasScheduleOffset, scheduleDateInTimezone, scheduleFields } from '../utils/schedule-time';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const optional = (value: unknown): value is string | null | undefined => value == null || typeof value === 'string';

type OptionalLinks = 'endTime' | 'dueDate' | 'instanceId' | 'scheduleId';
type StoredRow = Omit<DailyActionItem, 'current' | OptionalLinks> & Partial<Pick<DailyActionItem, OptionalLinks>> & { current?: unknown };

function itemFacts(item: unknown): item is StoredRow {
  return isRecord(item) && text(item.id) && text(item.sourceId) && text(item.title)
    && (item.sourceType === 'schedule' || item.sourceType === 'reminder')
    && (item.type === 'todo' || item.type === 'event' || item.type === 'reminder')
    && text(item.startTime) && optional(item.endTime) && optional(item.dueDate)
    && optional(item.instanceId) && optional(item.scheduleId)
    && typeof item.allDay === 'boolean' && typeof item.completed === 'boolean';
}

// Earlier clients also used the unfiltered reminders page and task-only links.
function matchesReminder(href: string | null | undefined, task: string, cycle: string | null) {
  if (!href || href === '/reminders') return true;
  if (!href.startsWith('/reminders?')) return false;
  const query = new URLSearchParams(href.slice('/reminders?'.length));
  const tasks = query.getAll('task'), periods = query.getAll('cycle');
  return tasks.length === 1 && tasks[0] === task
    && (!periods.length || (periods.length === 1 && periods[0] === cycle));
}

// The frozen facts can still be displayed if the live projection is missing
// or inconsistent. Never give a historical reminder a schedule's toggle.
function projectItems(items: unknown, latest: boolean): DailyActionItem[] | undefined {
  if (!Array.isArray(items) || !items.every(itemFacts) || new Set(items.map(item => item.id)).size !== items.length) return;
  const rows: DailyActionItem[] = [];
  for (const { current, ...item } of items) {
    const facts = { ...item, instanceId: item.instanceId ?? null, scheduleId: item.scheduleId ?? null,
      endTime: item.endTime ?? null, dueDate: item.dueDate ?? null };
    const reminder = facts.type === 'reminder';
    if (latest && facts.id !== (reminder ? `reminder:${facts.sourceId}:${facts.instanceId}` : `schedule:${facts.sourceId}`)) return;
    const target = reminder ? 'reminder-cycle:' + facts.instanceId : facts.sourceId;
    const consistent = reminder ? facts.sourceType === 'reminder' && text(facts.instanceId)
      : facts.sourceType === 'schedule' && !facts.instanceId && !facts.sourceId.startsWith('reminder-cycle:');
    if (isRecord(current) && typeof current.available === 'boolean' && typeof current.completed === 'boolean'
        && typeof current.editable === 'boolean' && optional(current.href) && optional(current.scheduleId)
        // An old cycle may have lost its calendar link. Only the task and
        // instance identify the cycle. Never use an obsolete link to edit it.
        && consistent && (facts.scheduleId == null || facts.scheduleId === target
          || (!latest && reminder && current.scheduleId == null))
        && (!reminder || matchesReminder(current.href, facts.sourceId, facts.instanceId))
        && (current.available ? current.scheduleId === target || (reminder && current.scheduleId == null)
          : current.scheduleId == null && !current.editable)) {
      rows.push({ ...facts, current: {
        available: current.available, editable: current.editable, completed: current.completed,
        scheduleId: current.scheduleId ?? null, href: current.href ?? null,
      } });
    } else if (latest) return;
    else rows.push(facts);
  }
  return rows;
}

export function dailyHistoryItems(items: unknown) {
  return projectItems(items, false);
}

export function dailyWeather(value: unknown): DailyActionWeather {
  if (isRecord(value)) {
    if (value.state === 'unconfigured') return { state: 'unconfigured' };
    const place = typeof value.place === 'string' ? value.place : '';
    const metric = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? n : null;
    if (value.state === 'available' && text(value.description) && typeof value.code === 'number') {
      return { state: 'available', place, code: value.code, description: value.description,
        low: metric(value.low), high: metric(value.high), rain: metric(value.rain), cached: value.cached === true };
    }
    return { state: 'unavailable', place };
  }
  return { state: 'unavailable', place: '' };
}

export async function readDailyActions(fetcher: JsonFetcher, signal: AbortSignal): Promise<DailyActionSnapshot> {
  const { status, data } = await requestJson('/api/action-center/daily-action?date=today', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '今日事项读取失败',
  });
  const { date, timezone, capturedAt } = data;
  const items = projectItems(data.items, true);
  if (!hasFinalJsonStatus(data, status) || !text(date) || !isValidDateKey(date)
      || !isDisplayTimezone(timezone) || !text(capturedAt) || !hasScheduleOffset(capturedAt)
      || scheduleFields(capturedAt, timezone)?.date !== date || !items
      || items.some(item => scheduleDateInTimezone(item.startTime, timezone, item.allDay) !== date)) {
    throw new JsonRequestError('今日事项不完整，请重新读取。', status);
  }
  return { date, timezone, capturedAt, items };
}
