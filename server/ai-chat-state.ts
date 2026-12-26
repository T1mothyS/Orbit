import { messageMeta, roundFilter, roundParams } from './orbit-round.js';
import { queryOne as dbQueryOne, run as dbQueryRun } from './database/connection.js';
import { orbitContext, conversation, getRequest, referencedIndex } from './orbit-store.js';
import { DEFAULT_SCHEDULE_REMINDER_MINUTES, normaliseScheduleApiFields } from './schedule-input.js';
import { createUserSchedule, updateUserSchedule } from './orbit-proactive.js';
import { normaliseReminderConfig } from './reminder-input.js';
import { getLocalDateString } from './local-date.js';
import { DurabilityUnknown, withPersistenceTransaction } from './persistence.js';
import { lookupOperation, operationDigest, OperationConflict } from './operation-service.js';

import { v4 as uuidv4 } from 'uuid';
import * as dbModule from './db.js';
import * as scheduleStore from './schedule-store.js';
import * as reminderStore from './reminder-store.js';
import * as reminderCalendarSync from './reminder-calendar-sync.js';
import { getDailyWeather, type WeatherLocation } from './weather-service.js';
import { addLog } from './log-service.js';
import { type KnowledgeSearchMatch } from './search-service.js';
import { buildAiPlanSnapshot, previewAiPlanOperation, rawOperationsFromSnapshot, scheduleFingerprint, updateAiPlanOperation, normaliseAiPlanOperations, type PendingAiOperation } from './ai-plan.js';
import { resolveQueryDates } from './orbit-time.js';
import { queryAll } from './database/connection.js';
import * as db from './db.js';
import { parseHistoryJson } from './ai-history.js';
import { recordKnowledgeCitations } from './orbit-statistics.js';

export { resolveQueryDates as parseQueryDatesForCards } from './orbit-time.js';

// 检查登录状态的辅助函数
export const AI_CATEGORY_LABELS_CN: Record<string, string> = {
  travel: '出行', work: '工作', social: '社交', life: '生活', health: '健康', other: '其他'
};

export function formatAiQueryDateLabel(dateStr: string) {
  const date = new Date(`${dateStr}T12:00:00`);
  const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()];
  return `${date.getMonth() + 1}月${date.getDate()}日（${weekday}）`;
}

export function joinAiLabels(labels: string[]) {
  if (labels.length <= 1) return labels.join('');
  if (labels.length === 2) return labels.join('和');
  return labels.slice(0, -1).join('、') + '和' + labels[labels.length - 1];
}

export function buildCompactScheduleQueryReply(items: any[], queryDates: string[], today: string) {
  const subject = queryDates.length === 1 && queryDates[0] === today
    ? '今天'
    : queryDates.map(formatAiQueryDateLabel).join('、') || '所选日期';
  if (items.length === 0) return `${subject}暂无安排。`;

  const describePeriod = (label: string, periodItems: any[]) => {
    if (periodItems.length === 0) return '';
    const categories = [...new Set(periodItems.map(item => AI_CATEGORY_LABELS_CN[item.category] || '其他'))];
    return `${label}有${joinAiLabels(categories)}安排`;
  };
  const allDayItems = items.filter(item => item.all_day);
  const timedItems = items.filter(item => !item.all_day);
  const morning = timedItems.filter(item => Number(item.start_time.slice(11, 13)) < 12);
  const afternoon = timedItems.filter(item => {
    const hour = Number(item.start_time.slice(11, 13));
    return hour >= 12 && hour < 18;
  });
  const evening = timedItems.filter(item => Number(item.start_time.slice(11, 13)) >= 18);
  const details = [
    describePeriod('上午', morning),
    describePeriod('下午', afternoon),
    describePeriod('晚上', evening),
    allDayItems.length > 0 ? `另有 ${allDayItems.length} 项全天安排` : '',
  ].filter(Boolean);
  const density = items.length >= 4 ? '日程较满' : '已有安排';
  const summary = details.length > 0
    ? `${subject}${density}，${details.join('，')}，请注意合理安排时间。`
    : `${subject}${density}，请注意合理安排时间。`;
  return `${subject}共有 ${items.length} 项安排，以下是详情：\n\n${summary}`;
}

export function weatherDateForQuestion(text: string, timezone: string, fallback?: string): string {
  const today = reminderStore.todayInTimezone(timezone);
  if (/后天/.test(text)) return reminderStore.addDays(today, 2);
  if (/明天/.test(text)) return reminderStore.addDays(today, 1);
  return fallback && /^\d{4}-\d{2}-\d{2}$/.test(fallback) ? fallback : today;
}

