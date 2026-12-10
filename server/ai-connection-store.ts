import { createHash, randomUUID } from 'node:crypto';
import {
  AI_PROVIDER_NAMES, BYOK_PROVIDERS, isApiProvider, isModelId,
  type AiConnection, type AiRouting, type ApiProvider, type ByokProvider,
} from '../src/utils/ai-selection.js';
import { defaultAiEndpoint } from './ai-provider-catalog.js';
import { normalizeByokBaseUrl, validateByokEndpoint } from './ai-byok-transport.js';
import { queryAll, queryOne, run } from './database/connection.js';
import { withPersistenceTransaction } from './persistence.js';
import { loadSecret, removeSecret, saveSecret } from './orbit-credential-vault.js';

export interface ConnectionCredential {
  key: string; version: string; baseUrl: string; name: string;
  models: string[]; defaultModel: string; directory?: [string, string][];
}
type KeyVersion = Pick<ConnectionCredential, 'key' | 'version'>;
interface SealedConnection { current: KeyVersion; previous?: KeyVersion }
interface ConnectionRow {
  id: string; user_id: string; provider_type: ApiProvider; name: string; base_url: string; enabled: number;
  configured_models_json: string; directory_models_json: string; default_model: string;
  credential_version: string; legacy_slot: ByokProvider | null; sort_order: number;
}

export class AiConnectionError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const vaultOwner = (userId: string, id: string) => userId + ':' + id;
const readKey = (userId: string, id: string) => loadSecret<SealedConnection>('ai-conn', vaultOwner(userId, id));
const legacyCredential = (userId: string, slot: ByokProvider) => loadSecret<ConnectionCredential>('byok-' + slot, userId);
export const legacyConnectionId = (userId: string, slot: ByokProvider) =>
  'legacy-' + createHash('sha256').update(userId + '\0' + slot).digest('hex').slice(0, 32);
const lookup = (userId: string, id: string) =>
  queryOne<ConnectionRow>('SELECT * FROM ai_connections WHERE user_id=? AND id=?', [userId, id]);

function writeConnection(userId: string, id: string, type: ApiProvider, name: string, baseUrl: string, enabled: boolean,
  models: string[], defaultModel: string, directory: [string, string][], version: string, slot: ByokProvider | null) {
  const now = new Date().toISOString();
  run(`INSERT INTO ai_connections
    (id,user_id,provider_type,name,base_url,enabled,configured_models_json,directory_models_json,default_model,credential_version,legacy_slot,sort_order,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(sort_order),0)+1 FROM ai_connections WHERE user_id=?),?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,base_url=excluded.base_url,enabled=excluded.enabled,
    configured_models_json=excluded.configured_models_json,directory_models_json=excluded.directory_models_json,
    default_model=excluded.default_model,credential_version=excluded.credential_version,updated_at=excluded.updated_at
    WHERE ai_connections.user_id=excluded.user_id`,
  [id,userId,type,name,baseUrl,enabled ? 1 : 0,JSON.stringify(models),JSON.stringify(directory),defaultModel,version,slot,userId,now,now]);
}

function migrateSlot(userId: string, slot: ByokProvider) {
  const id = legacyConnectionId(userId, slot);
  const row = lookup(userId, id);
  const legacy = legacyCredential(userId, slot);
  if (!legacy || row && (row.credential_version === legacy.version || readKey(userId, id))) return row;
  let baseUrl = '';
  try {
    const normalized = normalizeByokBaseUrl(legacy.baseUrl);
    if (!decodeURIComponent(normalized).includes(legacy.key)) baseUrl = normalized;
  } catch { /* Older invalid endpoints remain disconnected until an owner updates them. */ }
  const safeModel = (value: unknown): value is string => isModelId(value) && !value.includes(legacy.key);
  const directory = (legacy.directory || []).filter(([model]) => safeModel(model))
    .map(([model, label]): [string, string] => [model, label.replaceAll(legacy.key, '[凭据已隐藏]')]);
  // The legacy vault remains a read-compatible fallback while the connection has no new key.
  writeConnection(userId, id, slot, legacy.name.includes(legacy.key) ? AI_PROVIDER_NAMES[slot] : legacy.name,
    baseUrl, !!baseUrl && row?.enabled !== 0, legacy.models.filter(safeModel),
    safeModel(legacy.defaultModel) ? legacy.defaultModel : '', directory, legacy.version, slot);
  return lookup(userId, id);
}
export function getLegacyConnection(userId: string, slot: ByokProvider) {
  const row = migrateSlot(userId, slot);
  return row && publicConnection(row);
}

