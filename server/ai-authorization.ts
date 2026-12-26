import { createHash } from 'node:crypto';
import type { AiProvider } from '../src/utils/ai-selection.js';
import { queryOne, run } from './database/connection.js';
import { AiExecutionError } from './ai-execution.js';

export function authorizationChanged() {
  return new AiExecutionError('AUTH', '模型连接或账号授权已变化，请重新选择模型并发送新请求', 'connection');
}

interface Access {
  auth_version: number;
  ai_generation: number;
  workbuddy_generation: number;
  chatgpt_generation: number;
}

function access(userId: string): Access {
  const row = queryOne<Access>(`SELECT auth_version,ai_generation,workbuddy_generation,chatgpt_generation FROM users
    WHERE id=? AND disabled=0`, [userId]);
  if (!row) throw authorizationChanged();
  return row;
}

export function accountGeneration(userId: string, provider?: 'chatgpt') {
  const row = access(userId);
  return [row.auth_version ?? 0, row.ai_generation, ...(provider ? [row.chatgpt_generation] : [])].join(':');
}

export function chatGPTOwnerId() {
  return process.env.ORBIT_CHATGPT_OWNER_ID || queryOne<{ id: string }>(
    "SELECT id FROM users WHERE role='admin' AND disabled=0 ORDER BY created_at,id LIMIT 1")?.id;
}

export function retireChatGPTGrant(userId: string) {
  run('UPDATE users SET chatgpt_generation=chatgpt_generation+1 WHERE id=?', [userId]);
}

// A fixed owner can change between boots, outside account mutations.
// Retire only the generations with outstanding work. The copied counter
// deduplicates recovery and cannot grant access or replace the opaque tag.
export function retireDisplacedChatGPTWork() {
  run(`UPDATE users SET chatgpt_generation=chatgpt_generation+1
    WHERE id<>? AND (id,chatgpt_generation) IN (
      SELECT user_id, CASE WHEN json_valid(execution_meta) THEN json_extract(execution_meta,'$.chatgptGeneration') END
      FROM orbit_requests WHERE state<>'completed' AND execution_meta IS NOT NULL
    )`, [chatGPTOwnerId() ?? '']);
}

// Equality marker only. Never include keys, URLs, prompts, or token values.
// A password/role change and a data clear must also retire a captured model.
export function modelAuthorization(userId: string, provider: AiProvider, connectionId: string, model: string,
  version: string | null | undefined) {
  return grantDigest(access(userId), userId, provider, connectionId, model, version);
}

function grantDigest(row: Access, userId: string, provider: AiProvider, connectionId: string, model: string,
  version: string | null | undefined) {
  return createHash('sha256').update(JSON.stringify([
    'orbit-ai-v1', userId, row.auth_version ?? 0, row.ai_generation, provider, connectionId, model, version ?? null,
    provider === 'workbuddy' ? row.workbuddy_generation : provider === 'chatgpt' ? row.chatgpt_generation : null,
  ])).digest('hex');
}

// Store the whole grant in the existing opaque version field. A paired
// pre-upgrade worker must see a mismatch, including on retry/continuation.
export const grantPrefix = 'orbit-grant-v1:';
export function queueGrant(...args: Parameters<typeof modelAuthorization>) {
  const [userId, provider] = args;
  const row = access(userId);
  return {
    providerCredentialVersion: grantPrefix + grantDigest(row, ...args),
    issuedAiGeneration: row.ai_generation,
    chatgptGeneration: provider === 'chatgpt' ? row.chatgpt_generation : undefined,
  };
}