export function homeWeatherLocation(preference: dbModule.DbReminder | undefined): WeatherLocation | null {
  if (!preference?.home_location_name || preference.home_latitude == null || preference.home_longitude == null) return null;
  return {
    id: 0,
    name: preference.home_location_name,
    admin1: preference.home_location_admin1 || null,
    admin2: null,
    country: preference.home_location_country || null,
    countryCode: null,
    latitude: Number(preference.home_latitude),
    longitude: Number(preference.home_longitude),
    timezone: preference.home_timezone || preference.timezone || 'Asia/Shanghai',
    displayName: [preference.home_location_name, preference.home_location_admin1, preference.home_location_country].filter(Boolean).join(' · '),
  };
}

export function formatWeatherReply(location: WeatherLocation, weather: Awaited<ReturnType<typeof getDailyWeather>>): string {
  const temperatures = weather.temperatureMin == null || weather.temperatureMax == null
    ? '气温数据暂缺'
    : `${Math.round(weather.temperatureMin)}～${Math.round(weather.temperatureMax)}℃`;
  const rain = weather.precipitationProbabilityMax == null
    ? ''
    : `，最高降雨概率 ${Math.round(weather.precipitationProbabilityMax)}%`;
  const wind = weather.windSpeedMax == null ? '' : `，最大风速约 ${Math.round(weather.windSpeedMax)} km/h`;
  const source = weather.source === 'cache'
    ? `天气数据来自 Open-Meteo 缓存（${weather.retrievedAt} 获取，已缓存约 ${Math.max(1, Math.round(weather.cacheAgeMs / 60_000))} 分钟），仅供参考`
    : '天气数据来自 Open-Meteo 实时请求';
  return `${location.displayName} ${weather.date}：${weather.description}，${temperatures}${rain}${wind}。${source}，出行前建议再关注临近预报。`;
}

export interface PendingAiSchedulePlan {
  id: string;
  userId: string;
  targetCalendarId: string;
  today: string;
  intent: string;
  reply: string;
  warnings: string[];
  operations: PendingAiOperation[];
  expiresAt: number;
  historyMessageId?: string;
  confirmedResult?: any;
  conversationId?: string;
  revision?: number;
  state?: string;
  result?: unknown;
  retryPlanId?:string;
}

export interface AiChatRequestRecord {
  userId: string;
  state: 'processing' | 'completed';
  expiresAt: number;
  response?: any;
}

export const AI_SCHEDULE_PLAN_TTL_MS = 15 * 60 * 1000;
export const aiSchedulePlans = new Map<string, PendingAiSchedulePlan>();
export const aiChatRequestRecords = new Map<string, AiChatRequestRecord>();

export function buildAiKnowledgeSources(matches: KnowledgeSearchMatch[]) {
  return matches.map(match => ({
    id: match.id,
    title: match.title,
    summary: match.summary,
    snippet: match.snippet,
    sourceId: match.sourceId,
    sourceType: match.sourceType,
    sourceRef: match.sourceRef,
    sourceUrl: match.sourceUrl,
    type: match.type,
    tags: match.tags,
    updatedAt: match.updatedAt,
    target: match.target,
  }));
}

export function saveAiScheduleHistoryMessage(input: {
  userId: string;
  role: 'user' | 'assistant';
  type: string;
  content: string;
  intent?: string | null;
  scheduleItems?: unknown;
  plan?: unknown;
  knowledgeSources?: unknown;
  metadata?: Record<string, unknown>;
}): dbModule.DbAiScheduleMessage {
  const context=orbitContext.getStore();
  context?.assertHistoryWrite?.(input.userId, input.role);
  if(context?.controller?.signal.aborted) throw new Error('生成已取消');
  if(context) {
    conversation(input.userId,context.conversationId);
    const user=db.getUserById(input.userId);if(!user || user.disabled) throw new Error('账号不可用');
    if(context.requestId && !getRequest(input.userId,context.requestId)) throw new Error('请求已移除');
  }
  return withPersistenceTransaction(()=>{
  const id = context?.requestId && input.role === 'user' ? `orbit-user:${input.userId}:${context.rootRequestId||context.requestId}` : uuidv4();
  const existing = context?.requestId && input.role==='user' ? dbQueryOne<dbModule.DbAiScheduleMessage>('SELECT * FROM ai_schedule_messages WHERE id=? AND user_id=?',[id,input.userId]) : null;
  if(existing) return existing;
  if(context?.conversationId) dbQueryRun('UPDATE orbit_conversations SET updated_at=? WHERE id=? AND user_id=?',[new Date().toISOString(),context.conversationId,input.userId]);
  const message=db.createAiScheduleMessage({
    conversation_id: context?.conversationId || null,
    id,
    user_id: input.userId,
    role: input.role,
    type: input.type,
    content: input.content,
    intent: input.intent || null,
    schedule_items: input.scheduleItems === undefined ? null : JSON.stringify(input.scheduleItems),
    plan: input.plan === undefined ? null : JSON.stringify(input.plan),
    knowledge_sources: input.knowledgeSources === undefined ? null : JSON.stringify(input.knowledgeSources),
    created_at: input.role === 'user' && context?.submittedAt ? context.submittedAt : new Date().toISOString(),
  });
  const metadata = { ...input.metadata };
  if (context?.requestId) {
    const round = context.roundStartedAt || '';
    metadata.requestId = context.requestId;
    metadata.roundStartedAt = round;
    if (input.role === 'assistant' && context.processingStarted !== undefined) {
      metadata.processingMs = Math.max(0, Math.round(performance.now() - context.processingStarted));
    }
    if (input.role === 'user' && round && !dbQueryOne(
      `SELECT id FROM ai_schedule_messages WHERE user_id=? AND conversation_id=? AND role='user' AND id<>?
       AND json_extract(${messageMeta()},'$.roundStartedAt')=? LIMIT 1`,
      [input.userId, context.conversationId, message.id, round],
    )) metadata.newRoundAt = round;
  }
  if (Object.keys(metadata).length) dbQueryRun('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=? AND user_id=?',[JSON.stringify(metadata),message.id,input.userId]);
  if(input.role==='assistant')recordKnowledgeCitations(input.userId,message.id,input.knowledgeSources);
  return message;
  });
}

