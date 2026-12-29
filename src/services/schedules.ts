import { isValidDateKey } from '../utils/date-key';
import { sameScheduleEdit } from '../utils/schedule-changes';
import { scheduleDisplayDate } from '../utils/schedule-time';
import type { Schedule } from '../components/calendar/schedule-types';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';

export interface ScheduleSnapshot {
  schedule: Schedule;
  expectedState?: string;
  remindersOmitted?: boolean;
}

const invalid = (status = 200) => new JsonRequestError('日程内容不完整或与所选事项不符，请重新读取。', status);
const text = (raw: unknown): raw is string => typeof raw === 'string' && !!raw.trim();
const validId = (id: unknown): id is string => text(id) && id !== '.' && id !== '..';
const optional = (raw: unknown) => raw == null || typeof raw === 'string';

// Orbit's synchronous schedule routes return a complete 200 response.
// A 202 acknowledgement or partial object is not a final receipt.
async function requestSchedule(url: string, options: Parameters<typeof requestJson>[1]) {
  const { data, status } = await requestJson(url, options);
  if (!hasFinalJsonStatus(data, status)) throw invalid(status);
  return data;
}

function path(id: string) {
  if (!validId(id)) throw invalid();
  return '/api/schedules/' + encodeURIComponent(id);
}

// Older responses can omit optional flags and bookkeeping timestamps. Only
// expose a complete, renderable schedule to the editor and the task list.
export function scheduleRow(row: unknown, selected?: string, { requireReminders = false } = {}): Schedule {
  if (!isRecord(row) || !validId(row.id)
    || (selected !== undefined && row.id !== selected)
    || !text(row.title) || !text(row.start_time) || !text(row.calendar_id) || !text(row.category)
    || (row.type !== 'todo' && row.type !== 'event')
    || (row.priority !== 'high' && row.priority !== 'medium' && row.priority !== 'low')
    || typeof row.is_completed !== 'boolean' || typeof row.all_day !== 'boolean'
    || ('is_unscheduled' in row && typeof row.is_unscheduled !== 'boolean')
    || (row.is_unscheduled && row.type !== 'todo')
    || ('is_repeated' in row && typeof row.is_repeated !== 'boolean')
    || ![row.description, row.notes, row.location, row.end_time, row.repeat_rule,
      row.created_at, row.updated_at].every(optional)
    // Missing offsets cannot confirm that reminders were cleared.
    || ((requireReminders || 'reminders' in row) && (!Array.isArray(row.reminders) || row.reminders.some(r => typeof r !== 'string')))) {
    throw invalid();
  }
  return {
    ...row, is_repeated: row.is_repeated === true, reminders: row.reminders ?? [],
    updated_at: row.updated_at ?? '', created_at: row.created_at ?? '',
  } as Schedule;
}

export function readSchedule(fetcher: JsonFetcher, id: string, signal?: AbortSignal) {
  return loadSchedule(fetcher, id, { signal });
}

export function readScheduleForComparison(fetcher: JsonFetcher, id: string, signal?: AbortSignal) {
  return loadSchedule(fetcher, id, { signal, requireReminders: true });
}

async function loadSchedule(fetcher: JsonFetcher, id: string,
  { signal, requireReminders }: { signal?: AbortSignal; requireReminders?: boolean }): Promise<ScheduleSnapshot> {
  const timeout = AbortSignal.timeout(15_000);
  const data = await requestSchedule(path(id), {
    fetcher, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, fallback: '读取日程失败',
  });
  const { expectedState } = data;
  if (expectedState !== undefined && !text(expectedState)) {
    throw invalid();
  }
  const schedule = scheduleRow(data.schedule, id, { requireReminders });
  // A display default is not an instruction to clear a reminder on edit.
  const remindersOmitted = isRecord(data.schedule) && !('reminders' in data.schedule);
  return { schedule, expectedState, ...(remindersOmitted && { remindersOmitted }) };
}

// Preserve a reported operation error for display after the caller checks
// the current item. A server error by itself cannot prove a write failed.
function scheduleFailure(error: unknown): never {
  if (definiteRejection(error)) throw error;
  throw unknownWrite(error);
}

export async function setScheduleCompleted(fetcher: JsonFetcher, id: string, completed: boolean) {
  try {
    const data = await requestSchedule(path(id) + '/toggle', {
      method: 'POST', fetcher, signal: AbortSignal.timeout(30_000), body: { completed }, fallback: '更新完成状态失败',
    });
    const schedule = scheduleRow(data.schedule, id);
    if (schedule.is_completed !== completed) throw invalid();
    return schedule;
  } catch (error) {
    scheduleFailure(error);
  }
}

export async function deleteSchedule(fetcher: JsonFetcher, id: string) {
  try {
    const data = await requestSchedule(path(id), {
      method: 'DELETE', fetcher, signal: AbortSignal.timeout(30_000), fallback: '删除日程失败',
    });
    if (data.success !== true) throw invalid();
  } catch (error) {
    scheduleFailure(error);
  }
}

export async function saveSchedule(fetcher: JsonFetcher, entry: ScheduleSnapshot,
  fields: Partial<Schedule> & { reminder_enabled?: boolean }, method: 'PUT' | 'PATCH' = 'PUT') {
  if (entry.remindersOmitted) throw invalid();
  try {
    const data = await requestSchedule(path(entry.schedule.id), {
      method, fetcher, signal: AbortSignal.timeout(30_000), fallback: '保存日程失败',
      body: { ...fields, expectedState: entry.expectedState },
    });
    return scheduleRow(data.schedule, entry.schedule.id, { requireReminders: fields.reminders !== undefined });
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite();
  }
}

