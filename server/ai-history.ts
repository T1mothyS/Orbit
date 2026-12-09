import * as dbModule from './db.js';
import * as db from './db.js';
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

export function toAiScheduleHistoryMessage(message: dbModule.DbAiScheduleMessage, plan?: ReturnType<typeof buildAiPlanSnapshot>) {
  const items = parseHistoryJson(message.schedule_items);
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
    orbitMeta: parseHistoryJson(message.orbit_meta || null),
    attachments:messageAttachments(message.user_id,message.id),
  };
}