export function saveAiScheduleResponseHistory(userId: string, response: any, metadata?: Record<string, unknown>): dbModule.DbAiScheduleMessage {
  const type = response.requiresConfirmation
    ? 'plan'
    : response.intent === 'chat' || response.intent === 'query' || response.intent === 'weather'
      ? 'text'
      : response.intent === 'update' || response.intent === 'delete'
        ? 'update'
        : 'schedules';
  return saveAiScheduleHistoryMessage({
    userId,
    role: 'assistant',
    type,
    content: String(response.reply || ''),
    intent: response.intent || null,
    scheduleItems: response.scheduleItems || [],
    plan: response.plan,
    knowledgeSources: response.knowledgeSources || [],
    metadata,
  });
}

export function finishChatReply<T extends Record<string, unknown>>(userId: string, response: T, metadata?: Record<string, unknown>) {
  const message = saveAiScheduleResponseHistory(userId, response, metadata);
  return { ...response, historyMessageId: message.id };
}

export function cleanupExpiredAiScheduleState(): void {
  const now = Date.now();
  for (const [id, plan] of aiSchedulePlans) if (plan.expiresAt <= now) aiSchedulePlans.delete(id);
  for (const [id, request] of aiChatRequestRecords) if (request.expiresAt <= now) aiChatRequestRecords.delete(id);
}

export function hydratePendingAiSchedulePlans(userId: string, messages: dbModule.DbAiScheduleMessage[]) {
  const plans = new Map<string, PendingAiSchedulePlan>();
  for (const message of messages) {
    if (message.user_id !== userId || message.role !== 'assistant' || !message.plan) continue;
    const snapshot = parseHistoryJson(message.plan);
    if (typeof snapshot?.id !== 'string' || !snapshot.id || typeof snapshot.expiresAt !== 'string'
      || (snapshot.state && !['pending', 'suspended', 'executing', 'expired', 'cancelled', 'partially_completed', 'failed', 'completed'].includes(snapshot.state))) continue;
    const expiresAt = Date.parse(snapshot.expiresAt);
    if (!Number.isFinite(expiresAt)) continue;
    let operations: PendingAiOperation[];
    try {
      operations = rawOperationsFromSnapshot(snapshot);
      operations.forEach(operation => previewAiPlanOperation(operation));
    } catch {
      continue;
    }
    if (!operations.length && snapshot.state !== 'cancelled') continue;
    const restored: PendingAiSchedulePlan = {
      id: String(snapshot.id),
      userId,
      targetCalendarId: String(snapshot.targetCalendarId || 'personal'),
      today: String(snapshot.today || getLocalDateString()),
      intent: String(snapshot.intent || 'create'),
      reply: String(snapshot.reply || '已整理出待确认的执行计划。'),
      warnings: Array.isArray(snapshot.warnings) ? snapshot.warnings.map(String) : [],
      operations,
      expiresAt,
      historyMessageId: message.id,
      confirmedResult: dbModule.getOperationResult(userId, 'ai-plan', String(snapshot.id)),
      conversationId: message.conversation_id || undefined,
      revision: Number(snapshot.revision) || 1,
      state: snapshot.state || 'pending',
      result: snapshot.result,
      retryPlanId:snapshot.retryPlanId,
    };
    if (restored.confirmedResult) { restored.state = restored.confirmedResult.partial ? (restored.confirmedResult.changed ? 'partially_completed' : 'failed') : 'completed'; restored.result = restored.confirmedResult; }
    if (['pending', 'suspended'].includes(restored.state!) && restored.expiresAt <= Date.now()) restored.state = 'expired';
    if (restored.state !== (snapshot.state || 'pending')) persistAiPlan(restored);
    // Callers may edit the object before persistence. Do not expose those
    // in-memory changes through a previously hydrated transport snapshot.
    aiSchedulePlans.set(restored.id, structuredClone(restored));
    plans.set(message.id, restored);
  }
  return plans;
}