export function readConnection(userId: string, id: string): ConnectionRow {
  let row = lookup(userId, id);
  if (row?.legacy_slot) row = migrateSlot(userId, row.legacy_slot);
  if (!row && id.startsWith('legacy-')) {
    const slot = BYOK_PROVIDERS.find(provider => legacyConnectionId(userId, provider) === id);
    if (slot) row = migrateSlot(userId, slot);
  }
  if (!row) throw new AiConnectionError('AI 连接不存在或已删除', 404);
  return row;
}

function keyFor(row: ConnectionRow): string | undefined {
  const sealed = readKey(row.user_id, row.id);
  const stored = [sealed?.current, sealed?.previous].find(entry => entry?.version === row.credential_version);
  if (stored) return stored.key;
  const legacy = row.legacy_slot ? legacyCredential(row.user_id, row.legacy_slot) : undefined;
  if (legacy?.version === row.credential_version && legacy.baseUrl === row.base_url) return legacy.key;
}

export function assertConnectionModelSafe(userId: string, id: string, modelId: string): void {
  const key = keyFor(readConnection(userId, id));
  if (key && modelId.includes(key)) throw new AiConnectionError('模型 ID 不得包含凭据');
}

export function connectionCredential(userId: string, id: string) {
  const row = readConnection(userId, id);
  if (!row.enabled) throw new AiConnectionError('所选 AI 连接已停用，请在设置中启用或更换连接', 409);
  const key = keyFor(row);
  if (!key) throw new AiConnectionError('所选 AI 连接缺少凭据，请在设置中更新 API Key', 401);
  return {
    key, version: row.credential_version, name: row.name, baseUrl: row.base_url,
    models: JSON.parse(row.configured_models_json) as string[], defaultModel: row.default_model,
    directory: JSON.parse(row.directory_models_json) as [string, string][],
  };
}

function publicConnection(row: ConnectionRow): AiConnection {
  const configuredModels = JSON.parse(row.configured_models_json) as string[];
  const directory = JSON.parse(row.directory_models_json) as [string, string][];
  return {
    id: row.id, providerType: row.provider_type, name: row.name, baseUrl: row.base_url,
    enabled: row.enabled === 1, connected: !!keyFor(row), configuredModels, defaultModel: row.default_model,
    modelCount: new Set([...configuredModels, ...directory.map(([id]) => id), ...[row.default_model].filter(Boolean)]).size,
    builtin: false, ...(row.legacy_slot ? { legacySlot: row.legacy_slot } : {}),
  };
}

export function listSavedConnections(userId: string): AiConnection[] {
  for (const slot of BYOK_PROVIDERS) migrateSlot(userId, slot);
  return queryAll<ConnectionRow>('SELECT * FROM ai_connections WHERE user_id=? ORDER BY sort_order,id', [userId]).map(publicConnection);
}

function configObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AiConnectionError('服务配置格式不正确');
  return value as Record<string, unknown>;
}

export async function saveAiConnection(userId: string, input: unknown, id?: string, legacySlot?: ByokProvider) {
  const body = configObject(input);
  if (legacySlot) {
    migrateSlot(userId, legacySlot);
    id = legacyConnectionId(userId, legacySlot);
  }
  const prior = id ? (legacySlot ? lookup(userId, id) : readConnection(userId, id)) : undefined;
  const provider = prior?.provider_type ?? legacySlot ?? body.providerType;
  if (!isApiProvider(provider) || body.providerType !== undefined && body.providerType !== provider) throw new AiConnectionError('请选择有效的 API 服务商');
  const previousKey = prior && keyFor(prior);
  const submitted = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const key = submitted || previousKey;
  if (!key || !/^[\x21-\x7e]{8,4096}$/.test(key)) throw new AiConnectionError('请输入有效的 API Key');
  const baseUrl = normalizeByokBaseUrl(body.baseUrl ?? prior?.base_url ?? defaultAiEndpoint(provider));
  if (prior && prior.base_url !== baseUrl && !submitted) {
    throw new AiConnectionError('更换 Base URL 时请重新输入该地址的 API Key');
  }
  const name = typeof body.name === 'string' ? body.name.trim() : prior?.name ?? AI_PROVIDER_NAMES[provider];
  if (!name || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)) throw new AiConnectionError('服务名称无效');
  const models: unknown = body.models ?? (prior ? JSON.parse(prior.configured_models_json) : []);
  if (!Array.isArray(models) || models.length > 40 || !models.every(isModelId)) throw new AiConnectionError('模型列表无效，最多支持 40 个模型 ID');
  const defaultModel = body.defaultModel ?? prior?.default_model ?? models[0] ?? '';
  if (defaultModel !== '' && !isModelId(defaultModel)) throw new AiConnectionError('默认模型 ID 无效');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new AiConnectionError('连接状态无效');
  if ([decodeURIComponent(baseUrl), name, ...models, defaultModel].some(value => value.includes(key) || !!previousKey && value.includes(previousKey))) {
    throw new AiConnectionError('请只在 API Key 字段填写凭据');
  }
  if (!prior || prior.base_url !== baseUrl || submitted) await validateByokEndpoint(baseUrl);
  const connectionId = id || randomUUID();
  const live = lookup(userId, connectionId);
  if (JSON.stringify(live) !== JSON.stringify(prior)) throw new AiConnectionError('连接已更新，请刷新后重试', 409);
  if (!queryOne('SELECT 1 FROM users WHERE id=? AND disabled=0', [userId])) throw new AiConnectionError('账号不可用', 403);
  const sameCredential = prior && prior.base_url === baseUrl && previousKey === key;
  const version = sameCredential ? prior.credential_version : randomUUID();
  const directory = sameCredential ? JSON.parse(prior.directory_models_json) : [];
  if (!sameCredential) {
    // Keep the committed version readable if the process stops before the database write.
    saveSecret('ai-conn', vaultOwner(userId, connectionId), {
      current: { key, version },
      previous: previousKey && prior ? { key: previousKey, version: prior.credential_version } : undefined,
    } satisfies SealedConnection);
  }
  writeConnection(userId, connectionId, provider, name, baseUrl, body.enabled === undefined ? prior?.enabled !== 0 : body.enabled,
    [...new Set(models)], defaultModel, directory, version, prior?.legacy_slot ?? legacySlot ?? null);
  return publicConnection(readConnection(userId, connectionId));
}