async function readScheduleList(fetcher: JsonFetcher, fallback: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(15_000);
  const data = await requestSchedule('/api/schedules', {
    fetcher, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, fallback,
  });
  const { schedules, timezone } = data;
  // A partial response cannot establish that an item is absent.
  if (!Array.isArray(schedules)) throw invalid();
  if (timezone !== undefined) {
    if (typeof timezone !== 'string') throw invalid();
    try { new Intl.DateTimeFormat('zh-CN', { timeZone: timezone }); }
    catch { throw invalid(); }
  }
  return { schedules, timezone };
}

export async function readCalendar(fetcher: JsonFetcher, signal: AbortSignal) {
  const { schedules, timezone } = await readScheduleList(fetcher, '日程加载失败', signal);
  const ids = new Set<string>();
  const rows = schedules.map(item => {
    if (!isRecord(item)) throw invalid();
    // Only an old list may omit the flags. Detail and write receipts
    // must still prove which state the user will be editing.
    const row = scheduleRow({ all_day: false, is_completed: false, ...item });
    if (ids.has(row.id) || (!row.is_unscheduled && !Number.isFinite(scheduleDisplayDate(row).getTime()))) {
      throw invalid();
    }
    ids.add(row.id);
    return row;
  });
  return { schedules: rows, timezone };
}

export type ScheduleDraft = Pick<Schedule, 'title' | 'type' | 'start_time' | 'all_day' | 'reminders'>
  & Partial<Pick<Schedule, 'calendar_id' | 'end_time' | 'location' | 'notes' | 'category' | 'priority' | 'is_unscheduled'>>
  & { reminder_enabled?: boolean; strong?: boolean };

// The compact home command intentionally leaves the reminder at the service
// default. The full form can explicitly send an empty array to opt out.
type Creation = Omit<ScheduleDraft, 'reminders'> & { reminders?: string[] };

export async function createCalendarSchedule(fetcher: JsonFetcher, form: Creation) {
  const body = { ...form, title: form.title.trim(), calendar_id: 'personal', category: form.category || 'other',
    priority: form.priority || 'medium', is_completed: false, is_repeated: false };
  try {
    const data = await requestSchedule('/api/schedules', {
      method: 'POST', fetcher, body, signal: AbortSignal.timeout(30_000), fallback: '添加日程失败',
    });
    const row = scheduleRow(data.schedule, undefined, { requireReminders: body.reminders !== undefined });
    // The service resolves the personal calendar shortcut to a scoped ID.
    // Compare the same editable fields as a PUT, including reminder offsets.
    const calendar = row.calendar_id.endsWith(':' + body.calendar_id) ? row.calendar_id : body.calendar_id;
    const expected = { ...body, id: row.id, calendar_id: calendar, reminders: body.reminders ?? row.reminders };
    if (!sameScheduleEdit(row, expected)) throw invalid();
    return row;
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite();
  }
}

// A legacy result used for manual comparison only needs these columns.
// A broken row cannot prove absence and must never unlock another POST.
export type ScheduleCandidate = Pick<Schedule, 'id' | 'title' | 'start_time' | 'is_unscheduled' | 'location' | 'notes'>;

export async function readScheduleCandidates(fetcher: JsonFetcher) {
  const { schedules } = await readScheduleList(fetcher, '核对日程失败');
  const ids = new Set<string>();
  return schedules.map((item): ScheduleCandidate => {
    if (!isRecord(item) || !validId(item.id) || ids.has(item.id)
      || !text(item.title) || !text(item.start_time) || !optional(item.location) || !optional(item.notes)
      || ('is_unscheduled' in item && typeof item.is_unscheduled !== 'boolean')
      || ('all_day' in item && typeof item.all_day !== 'boolean')
      || (!item.is_unscheduled && !Number.isFinite(scheduleDisplayDate({
        start_time: item.start_time, all_day: item.all_day === true,
      }).getTime()))) throw invalid();
    ids.add(item.id);
    return item as ScheduleCandidate;
  });
}

function cycleDate(schedule: Schedule) {
  const day = schedule.start_time.slice(0, 10);
  // Match the calendar projection and the supported all-day forms in server/schedule-time.ts.
  if (!schedule.id.startsWith('reminder-cycle:') || schedule.type !== 'todo' || !schedule.all_day
    || schedule.is_unscheduled || schedule.end_time || !schedule.is_repeated || schedule.repeat_rule !== 'reminder-linked'
    || !isValidDateKey(day) || !/^(?:T00:00(?::00(?:\.000)?)?)?$/.test(schedule.start_time.slice(10))) throw invalid();
  return day;
}

export async function readCycleDate(fetcher: JsonFetcher, id: string, signal: AbortSignal) {
  const entry = await readSchedule(fetcher, id, signal);
  cycleDate(entry.schedule);
  if (!entry.expectedState) throw new JsonRequestError('缺少本周期安排日期的版本，请重新读取。', 200);
  return entry;
}

export async function saveCycleDate(fetcher: JsonFetcher, entry: ScheduleSnapshot, date: string | null) {
  const { schedule, expectedState } = entry;
  cycleDate(schedule);
  if (schedule.is_completed) throw new JsonRequestError('本期已完成，不能调整安排日期。', 409);
  if (!text(expectedState) || (date !== null && !isValidDateKey(date))) throw invalid();
  try {
    const data = await requestSchedule(path(schedule.id) + '/planned-date', {
      method: 'PATCH', fetcher, body: { date, expectedState },
      signal: AbortSignal.timeout(30_000), fallback: '安排日期未保存',
    });
    const updated = scheduleRow(data.schedule, schedule.id);
    if (updated.is_completed) throw invalid();
    const actual = cycleDate(updated);
    // The service resolves null to this cycle's due date.
    if (date !== null && actual !== date) throw invalid();
  } catch (error) {
    scheduleFailure(error);
  }
}