/** Always resolve from owned durable history; the Map is only a transport cache. */
export function resolveAiPlan(userId: string, id: string): PendingAiSchedulePlan | undefined {
  const messages = queryAll<dbModule.DbAiScheduleMessage>('SELECT * FROM ai_schedule_messages WHERE user_id=? AND plan IS NOT NULL', [userId]);
  const message = messages.find(m => parseHistoryJson(m.plan)?.id === id);
  if (!message) return undefined;
  // Terminal messages retain their immutable plan/result snapshot as well.
  return hydratePendingAiSchedulePlans(userId, [message]).get(message.id);
}
// An interrupted confirmation can leave a durable reservation for an older
// revision. Its operation ID and digest must stay queryable and immutable.
function planIdForRevision(plan: PendingAiSchedulePlan): string {
  if (plan.state !== 'pending' && plan.state !== 'suspended') return plan.id;
  const { userId, conversationId, id } = plan;
  try {
    const receipt = lookupOperation(userId, 'ai-plan', id, operationDigest(plan.revision || 1));
    if (receipt.state === 'committed') throw new Error('计划已经确认执行，不能再编辑');
    return id;
  } catch (error) {
    if (!(error instanceof OperationConflict) || lookupOperation(userId, 'ai-plan', id).state !== 'uncommitted') throw error;
  }
  const next = uuidv4();
  // A failed parent points to its only retry draft. Keep that link in the
  // same decision, otherwise a second retry can duplicate the pending items.
  if (conversationId) {
    const messages = queryAll<{ id: string; plan: string }>(
      "SELECT id,plan FROM ai_schedule_messages WHERE user_id=? AND conversation_id=? AND role='assistant' AND plan IS NOT NULL",
      [userId, conversationId]);
    for (const message of messages) {
      const parent = parseHistoryJson(message.plan);
      if (parent?.retryPlanId !== id) continue;
      aiSchedulePlans.delete(parent.id);
      if (!db.updateAiScheduleMessage(message.id, userId, { plan: JSON.stringify({ ...parent, retryPlanId: next }) })) {
        throw new Error('原计划已移除');
      }
    }
  }
  return next;
}

export function persistAiPlan(plan: PendingAiSchedulePlan): void {
  if (!plan.historyMessageId) throw new Error('计划尚未保存');
  aiSchedulePlans.delete(plan.id);
  plan.id = withPersistenceTransaction(() => {
    const id = planIdForRevision(plan);
    const snapshot = buildAiPlanSnapshot({ ...plan, id });
    if (!db.updateAiScheduleMessage(plan.historyMessageId!, plan.userId, { plan: JSON.stringify(snapshot) })) throw new Error('计划已移除');
    if (plan.conversationId && plan.state !== 'pending') dbQueryRun('UPDATE orbit_conversations SET active_plan_message_id=NULL WHERE id=? AND user_id=? AND active_plan_message_id=?', [plan.conversationId, plan.userId, plan.historyMessageId]);
    return id;
  });
}
export function setAiPlanState(plan: PendingAiSchedulePlan, state: string): void {
  const next = { ...plan, state, revision: (plan.revision || 1) + 1 };
  persistAiPlan(next);
  Object.assign(plan, next);
}
export function activateAiPlan(plan: PendingAiSchedulePlan): void {
  if (!plan.conversationId || !plan.historyMessageId) throw new Error('计划缺少会话或消息，无法激活');
  const { conversationId, historyMessageId } = plan;
  const next = { ...plan, state: 'pending' };
  withPersistenceTransaction(() => {
    const old = activeAiPlan(plan.userId, conversationId);
    if (old && old.id !== plan.id) setAiPlanState(old, 'suspended');
    persistAiPlan(next);
    const updated = dbQueryRun('UPDATE orbit_conversations SET active_plan_message_id=? WHERE id=? AND user_id=?',
      [historyMessageId, conversationId, plan.userId]);
    if (updated.changes !== 1) throw new Error('计划所在会话已移除');
  });
  Object.assign(plan, next);
}
export function activeAiPlan(userId: string, cid: string, round?: string): PendingAiSchedulePlan | undefined {
  const c = conversation(userId, cid);
  const rows = queryAll<dbModule.DbAiScheduleMessage>(`SELECT * FROM ai_schedule_messages WHERE user_id=? AND conversation_id=? AND plan IS NOT NULL ${round === undefined ? '' : `AND ${roundFilter()}`} ORDER BY created_at DESC,rowid DESC`, [userId, cid, ...(round === undefined ? [] : roundParams(round))]);
  const row = c.active_plan_message_id ? rows.find(m => m.id === c.active_plan_message_id) : rows.find(m => !parseHistoryJson(m.plan)?.state);
  if (!row) return undefined;
  const plan = resolveAiPlan(userId, String(parseHistoryJson(row.plan)?.id));
  if (plan?.state !== 'pending') return undefined;
  if (!c.active_plan_message_id) dbQueryRun('UPDATE orbit_conversations SET active_plan_message_id=? WHERE id=? AND user_id=?', [row.id, cid, userId]);
  return plan;
}
export function assertPlanRevision(plan: PendingAiSchedulePlan, expected: unknown): void {
  if (expected !== undefined && expected !== (plan.revision || 1)) throw new Error('计划已更新，请刷新后操作');
  if (expected === undefined && (plan.revision || 1) !== 1) throw new Error('请刷新计划后操作');
  if (plan.state !== 'pending' || plan.expiresAt <= Date.now()) throw new Error('计划当前不可执行或编辑');
}
export function reviseAiPlan(plan: PendingAiSchedulePlan, index: number, patch: Record<string, unknown>, expected: unknown): void {
  assertPlanRevision(plan, expected);
  if (!plan.operations[index]) throw new Error('计划操作不存在');
  const next = { ...plan, operations: plan.operations.slice(), revision: (plan.revision || 1) + 1 };
  next.operations[index] = updateAiPlanOperation(plan.operations[index], patch);
  persistAiPlan(next);
  Object.assign(plan, next);
}
export function removeAiPlanOperation(plan: PendingAiSchedulePlan, index: number, expected: unknown): PendingAiSchedulePlan {
  assertPlanRevision(plan, expected);
  const current = plan.operations[index];
  if (!current) throw new Error('计划操作不存在');
  if (!['create', 'create_recurring'].includes(current.type)) throw new Error('只能移除待创建条目');
  const operations = normaliseAiPlanOperations(plan.operations.filter((_, i) => i !== index));
  const next: PendingAiSchedulePlan = {
    ...plan, operations, revision: (plan.revision || 1) + 1,
    state: operations.length ? 'pending' : 'cancelled',
    reply: operations.length ? `当前待确认计划共 ${operations.length} 项，确认后执行。` : '已移除全部待创建条目，计划已取消。',
  };
  withPersistenceTransaction(() => {
    persistAiPlan(next);
    if (!db.updateAiScheduleMessage(next.historyMessageId!, next.userId, { content: next.reply })) throw new Error('计划已移除');
  });
  aiSchedulePlans.set(next.id, next);
  return next;
}
interface Interaction {
  handled: boolean;
  reply?: string;
  plan?: PendingAiSchedulePlan;
  apply?: () => void;
}

