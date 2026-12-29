import type { Schedule } from '../components/calendar/schedule-types';
import { shiftedDateKey } from '../utils/date-key';
import type { ActionItem } from '../types/action-center';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { matchesProofSource } from './completion-proof';
import { cycleReminders } from './cycle-reminders';
import { hasFinalJsonStatus, isRecord, requestJson, type JsonFetcher } from './json-client';
import { deleteSchedule, scheduleRow, setScheduleCompleted } from './schedules';

export type ActionChange = 'complete' | 'reopen' | 'delete' | 'defer-one-day' | 'convert-to-unscheduled';

// The API advances the stored civil date, preserving the entire raw clock,
// offset and fractional seconds. The device may display a different date.
function deferred(previous: string, current: string | undefined) {
  const next = shiftedDateKey(previous.slice(0, 10), 1);
  return !!next && current === next + previous.slice(10);
}

function matchesMove(item: ActionItem, action: 'defer-one-day' | 'convert-to-unscheduled', row: Schedule) {
  if (row.is_completed) return false;
  if (action === 'convert-to-unscheduled') {
    return row.type === 'todo' && row.is_unscheduled && !row.all_day && !row.end_time
      && !row.reminders.length && !row.is_repeated && !row.repeat_rule;
  }
  if (row.is_unscheduled || row.type !== item.itemType || row.all_day !== item.allDay
      || !deferred(item.dueAt, row.start_time)) return false;
  if (item.itemType === 'todo' || item.endAt === null) return !row.end_time;
  return item.endAt === undefined || deferred(item.endAt, row.end_time);
}

async function writeCompletion(fetcher: JsonFetcher, owner: string, item: ActionItem, reopen: boolean) {
  const id = reopen ? item.completionId : undefined;
  const source = { sourceId: item.sourceId, sourceType: item.sourceType, instanceId: item.instanceId };
  const path = id ? '/api/completions/' + encodeURIComponent(id) + '/reopen' : '/api/completions';
  const { data, status } = await requestJson(path, {
    method: 'POST', fetcher, signal: AbortSignal.timeout(30_000),
    body: id ? undefined : { ...source, note: null, amountCents: null, currency: 'CNY', billDate: null },
    fallback: id ? '设为未完成失败' : '登记完成失败',
  });
  const receipt = data.completion;
  if (!hasFinalJsonStatus(data, status) || !isRecord(receipt)
      || !matchesProofSource(receipt, { owner, ...source, completionId: id ?? undefined })
      || typeof receipt.completedAt !== 'string' || !Number.isFinite(Date.parse(receipt.completedAt))
      || (id ? typeof receipt.reopenedAt !== 'string' || !Number.isFinite(Date.parse(receipt.reopenedAt))
        : receipt.reopenedAt !== null)) throw unknownWrite();
}

export async function changeAction(fetcher: JsonFetcher, owner: string, item: ActionItem, action: ActionChange) {
  if (action === 'delete' && item.sourceType === 'reminder') {
    // The summary has no revision. Fetch the exact cycle that was confirmed,
    // then use the same conditional delete as the reminder editor.
    const client = cycleReminders(owner, fetcher);
    const tasks = await client.list(new AbortController().signal).catch(() => {
      throw new Error('无法核对当前周期，未提交删除。请稍后重试。');
    });
    const task = tasks.find(candidate => candidate.id === item.sourceId);
    const cycle = task?.currentCycle;
    if (!task?.enabled || task.name !== item.title || !cycle || cycle.id !== item.instanceId
      || cycle.dueDate !== item.dueAt.slice(0, 10) || !['pending', 'expired'].includes(cycle.status)) {
      throw new Error('周期事务已变化，请重新读取后确认。');
    }
    try { return await client.remove(task); }
    catch (error) {
      if (definiteRejection(error)) throw error;
      throw unknownWrite();
    }
  }
  if (action === 'reopen' && !item.completionId) {
    if (item.sourceType !== 'schedule') throw new Error('当前完成记录无法恢复为未完成');
    await setScheduleCompleted(fetcher, item.sourceId, false);
    return;
  }
  if (action === 'delete') return deleteSchedule(fetcher, item.sourceId);
  try {
    if (action === 'complete' || action === 'reopen') {
      return await writeCompletion(fetcher, owner, item, action === 'reopen');
    }
    const { data, status } = await requestJson('/api/schedules/' + encodeURIComponent(item.sourceId) + '/actions', {
      method: 'POST', fetcher, body: { action }, signal: AbortSignal.timeout(30_000), fallback: '操作失败',
    });
    const updated = scheduleRow(data.schedule, item.sourceId);
    if (!hasFinalJsonStatus(data, status) || data.action !== action
      || !matchesMove(item, action, updated)) throw unknownWrite();
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite();
  }
}
