import type { ConversationSchedule } from '../utils/chat-types';
import { definiteRejection } from '../utils/writeRecovery';
import { hasFinalJsonStatus, isRecord, requestJson, type JsonFetcher } from './json-client';

type Receipt = { reply: string; items: ConversationSchedule[]; created: ConversationSchedule[]; changed: boolean };
export type PlanNotice = 'unknown' | 'uncommitted';
type Confirmation = { state: 'committed'; receipt: Receipt } | { state: PlanNotice };

function text(value: unknown) {
  return typeof value === 'string' && !!value.trim();
}

function cards(value: unknown): value is ConversationSchedule[] {
  return Array.isArray(value) && value.every(row => isRecord(row) && text(row.id) && text(row.title)
    && typeof row.start_time === 'string'
    && (row.type == null || row.type === 'event' || row.type === 'todo')
    && [row.all_day, row.is_unscheduled, row.is_completed].every(field => field == null || typeof field === 'boolean')
    && [row.end_time, row.location, row.notes, row.category].every(field => field == null || typeof field === 'string'));
}

function confirmed(data: unknown): Confirmation {
  if (!isRecord(data) || data.success !== true || data.error || typeof data.changed !== 'boolean'
    || typeof data.reply !== 'string' || !data.reply.trim()
    || !cards(data.scheduleItems) || !isRecord(data.changedDetails)) return { state: 'unknown' };
  const items = data.scheduleItems;
  const { created, updated, deleted, recurring, failures } = data.changedDetails;
  if (!cards(created) || !cards(updated)
    || !Array.isArray(deleted) || !deleted.every(text)
    || !Array.isArray(recurring) || !recurring.every(row => isRecord(row) && text(row.id))
    || !Array.isArray(failures) || !failures.every(row => isRecord(row) && text(row.message))
    || data.partial !== (failures.length > 0)
    || data.changed !== !!(created.length + updated.length + deleted.length + recurring.length)
    || (!data.changed && !data.partial)
    || items.length !== created.length + updated.length
    || ![...created, ...updated].every((row, index) => row.id === items[index].id
      && row.title === items[index].title && row.start_time === items[index].start_time
      && row.end_time === items[index].end_time && row.type === items[index].type
      && row.all_day === items[index].all_day && row.is_unscheduled === items[index].is_unscheduled
      && row.is_completed === items[index].is_completed && row.category === items[index].category
      && row.location === items[index].location && row.notes === items[index].notes)) return { state: 'unknown' };
  return { state: 'committed', receipt: { reply: data.reply, items, created, changed: data.changed } };
}

export async function confirmPlan(request: JsonFetcher, planId: string, expectedRevision: number): Promise<Confirmation> {
  try {
    const { data, status } = await requestJson('/api/ai-chat/confirm', {
      method: 'POST', fetcher: request, body: { planId, expectedRevision },
      signal: AbortSignal.timeout(60_000), fallback: '确认计划失败',
    });
    return hasFinalJsonStatus(data, status) ? confirmed(data) : { state: 'unknown' };
  } catch (cause) {
    if (definiteRejection(cause)) throw cause;
    return { state: 'unknown' };
  }
}

// A missing receipt cannot establish that the original operation was not saved.
export async function readPlanResult(request: JsonFetcher, planId: string): Promise<Confirmation> {
  try {
    const { data, status } = await requestJson('/api/operations/ai-plan/' + encodeURIComponent(planId), {
      fetcher: request, signal: AbortSignal.timeout(15_000), fallback: '暂时无法核对确认结果',
    });
    if (hasFinalJsonStatus(data, status) && data.operationId === planId) {
      if (data.state === 'committed') return confirmed(data.result);
      if (data.state === 'uncommitted' && data.result == null) return { state: 'uncommitted' };
    }
  } catch { /* Only the explicit status above can unlock submission. */ }
  return { state: 'unknown' };
}