function previewInteraction(plan: PendingAiSchedulePlan | undefined, text: string): Interaction {
  const short = text.trim().replace(/[。！？!?.]$/g, '');
  if (!plan) {
    if (/^(确认|取消|还是算了|改成|换到|继续刚才)/.test(short) && short.length < 24) return { handled: true, reply: '当前没有活跃的待确认计划，请选择需要恢复的草稿或重新说明事项。' };
    return { handled: false };
  }
  if (/^(取消|还是算了|算了|不要了|取消计划)$/.test(short)) {
    return { handled: true, reply: '已取消待确认计划，正式事项没有变更。', apply: () => setAiPlanState(plan, 'cancelled') };
  }
  if (/^(确认|确定|好的|好|执行|确认执行)$/.test(short)) return { handled: true, reply: '请核对当前计划并点击“确认并执行”。', plan };
  if (/^(?:把)?(?:第[一二三四五六七八九十\d]+[个项])?(?:改成|改到|换到|移到|推迟到)/.test(short) || /^(?:改|换)(?:成|到)/.test(short)) {
    const index = referencedIndex(short) ?? (plan.operations.length === 1 ? 0 : -1);
    if (index < 0) return { handled: true, reply: '这个计划有多个事项，请说明要修改第几项。' };
    const op = plan.operations[index];
    const old = op?.data?.start_time;
    if (!old || op.type === 'delete' || op.type === 'create_recurring') return { handled: true, reply: '请在对应计划卡片中编辑这项操作。' };
    const hourMatch = short.match(/(上午|下午|晚上|中午)?\s*([零一二三四五六七八九十两\d]+)(?:点|时|:)(半|[零一二三四五六七八九十\d]+分?)?/);
    const chinese = (v: string): number => /^\d+$/.test(v) ? Number(v) : v === '两' ? 2 : v.includes('十') ? (v.startsWith('十') ? 1 : '零一二三四五六七八九'.indexOf(v[0])) * 10 + (v.endsWith('十') ? 0 : '零一二三四五六七八九'.indexOf(v.at(-1)!)) : '零一二三四五六七八九'.indexOf(v);
    let date = old.slice(0,10), time = old.slice(11,19);
    if (/周[一二三四五六日天]|明天|后天|今天|\d{4}-\d{2}-\d{2}|\d+月\d+日/.test(short)) date = resolveQueryDates(short, plan.today)[0];
    if (hourMatch) {
      let hour = chinese(hourMatch[2]); if (/下午|晚上/.test(hourMatch[1] || '') && hour < 12) hour += 12;
      const minute = hourMatch[3] === '半' ? 30 : hourMatch[3] ? chinese(hourMatch[3].replace('分','')) : 0;
      if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return { handled: true, reply: '时间无效，请重新说明。' };
      time = `${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}:00`;
    }
    if (date === old.slice(0,10) && !hourMatch) return { handled: true, reply: '请补充明确的日期或时间，或者编辑计划卡片。' };
    const start = `${date}T${time}`;
    const wallTime = (value: string) => Date.parse(value.slice(0,19) + 'Z');
    const duration = op.data?.end_time ? wallTime(op.data.end_time) - wallTime(old) : 0;
    const end = duration > 0 ? new Date(wallTime(start) + duration).toISOString().slice(0,19) : start;
    return {
      handled: true, reply: `已修改同一草稿：${old.slice(0,16).replace('T',' ')} → ${start.slice(0,16).replace('T',' ')}。仍需确认后执行。`, plan,
      apply: () => reviseAiPlan(plan, index, { startTime: start, endTime: end }, plan.revision),
    };
  }
  if (short.length < 8 && !/天气|几点|怎么|是什么|查询|查一下|新话题|知识库/.test(short)) return { handled: true, reply: '当前计划尚未结束。请说明要修改的内容，或取消、挂起后开始新话题。', plan };
  return { handled: false, apply: () => setAiPlanState(plan, 'suspended') };
}