export function updateConnectionDirectory(userId: string, id: string, version: string, models: [string, string][]) {
  const current = readConnection(userId, id);
  if (!current.enabled || current.credential_version !== version) throw new AiConnectionError('连接已变化，请重新读取', 409);
  run('UPDATE ai_connections SET directory_models_json=?,updated_at=? WHERE user_id=? AND id=?',
    [JSON.stringify(models), new Date().toISOString(), userId, id]);
}

export function storedAiRouting(userId: string): AiRouting | undefined {
  const json = queryOne<{ ai_routing: string | null }>('SELECT ai_routing FROM orbit_preferences WHERE user_id=?', [userId])?.ai_routing;
  return json ? JSON.parse(json) as AiRouting : undefined;
}

export function storeAiRouting(userId: string, routing: AiRouting) {
  run('INSERT INTO orbit_preferences(user_id,ai_routing) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET ai_routing=excluded.ai_routing',
    [userId, JSON.stringify(routing)]);
}

export function deleteAiConnection(userId: string, id: string, routing = storedAiRouting(userId)) {
  const row = readConnection(userId, id);
  const cleared: string[] = [];
  if (routing?.default?.connectionId === id) { routing.default = null; cleared.push('default'); }
  for (const [feature, target] of Object.entries(routing?.overrides || {})) {
    if (target.connectionId === id) {
      delete routing!.overrides[feature as keyof AiRouting['overrides']];
      cleared.push(feature);
    }
  }
  const owner = vaultOwner(userId, id);
  const sealed = readKey(userId, id);
  const slot = row.legacy_slot;
  const legacy = slot ? legacyCredential(userId, slot) : undefined;
  // Keep the database row available for retry until both deletions succeed.
  let removedKey = false, removedLegacy = false;
  try {
    removeSecret('ai-conn', owner);
    removedKey = true;
    if (slot) {
      removeSecret('byok-' + slot, userId);
      removedLegacy = true;
    }
    withPersistenceTransaction(() => {
      run('DELETE FROM ai_model_pricing WHERE user_id=? AND connection_id=?', [userId, id]);
      run('DELETE FROM ai_connections WHERE user_id=? AND id=?', [userId, id]);
      if (routing && cleared.length) storeAiRouting(userId, routing);
    });
  } catch (error) {
    if (removedKey && sealed) saveSecret('ai-conn', owner, sealed);
    if (removedLegacy && slot && legacy) saveSecret('byok-' + slot, userId, legacy);
    throw error;
  }
  return { deleted: true, cleared };
}

export function savedAiConnectionCredentialOwners(userId: string): string[] {
  return queryAll<{ id: string }>('SELECT id FROM ai_connections WHERE user_id=?', [userId])
    .map(row => vaultOwner(userId, row.id));
}

export function clearSavedAiConnectionRows(userId: string) {
  run('DELETE FROM ai_connections WHERE user_id=?', [userId]);
  run('DELETE FROM orbit_ai_usage_connections_monthly WHERE user_id=?', [userId]);
  run('DELETE FROM ai_model_pricing WHERE user_id=?', [userId]);
  run('DELETE FROM orbit_ai_usage_events WHERE user_id=?', [userId]);
}
