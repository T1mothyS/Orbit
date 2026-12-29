import type { AiPlanOperation, AiSchedulePlan } from '../utils/chat-types';
import { isCycleMove } from '../utils/schedule-label';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { hasFinalJsonStatus, requestJson, type JsonFetcher } from './json-client';
import { validPlan } from './chat-timeline';

export const revisionOf = (plan: AiSchedulePlan) => plan.revision ?? 1;

export function samePlanRows(base: AiSchedulePlan, current: AiSchedulePlan) {
  // Removing one item renumbers all subsequent keys. A key by itself cannot
  // establish that we are still editing the same item.
  return base.id === current.id && (!current.state || current.state === 'pending')
    && current.operations.length === base.operations.length && current.operations.every((next, index) => {
      const row = base.operations[index];
      return row.key === next.key && row.type === next.type && row.scheduleId === next.scheduleId;
    });
}

export function includesDraft(item: AiPlanOperation, patch: Record<string, unknown>) {
  // An omitted update endpoint is null in the raw preview. Compare the time
  // the editor shows, including any value inherited from the original event.
  const time = isCycleMove(item) ? item : item.effectiveTime ?? item;
  const view: Record<string, unknown> = {
    ...item, type: time.scheduleType, startTime: time.startTime, endTime: time.endTime,
    allDay: time.allDay, isUnscheduled: time.isUnscheduled, actionGuide: item.notes,
    anchorDate: item.recurrence?.anchorDate, reminderTime: item.recurrence?.reminderTime,
  };
  return Object.entries(patch).every(([key, value]) => {
    if (['location', 'notes', 'actionGuide'].includes(key)) return (view[key] || '') === String(value ?? '').trim();
    return view[key] === value;
  });
}

export async function savePlanDraft(request: JsonFetcher, base: AiSchedulePlan, key: string, patch: Record<string, unknown>) {
  const expectedRevision = revisionOf(base);
  try {
    const { status, data } = await requestJson('/api/ai-chat/plans/' + encodeURIComponent(base.id)
      + '/operations/' + encodeURIComponent(key), {
      fetcher: request, method: 'PATCH', body: { ...patch, expectedRevision },
      signal: AbortSignal.timeout(20_000), fallback: '保存计划项失败',
    });
    const plan = data.plan;
    if (hasFinalJsonStatus(data, status) && data.success === true && validPlan(plan)
        && (data.planId == null || data.planId === base.id)
        && samePlanRows(base, plan) && plan.revision === expectedRevision + 1
        && plan.operations.some(row => row.key === key && includesDraft(row, patch))) return plan;
  } catch (cause) {
    if (definiteRejection(cause)) throw cause;
    throw unknownWrite(cause);
  }
  throw unknownWrite();
}

/** Keep a successful edit if an older poll or a paged response arrives late. */
export function mergeDraftReceipt<T extends { type?: string; plan?: AiSchedulePlan }>(message: T, saved: AiSchedulePlan) {
  return message.type === 'plan' && message.plan?.id === saved.id
    && (!message.plan.state || message.plan.state === 'pending')
    && revisionOf(message.plan) < revisionOf(saved) ? { ...message, plan: saved } : message;
}