export function pendingInteraction(userId: string, cid: string, text: string, round?: string) {
  const { apply, ...result } = previewInteraction(activeAiPlan(userId, cid, round), text);
  apply?.();
  return result;
}

// Resolve the conversational context before awaiting a model. Run the proposed
// edit or suspension only inside the final message transaction. Activation may
// also suspend a plan from an earlier round, so guard the whole conversation.
export function preparePlanTurn(userId: string, cid: string, text: string, round: string, options: {
  quickReply: boolean; continuation: boolean; hasAttachments: boolean; draftMode: boolean;
}) {
  const before = activeAiPlan(userId, cid);
  const plan = activeAiPlan(userId, cid, round);
  let interaction: Interaction = { handled: false };
  if (options.hasAttachments && plan && /^(请阅读附件|总结|概述|新话题|看看)/.test(text)) {
    interaction.apply = () => setAiPlanState(plan, 'suspended');
  } else if (!options.quickReply && !options.hasAttachments && !options.continuation && (!options.draftMode || plan)) {
    interaction = previewInteraction(plan, text);
  }
  return {
    handled: interaction.handled, reply: interaction.reply,
    get planId() { return interaction.plan?.id; },
    activePlan: options.quickReply || interaction.apply ? undefined : plan,
    apply() {
      const current = activeAiPlan(userId, cid);
      if (before?.id !== current?.id || before?.historyMessageId !== current?.historyMessageId ||
          before?.revision !== current?.revision) throw new Error('计划已更新，请刷新后操作');
      interaction.apply?.();
    },
  };
}

export function isAiChatRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{12,120}$/.test(value);
}

export function retryFailedPlan(plan: PendingAiSchedulePlan): PendingAiSchedulePlan {
  const result = plan.confirmedResult || plan.result;
  if (!['failed', 'partially_completed'].includes(plan.state || '') ||
      !Array.isArray(result?.changedDetails?.failures) || !plan.conversationId) {
    throw new Error('这份计划没有可重试的失败项');
  }
  if (plan.retryPlanId) {
    const existing = resolveAiPlan(plan.userId, plan.retryPlanId);
    // Absence is not proof that the retry draft was never confirmed.
    if (!existing || existing.conversationId !== plan.conversationId || existing.id === plan.id) {
      throw new Error('无法核实原重试草稿，请先核对已有事项');
    }
    return existing;
  }
  const operations = result.changedDetails.failures.map((f: { index: number }) => plan.operations[f.index]).filter(Boolean);
  if (!operations.length) throw new Error('没有可重试的操作');
  const next: PendingAiSchedulePlan = {
    ...plan, id: uuidv4(), operations: normaliseAiPlanOperations(structuredClone(operations)), historyMessageId: uuidv4(),
    state: 'pending', revision: 1, result: undefined, confirmedResult: undefined, retryPlanId: undefined,
    expiresAt: Date.now() + AI_SCHEDULE_PLAN_TTL_MS, reply: '已为失败项创建新草稿，成功项不会重复执行。请核对后确认。',
  };
  withPersistenceTransaction(() => {
    db.createAiScheduleMessage({
      id: next.historyMessageId!, user_id: next.userId, conversation_id: next.conversationId,
      role: 'assistant', type: 'plan', content: next.reply, intent: next.intent, plan: JSON.stringify(buildAiPlanSnapshot(next)),
      schedule_items: null, created_at: new Date().toISOString(),
    });
    activateAiPlan(next);
    persistAiPlan({ ...plan, retryPlanId: next.id });
  });
  plan.retryPlanId = next.id;
  return next;
}

