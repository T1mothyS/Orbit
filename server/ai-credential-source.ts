import { BYOK_PROVIDERS, isModelId } from '../src/utils/ai-selection.js';
import { getUserById } from './database/queries/accounts.js';
import { getUserApiKey, getAdminSharedApiKey } from './database/queries/credentials.js';
import { queryAll } from './database/connection.js';
import type { DbUserApiKey } from './database/types.js';
import { loadSecret } from './orbit-credential-vault.js';
import { AiConnectionError, vaultOwner } from './ai-connection-change.js';

export interface ResolvedCodeBuddyCredential {
  credential: DbUserApiKey;
  source: 'personal' | 'admin-shared';
}

export function resolveCodeBuddyCredentialInfo(userId: string): ResolvedCodeBuddyCredential | undefined {
  const personal = getUserApiKey(userId);
  if (personal) return { credential: personal, source: 'personal' };
  if (!getUserById(userId)?.admin_shared_api_enabled) return undefined;
  const shared = getAdminSharedApiKey();
  return shared ? { credential: shared, source: 'admin-shared' } : undefined;
}

// Older WorkBuddy setups may use a one-character placeholder. Never
// interpret such a substring in an unrelated model as an instruction to
// erase that model. An exact match is always rejected.
export function containsModelCredential(text: string, value: string): boolean {
  return text === value || (value.length >= 8 && text.includes(value));
}

// Only the predicate escapes. A preference may remember several inactive
// models. Open the owner's current and superseded values at most once per scan.
export function accountModelFilter(userId: string, incoming: string[] = []) {
  let values: string[] | undefined;
  return (model: string): boolean => {
    if (!values) {
      try {
        const oauth = loadSecret<{ access_token?: string; refresh_token?: string; id_token?: string }>('chatgpt', userId);
        const known = [...incoming, resolveCodeBuddyCredentialInfo(userId)?.credential.api_key,
          oauth?.access_token, oauth?.refresh_token, oauth?.id_token];
        for (const slot of BYOK_PROVIDERS) known.push(loadSecret<{ key: string }>('byok-' + slot, userId)?.key);
        for (const { id } of queryAll<{ id: string }>('SELECT id FROM ai_connections WHERE user_id=?', [userId])) {
          const value = loadSecret<{ current: { key: string }; previous?: { key: string } }>('ai-conn', vaultOwner(userId, id));
          known.push(value?.current?.key, value?.previous?.key);
        }
        values = known.filter((value): value is string => !!value);
      } catch {
        throw new AiConnectionError('暂时无法核实模型设置，请检查连接后重试', 503);
      }
    }
    return values.some(value => containsModelCredential(model, value));
  };
}

export function assertAccountModelsSafe(userId: string, models: string[]) {
  if (!models.every(isModelId)) throw new AiConnectionError('模型 ID 无效');
  if (models.some(accountModelFilter(userId))) throw new AiConnectionError('模型 ID 不得包含凭据');
}
