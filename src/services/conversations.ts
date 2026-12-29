import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export interface OrbitConversation {
  id: string;
  title: string;
  is_main?: number;
  created_at?: string;
  updated_at?: string;
  last_read_at?: string | null;
  scope_schedule_id?: string | null;
  unread?: number;
}

function validConversation(row: unknown): row is OrbitConversation {
  return isRecord(row) && typeof row.id === 'string' && !!row.id.trim() && typeof row.title === 'string'
    && (row.is_main === undefined || row.is_main === 0 || row.is_main === 1)
    && (row.created_at === undefined || typeof row.created_at === 'string')
    && (row.updated_at === undefined || typeof row.updated_at === 'string')
    && (row.last_read_at == null || typeof row.last_read_at === 'string')
    && (row.scope_schedule_id == null || typeof row.scope_schedule_id === 'string')
    && (row.unread === undefined || typeof row.unread === 'number' && Number.isSafeInteger(row.unread) && row.unread >= 0);
}

export function defaultConversation(rows: OrbitConversation[]) {
  return rows.find(row => row.is_main === 1) ?? rows[0];
}

export async function readConversations(fetcher: JsonFetcher, signal: AbortSignal): Promise<OrbitConversation[]> {
  const { data, status } = await requestJson('/api/orbit/conversations', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), fallback: '无法读取对话列表。',
  });
  // The server supplies a default conversation, including for a new account.
  // Older clients can omit the main flag and unread count.
  const rows = data.conversations;
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(rows) || rows.length === 0
    || !rows.every(validConversation) || new Set(rows.map(row => row.id)).size !== rows.length
    || (rows.some(row => row.is_main !== undefined) && rows.filter(row => row.is_main === 1).length !== 1)) {
    throw new JsonRequestError('对话列表不完整，请重新读取。', status);
  }
  return rows;
}

// A POST has no idempotency key. Only navigate or forward a Home prompt
// after receiving the new conversation itself, never on a partial reply.
export async function createConversation(fetcher: JsonFetcher, body: { scopeScheduleId?: string; title?: string }, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(20_000);
  try {
    const { data, status } = await requestJson('/api/orbit/conversations', {
      method: 'POST', body, fetcher, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      fallback: '无法创建对话。',
    });
    const row = data.conversation;
    if (!hasFinalJsonStatus(data, status) || !validConversation(row) || !row.title.trim() || row.is_main === 1
      || (body.title !== undefined && row.title !== (body.title.trim().slice(0, 100) || '新对话'))
      || (row.scope_schedule_id !== undefined && row.scope_schedule_id !== (body.scopeScheduleId || null))) {
      throw unknownWrite();
    }
    return row;
  } catch (cause) {
    if (definiteRejection(cause)) throw cause;
    throw unknownWrite(cause);
  }
}

export async function renameConversation(fetcher: JsonFetcher, id: string, title: string) {
  try {
    const { data, status } = await requestJson(`/api/orbit/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: { title }, fetcher, signal: AbortSignal.timeout(20_000), fallback: '无法修改对话名称。',
    });
    if (!hasFinalJsonStatus(data, status) || data.success !== true) throw unknownWrite();
  } catch (cause) {
    if (definiteRejection(cause)) throw cause;
    throw unknownWrite(cause);
  }
}

// Both operations finish synchronously. History replies may also include a deleted flag.
export async function removeConversationContent(fetcher: JsonFetcher, id: string, scope: 'history' | 'conversation') {
  if (!id.trim()) throw new Error('请先选择对话。');
  const encoded = encodeURIComponent(id);
  const path = scope === 'history' ? '/api/ai-schedule/history?conversationId=' + encoded
    : '/api/orbit/conversations/' + encoded;
  try {
    const { data, status } = await requestJson(path, {
      method: 'DELETE', fetcher, signal: AbortSignal.timeout(20_000), fallback: '对话操作失败。',
    });
    if (!hasFinalJsonStatus(data, status) || data.success !== true
      || ('deleted' in data && data.deleted !== true)
      || ('attachmentCleanupPending' in data && typeof data.attachmentCleanupPending !== 'boolean')) {
      throw unknownWrite();
    }
    return { attachmentCleanupPending: data.attachmentCleanupPending === true };
  } catch (cause) {
    if (definiteRejection(cause)) throw cause;
    const action = scope === 'history' ? '清空' : '删除';
    throw Object.assign(unknownWrite(cause), { message: action + '结果未确认，请取消并刷新页面核对，避免重复操作。' });
  }
}