export function buildAiPlanWarnings(text: string, operations: any[], modelWarnings: unknown): string[] {
  const warnings = new Set<string>(Array.isArray(modelWarnings) ? modelWarnings.map(String).slice(0, 10) : []);
  const hasRecurringLanguage = /(每天|每日|每周|每月|每年|每隔\s*\d*\s*[天周月年])/.test(text);
  const hasRecurringOperation = operations.some(operation => operation?.type === 'create_recurring');
  if (hasRecurringLanguage && !hasRecurringOperation) {
    warnings.add('原文包含周期表述，但计划未生成周期事项；确认前请改为“周期事项”或补充周期。');
  }
  if (/(周[一二三四五六日天].{0,3}(前|内)|周内|下周|本周)/.test(text)) {
    warnings.add('原文含相对日期，请逐项核对计划中显示的公历日期与时间。');
  }
  if (operations.length > 1) {
    warnings.add('这是多事项计划；确认后会一次执行全部列出的操作。');
  }
  return [...warnings].slice(0, 10);
}

export function executeAiScheduleOperations(plan: PendingAiSchedulePlan) {
  const aggregate: ReturnType<typeof executeAiScheduleOperationBatch> = { createdSchedules: [], updatedSchedules: [], deletedIds: [], createdReminderTasks: [], failures: [], changed: false };
  for (const [index, operation] of plan.operations.entries()) {
    try {
      const result = withPersistenceTransaction(() => {
        const item = executeAiScheduleOperationBatch({ ...plan, operations: [operation] });
        if (item.failures.length) throw new Error(item.failures.map(failure => failure.message).join('；'));
        return item;
      });
      aggregate.createdSchedules.push(...result.createdSchedules);
      aggregate.updatedSchedules.push(...result.updatedSchedules);
      aggregate.deletedIds.push(...result.deletedIds);
      aggregate.createdReminderTasks.push(...result.createdReminderTasks);
      aggregate.changed ||= result.changed;
    } catch (error: any) {
      if (error instanceof DurabilityUnknown) throw error;
      aggregate.failures.push({ index, type: String(operation.type), message: error?.message || '操作失败' });
    }
  }
  return aggregate;
}

