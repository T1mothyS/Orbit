import { ownedScheduleItems } from './schedule-snapshot.js';
import type { DbAiScheduleMessage } from './database/types.js';
import {messageAttachments} from './orbit-attachments.js';
import {scheduleItemsForPlan} from '../src/utils/plan-schedule-items.js';
import { aiErrorInfo } from './ai-execution.js';
import type { buildAiPlanSnapshot } from './ai-plan.js';

export const AI_SCHEDULE_HISTORY_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export function cleanupAiScheduleHistory(userId?: string): number {
  // Orbit retains conversation history until the user deletes the conversation.
  return 0;
}

export function parseHistoryJson(value: string | null): any {
  if (!value) return undefined;
  try { return JSON.parse(value); } catch { return undefined; }
}

export function toAiScheduleHistoryMessage(message: DbAiScheduleMessage, plan?: ReturnType<typeof buildAiPlanSnapshot>) {
  const items = parseHistoryJson(ownedScheduleItems(message.user_id, message.schedule_items));
  const orbitMeta = parseHistoryJson(message.orbit_meta || null);
  // optimistic concurrency and action checks use the server copy only
  if (orbitMeta && typeof orbitMeta === 'object') delete orbitMeta.expectedState;
  return {
    id: message.id,
    conversationId: message.conversation_id,
    role: message.role,
    type: message.type,
    text: message.type==='error'?aiErrorInfo(new Error(message.content)).message:message.content,
    intent: message.intent || undefined,
    scheduleItems: message.type === 'plan' ? scheduleItemsForPlan(Array.isArray(items) ? items : [], plan?.operations) : items,
    plan,
    knowledgeSources: parseHistoryJson(message.knowledge_sources || null),
    timestamp: message.created_at,
    orbitMeta,
    attachments:messageAttachments(message.user_id,message.id),
  };
}
