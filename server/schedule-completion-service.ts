import { withPersistenceTransaction } from './persistence.js';
import * as activityStore from './activity-store.js';
import * as scheduleStore from './schedule-store.js';
import { isReminderLinkedSchedule } from './reminder-calendar-sync.js';

import { validateProof, matches, type CompletionFields } from './completion-fields.js';
import { scheduleDateInTimezone } from './schedule-time.js';
import { isValidDateKey } from './date-key.js';

const missing = { status: 404, error: '日程不存在' } as const;
const conflict = { status: 409, error: '日程或完成记录已变化，请核对最新记录' } as const;
const linked = { status: 400, error: '请在周期提醒中管理该期次的完成记录' } as const;
export class ScheduleCompletionConflict extends Error {
  constructor() { super(conflict.error); }
}

function active(userId: string, sourceId: string) {
  return activityStore.listCompletions(userId, { sourceType: 'schedule', sourceId })
    .filter(item => !item.reopenedAt);
}

function validate(input: CompletionFields, editing = false) {
  validateProof(input);
  if (editing && (input.currency === '' || input.currency === null)) throw new Error('币种代码必须是 3 位字母');
  const at = input.completedAt;
  if (at != null && (typeof at !== 'string' || !isValidDateKey(scheduleDateInTimezone(at, 'UTC')))) {
    throw new Error('完成时间格式不正确');
  }
}

// Called in the writing command's transaction, never on projection sync or restore.
// A pre-receipt schedule can be unchecked without inventing completion history.
export function recordScheduleTransition(schedule: scheduleStore.Schedule, wasCompleted: boolean, input: CompletionFields = {}) {
  if (schedule.is_completed === wasCompleted) return;
  if (isReminderLinkedSchedule(schedule.id)) throw new Error(linked.error);
  const { user_id: userId, id: sourceId } = schedule;
  const live = active(userId, sourceId);
  if (schedule.is_completed) {
    if (live.length) throw new ScheduleCompletionConflict();
    return activityStore.createCompletion({
      userId, sourceType: 'schedule', sourceId,
      completedAt: typeof input.completedAt === 'string' ? input.completedAt : schedule.updated_at,
      note: input.note == null ? null : String(input.note),
      amountCents: input.amountCents == null ? null : Number(input.amountCents),
      currency: input.currency == null ? 'CNY' : String(input.currency),
      billDate: input.billDate == null ? null : String(input.billDate),
    });
  }
  if (live.length > 1 || live[0]?.instanceId != null) throw new ScheduleCompletionConflict();
  if (!live.length) return;
  const reopened = activityStore.reopenCompletion(live[0].id, userId);
  if (!reopened) throw new Error('恢复完成记录失败');
  return reopened;
}

function change(schedule: scheduleStore.Schedule, input?: CompletionFields) {
  const updated = scheduleStore.toggleScheduleComplete(schedule.id);
  if (!updated || updated.is_completed === schedule.is_completed) throw new Error('更新日程状态失败');
  const completion = recordScheduleTransition(updated, schedule.is_completed, input);
  return { updated, completion };
}

export function toggleScheduleCompletion(id: string, userId: string): scheduleStore.Schedule | null {
  if (isReminderLinkedSchedule(id)) return null;
  return withPersistenceTransaction(() => {
    const current = scheduleStore.getSchedule(id);
    if (!current || current.user_id !== userId) return null;
    return change(current).updated;
  });
}

export function registerScheduleCompletion(userId: string, sourceId: string, input: CompletionFields) {
  return withPersistenceTransaction(() => {
    const source = scheduleStore.getSchedule(sourceId);
    if (!source || source.user_id !== userId) return missing;
    if (isReminderLinkedSchedule(sourceId)) return linked;
    validate(input);
    if (source.is_completed) {
      const current = active(userId, sourceId);
      const saved = current[0];
      if (current.length !== 1 || saved.instanceId !== null || !matches(input, saved) ||
          (input.completedAt != null && input.completedAt !== saved.completedAt)) return conflict;
      return { status: 200 as const, completion: saved };
    }
    const { completion } = change(source, input);
    if (!completion) throw new Error('保存完成记录失败');
    return { status: 200 as const, completion };
  });
}

// Reopen and edit are called inside the route's transaction after the owner lookup.
export function reopenScheduleCompletion(current: activityStore.CompletionRecord) {
  const { userId, sourceId } = current;
  const source = scheduleStore.getSchedule(sourceId);
  if (!source || source.user_id !== userId) return missing;
  if (isReminderLinkedSchedule(sourceId)) return linked;
  const live = active(userId, sourceId);
  if (current.reopenedAt) {
    if (source.is_completed || live.length) return conflict;
    return { status: 200 as const, completion: current };
  }
  if (!source.is_completed || current.instanceId !== null || live.length !== 1 || live[0].id !== current.id) return conflict;
  const { completion } = change(source);
  if (!completion) throw new Error('恢复完成记录失败');
  return { status: 200 as const, completion };
}

export function scheduleEditConflict(current: activityStore.CompletionRecord, input: CompletionFields) {
  const { userId, sourceId } = current;
  if (isReminderLinkedSchedule(sourceId)) return linked;
  const source = scheduleStore.getSchedule(sourceId);
  if (source && source.user_id !== userId) return missing;
  // A historical receipt can outlive its deleted schedule. It must still be unique and owned.
  if (source?.is_completed === false || current.reopenedAt || current.instanceId !== null) return conflict;
  const live = active(userId, sourceId);
  if (live.length !== 1 || live[0].id !== current.id) return conflict;
  validate(input, true);
  return null;
}
