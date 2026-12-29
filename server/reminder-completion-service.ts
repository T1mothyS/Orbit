import * as activity from './activity-store.js';
import { withPersistenceTransaction } from './persistence.js';
import { getSchedule } from './schedule-store.js';
import * as calendar from './reminder-calendar-sync.js';
import * as reminders from './reminder-store.js';
import { isValidDateKey } from './date-key.js';
import { scheduleDateInTimezone } from './schedule-time.js';
import { validateProof, matches, type CompletionFields } from './completion-fields.js';

type Receipt = { status: 200; task: reminders.ReminderTaskSummary; completion: activity.CompletionRecord; replay: boolean };
type Failure = { status: 404 | 409; error: string };
const missing: Failure = { status: 404, error: '任务或周期不存在' };
const conflict: Failure = { status: 409, error: '周期或完成记录已变化，请先核对最新记录' };

function activeReceipts(userId: string, sourceId: string, instanceId: string) {
  return activity.listCompletions(userId, { sourceType: 'reminder', sourceId })
    .filter(item => item.instanceId === instanceId && !item.reopenedAt);
}

export function reminderEditConflict(current: activity.CompletionRecord, input: CompletionFields): Failure | null {
  if (current.reopenedAt) return conflict;
  validateProof(input);
  if (input.currency === '' || input.currency === null) throw new Error('币种代码必须是 3 位字母');
  const { userId, sourceId, instanceId } = current;
  if (!instanceId) return conflict;
  const active = activeReceipts(userId, sourceId, instanceId);
  if (active.length !== 1 || active[0].id !== current.id) return conflict;
  const source = reminders.readCurrentReminderSource(userId, sourceId);
  const cycle = reminders.getReminderHistory(sourceId, userId).find(row => row.id === instanceId);
  if (!source || !cycle || cycle.status !== 'completed') return conflict;
  if (input.completedAt == null || input.completedAt === current.completedAt) return null;
  const day = typeof input.completedAt === 'string' && scheduleDateInTimezone(input.completedAt, source.task.timezone);
  if (!day || !isValidDateKey(day)) throw new Error('完成日期格式不正确');
  // Proof edits cannot move the day that determined the successor.
  return day === cycle.completedAt?.slice(0, 10) ? null : conflict;
}

export function registerReminderCompletion(
  userId: string, taskId: string, instanceId: string, kind: 'day' | 'time', input: CompletionFields,
  cycleNote?: string,
): Receipt | Failure {
  return withPersistenceTransaction(() => {
    const source = reminders.readCurrentReminderSource(userId, taskId);
    if (!source) return missing;
    const cycle = source.cycle.id === instanceId ? source.cycle
      : reminders.getReminderHistory(taskId, userId).find(row => row.id === instanceId);
    if (!cycle) return missing;

    validateProof(input);
    const zone = source.task.timezone;
    const value = kind === 'day' ? input.completedDate : input.completedAt;
    const at = value ?? new Date().toISOString();
    const prior = activeReceipts(userId, taskId, instanceId);
    const exactRetry = cycle.status === 'completed' && kind === 'time' && value != null && value === prior[0]?.completedAt;
    const day = exactRetry ? cycle.completedAt?.slice(0, 10)
      : kind === 'day' && value != null ? value
      : typeof at === 'string' && scheduleDateInTimezone(at, zone);
    if (typeof day !== 'string' || !isValidDateKey(day)) throw new Error('完成日期格式不正确');


    if (cycle.status === 'completed') {
      const saved = prior[0];
      if (prior.length !== 1 || !matches(input, saved)) return conflict;
      // The saved instant may project to a different date after a time zone change.
      if (value != null && (kind === 'time' ? !exactRetry : cycle.completedAt?.slice(0, 10) !== day)) return conflict;
      const task = reminders.listReminderTasks(userId, 'read').find(item => item.id === taskId);
      return task ? { status: 200, task, completion: saved, replay: true } : missing;
    }
    if (prior.length || !source.task.enabled || source.cycle.id !== instanceId
      || (cycle.status !== 'pending' && cycle.status !== 'expired')) return conflict;

    const note = input.note == null ? undefined : String(input.note);
    const task = reminders.completeReminderCycle(taskId, userId, instanceId, day, cycleNote ?? note);
    if (!task) throw new Error('周期不可用');
    const completed = reminders.getReminderHistory(taskId, userId).find(row => row.id === instanceId);
    if (!completed?.completedAt || completed.status !== 'completed') throw new Error('周期完成状态保存失败');
    if (!calendar.syncReminderCycleToCalendar(task, completed) ||
        (task.currentCycle && task.currentCycle.id !== instanceId && !calendar.syncReminderTaskToCalendar(task))) {
      throw new Error('周期所属日历不一致');
    }
    // Day-only receipts retain the historical Shanghai noon representation.
    const completion = activity.createCompletion({
      userId, sourceType: 'reminder', sourceId: taskId, instanceId, note,
      completedAt: kind === 'day' ? completed.completedAt : String(at),
      amountCents: input.amountCents == null ? null : Number(input.amountCents),
      currency: input.currency == null ? 'CNY' : String(input.currency),
      billDate: input.billDate == null ? null : String(input.billDate),
    });
    return { status: 200, task, completion, replay: false };
  });
}

function calendarHasConflictingOwner(userId: string, instanceId: string) {
  const schedule = getSchedule(calendar.reminderScheduleId(instanceId));
  return schedule && schedule.user_id !== userId;
}

// Keep the cycle, its projection, the receipt and its audit atomic for every caller.
export function reopenReminderCompletion(current: activity.CompletionRecord) {
  return withPersistenceTransaction(() => reopenCurrentCycle(current));
}

function reopenCurrentCycle(current: activity.CompletionRecord) {
  const { userId, sourceId, instanceId } = current;
  if (!instanceId) return missing;
  const cycle = reminders.getReminderHistory(sourceId, userId).find(row => row.id === instanceId);
  if (!cycle) return missing;
  const active = activeReceipts(userId, sourceId, instanceId);
  if (current.reopenedAt) {
    if (active.length || cycle.status === 'completed') return conflict;
    return { status: 200 as const, completion: current };
  }
  if (active.length !== 1 || active[0].id !== current.id || cycle.status !== 'completed') return conflict;
  if (reminders.readCurrentReminderSource(userId, sourceId)?.cycle.id !== instanceId) {
    return { status: 409 as const, error: '已生成后续周期，无法直接撤销本期完成。可在完成记录中更正凭证。' };
  }
  const task = reminders.reopenReminderCycle(sourceId, userId, instanceId);
  const reopened = reminders.getReminderHistory(sourceId, userId).find(row => row.id === instanceId);
  if (!task || !reopened) throw new Error('恢复周期失败');
  const projection = calendar.syncReminderCycleToCalendar(task, reopened);
  if (!projection && (task.enabled || calendarHasConflictingOwner(userId, instanceId))) throw new Error('周期所属日历不一致');
  const completion = activity.reopenCompletion(current.id, userId);
  if (!completion) throw new Error('恢复完成记录失败');
  return { status: 200 as const, completion };
}
