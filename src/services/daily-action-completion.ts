import type { DailyActionItem } from '../utils/daily-action';
import { scheduleFields } from '../utils/schedule-time';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { matchesProofSource } from './completion-proof';
import { cycleReminders } from './cycle-reminders';
import { hasFinalJsonStatus, isRecord, requestJson, type JsonFetcher } from './json-client';
import { readSchedule, setScheduleCompleted } from './schedules';

export type DailyChange = Pick<DailyActionItem, 'sourceType' | 'sourceId' | 'instanceId'> & { completed: boolean };

// The server writes a timestamp. Date.parse would normalize an impossible day.
function hasCompletionTime(value: unknown) {
  return typeof value === 'string' && !!scheduleFields(value, 'UTC')?.time;
}

export async function changeDailyCompletion(owner: string, fetcher: JsonFetcher, target: DailyChange) {
  const { sourceType, sourceId, instanceId, completed } = target;
  if (sourceType === 'schedule') {
    await setScheduleCompleted(fetcher, sourceId, completed);
    return;
  }
  if (!instanceId || !completed) throw new Error('无法确认本期事务，请先刷新。');
  try {
    const { data, status } = await requestJson('/api/cycle-reminders/' + encodeURIComponent(sourceId) + '/complete', {
      method: 'POST', body: { cycleId: instanceId }, fetcher, signal: AbortSignal.timeout(15_000), fallback: '事项更新失败',
    });
    const receipt = data.completion;
    // Completing the selected cycle may already have advanced task.currentCycle.
    if (!hasFinalJsonStatus(data, status) || !isRecord(data.task) || data.task.id !== sourceId
        || !isRecord(receipt) || !matchesProofSource(receipt, { owner, sourceType, sourceId, instanceId })
        || receipt.reopenedAt !== null || !hasCompletionTime(receipt.completedAt)) throw unknownWrite();
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite(error);
  }
}

// A completed item drops out of the daily list. Absence cannot confirm a
// write. Read the original object, including the selected period if advanced.
export async function readDailyCompletion(owner: string, fetcher: JsonFetcher, target: DailyChange) {
  if (target.sourceType === 'schedule') return (await readSchedule(fetcher, target.sourceId)).schedule.is_completed;
  if (target.instanceId) {
    const cycle = await cycleReminders(owner, fetcher).period(target.sourceId, target.instanceId, AbortSignal.timeout(15_000));
    if (cycle.status === 'completed' && hasCompletionTime(cycle.completedAt)) return true;
    if (!cycle.completedAt && (cycle.status === 'pending' || cycle.status === 'expired')) return false;
  }
  throw new Error('暂时无法核对本期事务的完成状态。');
}
