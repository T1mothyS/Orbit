import { definiteRejection } from '../utils/writeRecovery';
import type { OrbitConversation } from './conversations';
import { orbitRequestStates, type AiSchedulePlan, type HistoryMessage, type OrbitRequest } from '../utils/chat-types';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

type Row = Record<string, unknown>;
type Page = { messages: HistoryMessage[]; requests: OrbitRequest[]; start: string | null; nextBefore: string | null };
type Cursor = { after?: string | null; before?: never } | { before: string; after?: never };
const text = (value: unknown): value is string => typeof value === 'string';
const id = (value: unknown): value is string => text(value) && !!value.trim();

function serverTime(value: unknown) {
  if (!text(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

// The title list and the message page are parallel reads. A zero count
// from before this reply says nothing about the reply itself. Only use
// the extra evidence available on a current, explicitly bound reply.
export function replyAfterSnapshot(row: OrbitConversation, message: HistoryMessage) {
  if (row.unread !== 0 || message.role !== 'assistant' || message.conversationId !== row.id
    || !id(message.orbitMeta?.requestId)) return false;
  const reply = serverTime(message.timestamp);
  return reply > serverTime(row.updated_at)
    && (row.last_read_at === null || reply > serverTime(row.last_read_at));
}

const optionalText = (value: unknown) => value == null || text(value);
const cursor = (value: unknown): value is string | null | undefined => value == null || id(value);
const children = (value: unknown, valid: (row: Row) => boolean) =>
  value == null || (Array.isArray(value) && value.every(row => isRecord(row) && valid(row)));
const validStep = (step: Row) =>
  id(step.id) && text(step.label) && id(step.state) && optionalText(step.query) && optionalText(step.at);

function validMeta(meta: Row) {
  const { notification } = meta;
  return optionalText(meta.sourceLabel) && (notification == null || (isRecord(notification)
      && [notification.title, notification.body, notification.triggerAt].every(optionalText)))
    && children(meta.actions, action => optionalText(action.label))
    && children(meta.settingRefs, isRecord)
    && children(meta.steps, validStep)
    && children(meta.sources, source => text(source.url)
      && [source.title, source.source, source.publishedAt, source.retrievedAt].every(optionalText));
}

function hasBody(message: Row) {
  if (text(message.text) || text(message.content)) return true;
  // A historical card or attachment can stand alone without a caption.
  const meta = isRecord(message.orbitMeta) ? message.orbitMeta : undefined;
  return [message.attachments, message.scheduleItems, message.knowledgeSources, meta?.steps, meta?.sources]
    .some(value => Array.isArray(value) && value.length > 0)
    || (message.type === 'plan' && isRecord(message.plan))
    || (meta?.origin === 'notification' && (isRecord(meta.dailyAction) || isRecord(meta.weeklyReport)
      || (isRecord(meta.notification) && (text(meta.notification.title) || text(meta.notification.body)))));
}

// Older original cards may only carry the written date and title. A supplied
// effective time replaces the operation's timing wholesale in the editor.
function validTiming(row: Row, complete = false) {
  return (complete ? text(row.startTime) : optionalText(row.startTime)) && optionalText(row.endTime)
    && (row.scheduleType === 'event' || row.scheduleType === 'todo' || (!complete && row.scheduleType == null))
    && [row.allDay, row.isUnscheduled].every(flag => typeof flag === 'boolean' || (!complete && flag == null));
}

export function validPlan(plan: unknown): plan is AiSchedulePlan {
  return isRecord(plan) && id(plan.id) && optionalText(plan.state)
    && (plan.revision == null || (typeof plan.revision === 'number' && Number.isSafeInteger(plan.revision) && plan.revision > 0))
    && Array.isArray(plan.operations) && children(plan.operations, op => id(op.key) && id(op.type) && text(op.title)
      && [op.scheduleId, op.location, op.notes].every(optionalText) && validTiming(op)
      && (op.before == null || (isRecord(op.before) && optionalText(op.before.title) && validTiming(op.before)))
      && (op.effectiveTime == null || (isRecord(op.effectiveTime) && validTiming(op.effectiveTime, true)))
      && (op.recurrence == null || (isRecord(op.recurrence)
        && [op.recurrence.anchorDate, op.recurrence.reminderTime].every(optionalText))))
    && new Set(plan.operations.map(row => row.key)).size === plan.operations.length
    && Array.isArray(plan.warnings) && plan.warnings.every(text);
}

function validMessage(message: Row) {
  if ((message.role !== 'assistant' && message.role !== 'user')
      || !hasBody(message)
      || ![message.type, message.text, message.content, message.timestamp, message.created_at, message.intent].every(optionalText)
      || !children(message.attachments, file => id(file.id) && text(file.name) && text(file.mime) && Number.isFinite(file.size))
      || !children(message.scheduleItems, item => id(item.id) && text(item.title))
      || !children(message.knowledgeSources, source => id(source.id) && (source.title === undefined || text(source.title))
        && optionalText(source.summary) && optionalText(source.snippet)
        && (source.target == null || (isRecord(source.target) && optionalText(source.target.path))))) return false;
  const { plan, orbitMeta } = message;
  if (plan != null && !validPlan(plan)) return false;
  return orbitMeta == null || (isRecord(orbitMeta) && validMeta(orbitMeta));
}

function validRequest(row: Row) {
  return orbitRequestStates.some(state => state === row.state)
    && [row.text, row.userMessageId, row.responseMessageId, row.error, row.createdAt,
    row.startedAt, row.partialReply, row.continuationOf, row.quickReplyTo].every(optionalText)
    && (row.errorInfo == null || (isRecord(row.errorInfo) && [row.errorInfo.code, row.errorInfo.message,
      row.errorInfo.stage, row.errorInfo.requestId].every(optionalText)))
    && children(row.steps, validStep)
    && children(row.evidence, source => text(source.tool) && isRecord(source.args) && text(source.data));
}

function rows<T extends { id: string }>(value: unknown, cid: string, valid: (row: Row) => boolean): value is T[] {
  return Array.isArray(value) && value.every(item => isRecord(item) && id(item.id)
    && (item.conversationId == null || item.conversationId === cid) && valid(item))
    && new Set(value.map(item => item.id)).size === value.length;
}

async function read(fetcher: JsonFetcher, path: string, signal: AbortSignal) {
  const { data, status } = await requestJson(path, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), fallback: '暂时无法读取对话内容。',
  });
  const invalid = new JsonRequestError('对话内容不完整，请重新读取。', status);
  if (!hasFinalJsonStatus(data, status)) throw invalid;
  return { data, invalid };
}

export async function readHistory(fetcher: JsonFetcher, cid: string, signal: AbortSignal, boundary: Cursor): Promise<Page> {
  const parameters = new URLSearchParams({ conversationId: cid, limit: '60' });
  if (boundary.after) parameters.set('after', boundary.after);
  if (boundary.before) parameters.set('before', boundary.before);
  const { data, invalid } = await read(fetcher, '/api/ai-schedule/history?' + parameters, signal);
  const { messages, requests = [], start, nextBefore } = data;
  if (!rows<HistoryMessage>(messages, cid, validMessage) || !rows<OrbitRequest>(requests, cid, validRequest)
      || !cursor(start) || !cursor(nextBefore) || (boundary.before && nextBefore === boundary.before)) throw invalid;
  return { messages, requests, start: start ?? null, nextBefore: nextBefore ?? null };
}

export async function readRequestStatus(fetcher: JsonFetcher, cid: string, signal: AbortSignal) {
  const { data, invalid } = await read(fetcher, '/api/orbit/requests?conversationId=' + encodeURIComponent(cid), signal);
  if (!rows<OrbitRequest>(data.requests, cid, validRequest)) throw invalid;
  return data.requests;
}

type Submission = Row & { requestId: string; conversationId: string; text: string };

function confirmsSubmission(row: unknown, body: Submission) {
  return isRecord(row) && row.id === body.requestId && row.conversationId === body.conversationId
    && row.text === body.text.trim() && validRequest(row);
}

// Only creation of this queue entry is being acknowledged. Its eventual
// model result and the next timeline refresh have separate lifecycles.
export async function submitMessageRequest(fetcher: JsonFetcher, body: Submission) {
  let detail = '';
  try {
    const { status, data } = await requestJson('/api/orbit/requests', {
      fetcher, method: 'POST', body, signal: AbortSignal.timeout(20_000), fallback: '暂时无法发送消息。',
    });
    if (status === 202 && !data.error && (!('success' in data) || data.success === true)
      && confirmsSubmission(data.request, body)) return;
  } catch (cause) {
    if (definiteRejection(cause) || (cause instanceof Error && cause.name === 'AbortError')) throw cause;
    if (cause instanceof JsonRequestError && cause.reported) detail = cause.message + ' ';
  }

  // A missing entry in the recent list isn't proof of failure. The only
  // fallback here is one bounded read, never another POST.
  try {
    const requests = await readRequestStatus(fetcher, body.conversationId, AbortSignal.timeout(5_000));
    if (requests.some(row => confirmsSubmission(row, body))) return;
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'AbortError') throw cause;
  }
  throw new Error(detail + '发送结果暂未确认，输入已保留。重试相同内容会核对同一条请求。');
}
