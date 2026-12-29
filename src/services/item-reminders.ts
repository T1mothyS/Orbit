import { sameScheduleEdit } from '../utils/schedule-changes';
import { hasFinalJsonStatus, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { readScheduleForComparison, scheduleRow, type ScheduleSnapshot } from './schedules';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';

export type ScheduleReminder = { enabled: boolean; minutes: number; strong?: boolean };
export type ReminderDetails = ScheduleReminder & { linked: boolean; applicable: boolean };
export type ReminderChange = 'time' | 'strength';

function reminderPath(id: string) {
  if (!id.trim() || id === '.' || id === '..') throw new Error('事项无效。');
  return `/api/orbit/schedules/${encodeURIComponent(id)}/reminder`;
}

function validMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10080;
}

export async function readItemReminder(request: JsonFetcher, id: string, signal: AbortSignal): Promise<ReminderDetails> {
  const { data, status } = await requestJson(reminderPath(id), { fetcher: request,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '无法读取提醒设置。' });
  const { enabled, minutes, strong, linked, applicable } = data;
  if (!hasFinalJsonStatus(data, status)
    || typeof enabled !== 'boolean' || !validMinutes(minutes)
    || (strong !== undefined && typeof strong !== 'boolean')
    || typeof applicable !== 'boolean' || linked !== id.startsWith('reminder-cycle:')) {
    throw new JsonRequestError('提醒设置不完整，请重新读取。', status);
  }
  return { enabled, minutes, strong, linked, applicable };
}

export async function writeItemReminder(request: JsonFetcher, entry: ScheduleSnapshot,
  change: ReminderChange, next: ScheduleReminder,
  compare: () => Promise<ScheduleSnapshot | undefined> = () => readScheduleForComparison(request, entry.schedule.id)) {
  const { schedule } = entry;
  const rule = reminderPath(schedule.id);
  if (schedule.id.startsWith('reminder-cycle:') || schedule.is_unscheduled
    || !validMinutes(next.minutes) || (change === 'strength' && (schedule.all_day || !next.enabled || typeof next.strong !== 'boolean'))) {
    throw new Error('请核对事项和提醒设置。');
  }
  let { expectedState } = entry;
  if (schedule.all_day || !expectedState || entry.remindersOmitted) {
    const current = await compare();
    if (!current || current.remindersOmitted) throw new Error('尚未取得完整的日程，请重新读取。');
    if (!sameScheduleEdit(schedule, current.schedule) || (expectedState && current.expectedState !== expectedState)) {
      throw new JsonRequestError('日程已变化，请核对。', 409);
    }
    expectedState = current.expectedState;
  }
  try {
    const options = { fetcher: request, method: 'PATCH' as const, signal: AbortSignal.timeout(15_000),
      fallback: '提醒未保存，请重试。' };
    // All-day overrides use the dedicated rule. A schedule PATCH ignores
    // strength on an all-day event and can remove its previous settings.
    if (schedule.all_day) {
      const { status, data } = await requestJson(rule, { ...options, body: { enabled: next.enabled,
        minutes: next.minutes } });
      if (!hasFinalJsonStatus(data, status) || data.success !== true) throw unknownWrite();
      return;
    }
    // The single-time rule endpoint would replace an entire series even
    // if the user changed only the Android notification strength.
    const body = change === 'strength' ? { strong: next.strong, expectedState } : {
      reminders: next.enabled ? [String(next.minutes)] : [], reminder_enabled: next.enabled, expectedState,
    };
    const { status, data } = await requestJson(`/api/schedules/${encodeURIComponent(schedule.id)}`, { ...options, body });
    if (!hasFinalJsonStatus(data, status)) throw unknownWrite();
    scheduleRow(data.schedule, schedule.id, { requireReminders: true });
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite();
  }
}

export function matchesItemReminder(change: ReminderChange, next: ScheduleReminder,
  rule: ReminderDetails, current: ScheduleSnapshot, previous: ScheduleSnapshot) {
  if (rule.linked || !rule.applicable || next.enabled !== rule.enabled || current.remindersOmitted) return false;
  if (change === 'strength') {
    const before = previous.schedule.reminders;
    const after = current.schedule.reminders;
    if (next.strong !== rule.strong || next.minutes !== rule.minutes) return false;
    // A legacy implicit default can become one explicit offset on first save.
    if (!before.length && after.length === 1) return after[0] === String(next.minutes);
    return before.length === after.length && before.every((value, index) => value === after[index]);
  }
  if (next.enabled && next.minutes !== rule.minutes) return false;
  const { all_day, reminders } = current.schedule;
  return all_day || (next.enabled ? reminders.length === 1 && reminders[0] === String(next.minutes) : reminders.length === 0);
}
