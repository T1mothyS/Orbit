import { parseScheduleDate, parseScheduleStart } from './schedule-time';

export interface ConflictSchedule {
  id: string;
  type: 'event' | 'todo';
  title: string;
  start_time: string;
  end_time?: string | null;
  all_day: boolean;
  is_unscheduled?: boolean;
  updated_at?: string | null;
}

export interface ConflictPair<T extends ConflictSchedule = ConflictSchedule> {
  a: T;
  b: T;
}

export interface ConflictDismissal {
  key: string;
  dismissedAt: number;
}

export const CONFLICT_DISMISS_TTL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_EVENT_DURATION_MS = 60 * 60 * 1000;
const DEFAULT_TODO_POINT_DURATION_MS = 60 * 1000;

export { parseScheduleDate };

type Range = { start: number; end: number };
function startMs(value: string, zone?: string): number {
  return zone ? parseScheduleStart(value, zone)?.getTime() ?? NaN : parseScheduleDate(value).getTime();
}

function getScheduleRange(schedule: ConflictSchedule, zone?: string): Range | null {
  const start = startMs(schedule.start_time, zone);
  if (!Number.isFinite(start)) return null;
  // 待办没有持续时长；这里仅用一分钟的内存时间窗判断同一时间点的冲突，绝不回写 end_time。
  const fallbackDuration = schedule.type === 'todo'
    ? DEFAULT_TODO_POINT_DURATION_MS
    : DEFAULT_EVENT_DURATION_MS;
  const end = schedule.end_time
    ? startMs(schedule.end_time, zone)
    : start + fallbackDuration;
  if (!Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

export function isTimedConflictSchedule(schedule: ConflictSchedule): boolean {
  return !schedule.is_unscheduled && !schedule.all_day && (schedule.type === 'event' || schedule.type === 'todo');
}

function overlapping(a: Range | null, b: Range | null, nowMs: number): boolean {
  return !!a && !!b && a.start < b.end && a.end > b.start && Math.min(a.end, b.end) > nowMs;
}

export function checkScheduleConflict(a: ConflictSchedule, b: ConflictSchedule, zone?: string): boolean {
  return isVisibleScheduleConflict(a, b, -Infinity, zone);
}

export function isVisibleScheduleConflict(a: ConflictSchedule, b: ConflictSchedule, nowMs = Date.now(), zone?: string): boolean {
  return isTimedConflictSchedule(a) && isTimedConflictSchedule(b)
    && overlapping(getScheduleRange(a, zone), getScheduleRange(b, zone), nowMs);
}

export function getConflictPairs<T extends ConflictSchedule>(schedules: T[], nowMs = Date.now(), zone?: string): ConflictPair<T>[] {
  const active = schedules.filter(isTimedConflictSchedule);
  // Resolve each wall time once, outside the pairwise comparison.
  const ranges = active.map(item => getScheduleRange(item, zone));
  const pairs: ConflictPair<T>[] = [];
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      if (overlapping(ranges[i], ranges[j], nowMs)) pairs.push({ a: active[i], b: active[j] });
    }
  }
  return pairs;
}

export function getConflictingScheduleIds<T extends ConflictSchedule>(schedules: T[], nowMs = Date.now(), zone?: string): Set<string> {
  const ids = new Set<string>();
  for (const { a, b } of getConflictPairs(schedules, nowMs, zone)) {
    ids.add(a.id);
    ids.add(b.id);
  }
  return ids;
}

export function groupConflictingSchedulesByTimeSlot<T extends ConflictSchedule>(
  schedules: T[],
  nowMs = Date.now(),
  zone?: string,
): Map<string, T[]> {
  const conflictMap = new Map<string, T[]>();
  const starts = new Map(schedules.map(item => [item, startMs(item.start_time, zone)]));
  const conflictPairs = getConflictPairs(schedules, nowMs, zone).sort((a, b) => starts.get(a.a)! - starts.get(b.a)!);

  const processedIds = new Set<string>();
  for (const { a, b } of conflictPairs) {
    const key = `${Math.floor(starts.get(a)! / 60000)}_${Math.floor(starts.get(b)! / 60000)}`;
    if (!conflictMap.has(key)) conflictMap.set(key, []);
    const group = conflictMap.get(key)!;
    if (!processedIds.has(a.id)) {
      group.push(a);
      processedIds.add(a.id);
    }
    if (!processedIds.has(b.id)) {
      group.push(b);
      processedIds.add(b.id);
    }
  }
  return conflictMap;
}

export function getConflictExpiryAt<T extends ConflictSchedule>(pairs: ConflictPair<T>[], zone?: string): number | null {
  const ranges = new Map<T, Range | null>();
  const range = (item: T) => {
    if (!ranges.has(item)) ranges.set(item, getScheduleRange(item, zone));
    return ranges.get(item);
  };
  let expiry = Infinity;
  for (const { a, b } of pairs) {
    const left = range(a), right = range(b);
    if (left && right) expiry = Math.min(expiry, left.end, right.end);
  }
  return Number.isFinite(expiry) ? expiry : null;
}

export function buildConflictKey<T extends ConflictSchedule>(schedules: T[], conflictingIds: Set<string>): string | null {
  const items = schedules
    .filter(schedule => conflictingIds.has(schedule.id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(schedule => `${schedule.id}:${schedule.start_time}:${schedule.end_time || ''}`);
  return items.length ? items.join('|') : null;
}

export function isConflictDismissed(
  dismissal: ConflictDismissal | null,
  conflictKey: string | null,
  nowMs = Date.now(),
): boolean {
  return Boolean(
    dismissal &&
    conflictKey &&
    dismissal.key === conflictKey &&
    nowMs - dismissal.dismissedAt < CONFLICT_DISMISS_TTL_MS,
  );
}