export function executeAiScheduleOperationBatch(plan: PendingAiSchedulePlan) {
  const createdSchedules: any[] = [];
  const updatedSchedules: any[] = [];
  const deletedIds: string[] = [];
  const createdReminderTasks: any[] = [];
  const failures: Array<{ index: number; type: string; message: string }> = [];

  for (const [index, op] of plan.operations.entries()) {
    if (op.type === 'create' && op.data?.title) {
      try {
        const minutes = op.data.reminder_minutes ?? DEFAULT_SCHEDULE_REMINDER_MINUTES;
        const explicitReminder = op.data.reminder_enabled !== false
          && (op.data.reminder_enabled === true || op.data.reminder_minutes != null)
          && !op.data.is_unscheduled;
        const fields = normaliseScheduleApiFields({
          ...op.data,
          calendar_id: plan.targetCalendarId,
          type: op.data.type === 'todo' ? 'todo' : 'event',
          title: String(op.data.title).slice(0, 160),
          start_time: op.data.start_time || (plan.today + 'T09:00:00'),
          end_time: op.data.end_time || undefined,
          is_unscheduled: op.data.is_unscheduled,
          all_day: op.data.all_day,
          category: ['travel', 'work', 'social', 'life', 'health', 'other'].includes(op.data.category) ? op.data.category : 'other',
          priority: ['high', 'medium', 'low'].includes(op.data.priority) ? op.data.priority : 'medium',
          is_completed: false,
          is_repeated: false,
          reminders: explicitReminder ? [String(minutes)] : [],
          is_high_risk: false,
        }, plan.userId);
        const created = createUserSchedule({
          id: uuidv4(),
          user_id: plan.userId,
          ...fields,
        } as Omit<scheduleStore.Schedule, 'created_at' | 'updated_at'>, {
          enabled: Boolean(op.data.start_time) && op.data.reminder_enabled !== false,
          strong: op.data.strong !== false,
        });
        if (created) {
          createdSchedules.push(created);
          addLog('info', 'schedule', 'AI 确认事务暂存日程', { id: created.id, planId: plan.id });
        }
      } catch (error: any) {
        if (error instanceof DurabilityUnknown) throw error;
        failures.push({ index, type: 'create', message: error?.message || '创建日程失败' });
        addLog('error', 'schedule', 'AI 计划创建失败', { error: error?.message, planId: plan.id });
      }
    } else if (op.type === 'create_recurring' && op.data?.title) {
      try {
        const recurrence = op.recurrence || op.data.recurrence || {};
        const anchorDate = recurrence.anchorDate || String(op.data.start_time || '').slice(0, 10) || plan.today;
        const task = reminderStore.createReminderTask({
          userId: plan.userId,
          type: 'generic',
          name: String(op.data.title).slice(0, 160),
          timezone: reminderStore.DEFAULT_CYCLE_REMINDER_TIMEZONE,
          config: normaliseReminderConfig('generic', {
            templateKey: 'custom',
            rule: {
              frequency: recurrence.frequency || 'interval',
              anchorDate,
              interval: recurrence.interval || 1,
              unit: recurrence.unit || 'day',
              advancePolicy: recurrence.advancePolicy || 'calendar',
              dayOfMonth: recurrence.dayOfMonth,
              month: recurrence.month,
            },
            reminderOffsets: recurrence.reminderOffsets || [1, 0],
            reminderTime: recurrence.reminderTime || reminderStore.DEFAULT_CYCLE_REMINDER_TIME,
            actionGuide: op.data.notes || '完成本周期事项并登记结果',
            priority: op.data.priority || 'medium',
          }),
        });
        createdReminderTasks.push(task);
        addLog('info', 'reminder', 'AI 确认事务暂存周期事项', { taskId: task.id, planId: plan.id });
        try {
          reminderCalendarSync.syncReminderTaskToCalendar(task);
        } catch (syncError: any) {
          if (syncError instanceof DurabilityUnknown) throw syncError;
          failures.push({
            index,
            type: 'create_recurring_calendar_sync',
            message: `周期事项及日历同步未提交：${syncError?.message || '未知错误'}`,
          });
          addLog('warn', 'reminder', 'AI 周期事项同步失败，将回滚该操作', {
            taskId: task.id,
            planId: plan.id,
            error: syncError?.message,
          });
        }
      } catch (error: any) {
        if (error instanceof DurabilityUnknown) throw error;
        failures.push({ index, type: 'create_recurring', message: error?.message || '创建周期事项失败' });
        addLog('error', 'reminder', 'AI 周期事项创建失败', { error: error?.message, planId: plan.id });
      }
    } else if (op.type === 'update' && op.scheduleId && op.data) {
      try {
        const target = scheduleStore.getSchedule(op.scheduleId);
        if (!target || target.user_id !== plan.userId) throw new Error('目标日程不存在或无权访问');
        if (op.expectedState && scheduleFingerprint(target) !== op.expectedState) throw new Error('目标事项已发生变化，请重新生成计划');
        if (reminderCalendarSync.isReminderLinkedSchedule(target.id)) {
          if (!op.data.start_time) throw new Error('请指定本周期的安排日期');
          for (const key of ['title','notes','location','category','priority','is_completed','type']) {
            if(op.data[key] !== undefined && (op.data[key] || null) !== ((target as any)[key] || null)) throw new Error('周期事项这里只能调整本周期安排日期，其他字段请前往周期提醒编辑');
          }
          const task = reminderStore.setCyclePlannedDate(target.id.slice('reminder-cycle:'.length), plan.userId, String(op.data.start_time).slice(0, 10));
          const updated = reminderCalendarSync.syncReminderTaskToCalendar(task);
          if (!updated || updated.id !== target.id) throw new Error('该周期已不再是当前周期');
          updatedSchedules.push(updated);
          continue;
        }
        const updates = normaliseScheduleApiFields(op.data, plan.userId, target);
        const updated = updateUserSchedule(target, updates, {
          enabled: op.data.reminder_enabled, minutes: op.data.reminder_minutes, strong: op.data.strong,
        });
        if (!updated) throw new Error('更新日程失败');
        updatedSchedules.push(updated);
      } catch (error: any) {
        if (error instanceof DurabilityUnknown) throw error;
        failures.push({ index, type: 'update', message: error?.message || '更新日程失败' });
        addLog('warn', 'schedule', 'AI 计划更新日程失败', { userId: plan.userId, scheduleId: op.scheduleId, planId: plan.id });
      }
    } else if (op.type === 'delete' && op.scheduleId) {
      try {
        const target = scheduleStore.getSchedule(op.scheduleId);
        if (!target || target.user_id !== plan.userId) throw new Error('目标日程不存在或无权访问');
        if (reminderCalendarSync.isReminderLinkedSchedule(target.id)) throw new Error('周期事项请前往周期提醒删除');
        if (op.expectedState && scheduleFingerprint(target) !== op.expectedState) throw new Error('目标事项已发生变化，请重新生成计划');
        if (!scheduleStore.deleteSchedule(op.scheduleId)) throw new Error('删除日程失败');
        deletedIds.push(op.scheduleId);
      } catch (error: any) {
        if (error instanceof DurabilityUnknown) throw error;
        failures.push({ index, type: 'delete', message: error?.message || '删除日程失败' });
        addLog('warn', 'schedule', 'AI 计划删除日程失败', { userId: plan.userId, scheduleId: op.scheduleId, planId: plan.id });
      }
    } else {
      failures.push({ index, type: String(op?.type || 'unknown'), message: '计划操作格式不正确' });
    }
  }

  return {
    createdSchedules,
    updatedSchedules,
    deletedIds,
    createdReminderTasks,
    failures,
    changed: createdSchedules.length + updatedSchedules.length + deletedIds.length + createdReminderTasks.length > 0,
  };
}
