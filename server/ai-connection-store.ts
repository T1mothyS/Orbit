import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  AI_PROVIDER_NAMES, BYOK_PROVIDERS, isApiProvider, isModelId,
  type AiConnection, type ApiProvider, type ByokProvider,
} from '../src/utils/ai-selection.js';
import { defaultAiEndpoint } from './ai-provider-catalog.js';
import { normalizeByokBaseUrl, validateByokEndpoint } from './ai-byok-transport.js';
import { queryAll, queryOne, run } from './database/connection.js';
import { withPersistenceTransaction } from './persistence.js';
import { loadSecret, vaultFileDigest } from './orbit-credential-vault.js';
import {
  AiConnectionError, credentialOwners, finishConnectionChange, legacyConnectionId,
  replaceConnectionKey, retireConnectionKey, vaultOwner,
} from './ai-connection-change.js';

import { clearRoutingReferences, pruneMisplacedModels } from './ai-routing-store.js';
import { accountModelFilter, assertAccountModelsSafe, containsModelCredential } from './ai-credential-source.js';
import { filterDirectory, filteredModels } from './ai-model-catalog.js';

export { AiConnectionError, legacyConnectionId };
export { storedAiRouting, storeAiRouting } from './ai-routing-store.js';

export interface ConnectionCredential {
  key: string; version: string; baseUrl: string; name: string;
  models: string[]; defaultModel: string; directory?: [string, string][];
}
type KeyVersion = Pick<ConnectionCredential, 'key' | 'version'>;
interface SealedConnection { current: KeyVersion; previous?: KeyVersion }
interface ConnectionRow {
  id: string; user_id: string; provider_type: ApiProvider; name: string; base_url: string; enabled: number;
  configured_models_json: string; directory_models_json: string; default_model: string;
  credential_version: string; legacy_slot: ByokProvider | null; sort_order: number; vault_transition: string | null;
}

const readKey = (userId: string, id: string) => loadSecret<SealedConnection>('ai-conn', vaultOwner(userId, id));
const legacyCredential = (userId: string, slot: ByokProvider) => loadSecret<ConnectionCredential>('byok-' + slot, userId);
function lookup(userId: string, id: string) {
  const current = () => queryOne<ConnectionRow>('SELECT * FROM ai_connections WHERE user_id=? AND id=?', [userId, id]);
  const row = current();
  if (row && row.vault_transition !== null) {
    finishConnectionChange(row);
    return current();
  }
  return row;
}

function writeConnection(userId: string, id: string, type: ApiProvider, name: string, baseUrl: string, enabled: boolean,
  models: string[], defaultModel: string, directory: [string, string][], version: string, slot: ByokProvider | null) {
  const now = new Date().toISOString();
  const result = run(`INSERT INTO ai_connections
    (id,user_id,provider_type,name,base_url,enabled,configured_models_json,directory_models_json,default_model,credential_version,legacy_slot,sort_order,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(sort_order),0)+1 FROM ai_connections WHERE user_id=?),?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,base_url=excluded.base_url,enabled=excluded.enabled,
    configured_models_json=excluded.configured_models_json,directory_models_json=excluded.directory_models_json,
    default_model=excluded.default_model,credential_version=excluded.credential_version,updated_at=excluded.updated_at
    WHERE ai_connections.user_id=excluded.user_id`,
  [id,userId,type,name,baseUrl,enabled ? 1 : 0,JSON.stringify(models),JSON.stringify(directory),defaultModel,version,slot,userId,now,now]);
  if (result.changes !== 1) throw new AiConnectionError('连接已更新，请刷新后重试', 409);
}

function legacyAddress(legacy: ConnectionCredential): string {
  try {
    const normalized = normalizeByokBaseUrl(legacy.baseUrl);
    return legacy.key && !legacy.baseUrl.includes(legacy.key) && !normalized.includes(legacy.key) &&
      !decodeURIComponent(normalized).includes(legacy.key) ? normalized : '';
  } catch { return ''; }
}

function completeLegacy(legacy: ConnectionCredential) {
  return typeof legacy.key === 'string' && !!legacy.key && typeof legacy.version === 'string' && !!legacy.version &&
    typeof legacy.name === 'string' && typeof legacy.baseUrl === 'string' && typeof legacy.defaultModel === 'string' &&
    Array.isArray(legacy.models) && legacy.models.every(model => typeof model === 'string') &&
    (legacy.directory == null || Array.isArray(legacy.directory) && legacy.directory.every(entry =>
      Array.isArray(entry) && entry.length === 2 && entry.every(item => typeof item === 'string')));
}

function legacyDisplayFields(legacy: ConnectionCredential) {
  return [legacy.name, legacy.defaultModel, ...legacy.models, ...(legacy.directory || []).flat()];
}

function migrateSlot(userId: string, slot: ByokProvider, sensitive = accountModelFilter(userId)) {
  const id = legacyConnectionId(userId, slot);
  const row = lookup(userId, id);
  // A legacy slot may initialize an absent row. It cannot supersede a
  // committed endpoint, even when that endpoint's own vault file is missing.
  if (row) return row;
  const legacy = legacyCredential(userId, slot);
  if (!legacy) return undefined;
  if (!completeLegacy(legacy)) throw new AiConnectionError('旧连接信息不完整，请检查配套备份', 503);
  const baseUrl = legacyAddress(legacy);
  const safeModel = (value: unknown): value is string => isModelId(value) && !sensitive(value);
  const directory = filterDirectory(legacy.directory || [], sensitive);
  // The legacy vault remains a read-compatible fallback while the connection has no new key.
  const name = legacy.name.includes(legacy.key) || sensitive(legacy.name) ? AI_PROVIDER_NAMES[slot] : legacy.name;
  withPersistenceTransaction(() => writeConnection(userId, id, slot, name,
    baseUrl, !!baseUrl, legacy.models.filter(safeModel),
    safeModel(legacy.defaultModel) ? legacy.defaultModel : '', directory, legacy.version, slot));
  return lookup(userId, id);
}
// An encrypted legacy slot may have never been listed. If and only if its
// eventual projection would reintroduce a known value, create the filtered
// projection now. Never replace or delete the original vault file here.
export function protectDormantSlots(userId: string, matches: (model: string) => boolean, incoming: string[]) {
  for (const slot of BYOK_PROVIDERS) {
    const id = legacyConnectionId(userId, slot);
    if (queryOne('SELECT id FROM ai_connections WHERE user_id=? AND id=?', [userId, id])) continue;
    const legacy = legacyCredential(userId, slot);
    // Incomplete records cannot be projected by migrateSlot. Leave their
    // encrypted bytes for recovery without preventing an unrelated revocation.
    if (!legacy || !completeLegacy(legacy)) continue;
    if (legacyDisplayFields(legacy).some(matches)) {
      migrateSlot(userId, slot, accountModelFilter(userId, incoming));
    }
  }
}

// The prior reader may import an existing vault entry on its first GET.
// Check that path without triggering a write, even when no row exists yet.
export function unsafeDormantSlots(userId: string): number {
  const sensitive = accountModelFilter(userId);
  let unsafe = 0;
  for (const slot of BYOK_PROVIDERS) {
    const id = legacyConnectionId(userId, slot);
    if (queryOne('SELECT id FROM ai_connections WHERE user_id=? AND id=?', [userId, id])) continue;
    try {
      const legacy = legacyCredential(userId, slot);
      if (legacy && (!completeLegacy(legacy) || !legacyAddress(legacy) || legacy.name.includes(legacy.key) ||
          legacyDisplayFields(legacy).some(sensitive))) unsafe++;
    } catch { unsafe++; }
  }
  return unsafe;
}

export function prepareModelRetirement(userId: string, incoming: string[] = []) {
  protectDormantSlots(userId, accountModelFilter(userId, incoming), incoming);
  pruneMisplacedModels(userId, incoming);
}

export function getLegacyConnection(userId: string, slot: ByokProvider) {
  const row = migrateSlot(userId, slot);
  return row && publicConnection(row);
}

export function readConnection(userId: string, id: string): ConnectionRow {
  let row = lookup(userId, id);
  if (!row && id.startsWith('legacy-')) {
    const slot = BYOK_PROVIDERS.find(provider => legacyConnectionId(userId, provider) === id);
    if (slot) row = migrateSlot(userId, slot);
  }
  if (!row) throw new AiConnectionError('AI 连接不存在或已删除', 404);
  return row;
}

function credentialState(row: ConnectionRow) {
  const sealed = readKey(row.user_id, row.id);
  const legacy = row.legacy_slot ? legacyCredential(row.user_id, row.legacy_slot) : undefined;
  const known = [sealed?.current?.key, sealed?.previous?.key, legacy?.key].filter((key): key is string => !!key);
  // Older versions only checked the decoded URL. Never return a literal
  // credential in a saved URL, including after a restart or legacy import.
  let baseUrl = row.base_url;
  try {
    const decoded = decodeURIComponent(baseUrl);
    if (known.some(key => baseUrl.includes(key) || decoded.includes(key))) baseUrl = '';
  } catch { baseUrl = ''; }
  const stored = [sealed?.current, sealed?.previous].find(entry => entry?.version === row.credential_version);
  const fallback = !sealed && legacy?.version === row.credential_version && legacyAddress(legacy) === baseUrl ? legacy.key : undefined;
  // A blocked endpoint must never be used for dispatch. Keep the prior
  // matching generation available only for the sealed replacement protocol.
  const versionKey = stored?.key ?? (!sealed && legacy?.version === row.credential_version ? legacy.key : undefined);
  return { baseUrl, key: baseUrl ? stored?.key ?? fallback : undefined, known, versionKey };
}
const keyFor = (row: ConnectionRow) => credentialState(row).key;

function checkExistingKey(row: ConnectionRow) {
  const owner = vaultOwner(row.user_id, row.id);
  const digest = vaultFileDigest('ai-conn', owner);
  if (digest !== null) {
    const sealed = readKey(row.user_id, row.id);
    if (![sealed?.current, sealed?.previous].some(entry => entry?.version === row.credential_version && entry.key)) {
      throw new AiConnectionError('无法核实当前凭据版本，请检查连接', 503);
    }
  }
  return digest;
}

function checkLegacyForRemoval(row: ConnectionRow, modern: string | null) {
  if (!row.legacy_slot) return;
  const scope = 'byok-' + row.legacy_slot;
  if (vaultFileDigest(scope, row.user_id) === null) return;
  const legacy = legacyCredential(row.user_id, row.legacy_slot);
  if (!legacy || !modern && legacy.version !== row.credential_version) {
    throw new AiConnectionError('旧连接的凭据版本已变化，请核对后重试', 503);
  }
}

/** Read-only, for checking a paired restore before handing it to the previous reader.
 * No lazy imports or transition cleanup, and no identifiers in the result. */
export function inspectConnectionRollback() {
  const rows = queryAll<ConnectionRow>('SELECT * FROM ai_connections');
  let pending = 0, unmatched = 0;
  for (const row of rows) {
    if (row.vault_transition !== null) {
      pending++;
      continue;
    }
    try {
      const modern = checkExistingKey(row);
      checkLegacyForRemoval(row, modern);
      const legacyOnly = !modern && row.legacy_slot;
      if (!keyFor(row) || filteredModels(row, accountModelFilter(row.user_id)).masked ||
          (legacyOnly && legacyCredential(row.user_id, legacyOnly)?.baseUrl !== row.base_url)) unmatched++;
    } catch { unmatched++; }
  }
  return { total: rows.length, pending, unmatched, compatible: pending === 0 && unmatched === 0 };
}

export function assertConnectionModelSafe(userId: string, id: string, modelId: string): void {
  readConnection(userId, id);
  assertAccountModelsSafe(userId, [modelId]);
}

export function connectionCredential(userId: string, id: string) {
  const row = readConnection(userId, id);
  if (!row.enabled) throw new AiConnectionError('所选 AI 连接已停用，请在设置中启用或更换连接', 409);
  const key = keyFor(row);
  if (!key) throw new AiConnectionError('所选 AI 连接缺少凭据，请在设置中更新 API Key', 401);
  return {
    key, version: row.credential_version, name: row.name, baseUrl: row.base_url,
    ...filteredModels(row, accountModelFilter(userId)),
  };
}

function publicConnection(row: ConnectionRow, sensitive = accountModelFilter(row.user_id)): AiConnection {
  const { models: configuredModels, defaultModel, directory } = filteredModels(row, sensitive);
  const { baseUrl, key } = credentialState(row);
  return {
    id: row.id, providerType: row.provider_type, name: row.name, baseUrl,
    enabled: !!baseUrl && row.enabled === 1, connected: !!key, configuredModels, defaultModel,
    modelCount: new Set([...configuredModels, ...directory.map(([id]) => id), ...[defaultModel].filter(Boolean)]).size,
    builtin: false, ...(row.legacy_slot ? { legacySlot: row.legacy_slot } : {}),
  };
}

export function listSavedConnections(userId: string): AiConnection[] {
  for (const row of queryAll<ConnectionRow>('SELECT * FROM ai_connections WHERE user_id=? AND vault_transition IS NOT NULL', [userId])) {
    finishConnectionChange(row);
  }
  for (const slot of BYOK_PROVIDERS) migrateSlot(userId, slot);
  const sensitive = accountModelFilter(userId);
  return queryAll<ConnectionRow>('SELECT * FROM ai_connections WHERE user_id=? ORDER BY sort_order,id', [userId])
    .map(row => publicConnection(row, sensitive));
}

function configObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AiConnectionError('服务配置格式不正确');
  return value as Record<string, unknown>;
}

export async function saveAiConnection(userId: string, input: unknown, id?: string, legacySlot?: ByokProvider) {
  const body = configObject(input);
  const accountVersion = () => queryOne<{ version: string }>(
    "SELECT COALESCE(auth_version,0) || ':' || ai_generation AS version FROM users WHERE id=? AND disabled=0", [userId])?.version;
  const account = accountVersion();
  if (account === undefined) throw new AiConnectionError('账号不可用', 403);
  if (legacySlot) {
    migrateSlot(userId, legacySlot);
    id = legacyConnectionId(userId, legacySlot);
  }
  const prior = id ? (legacySlot ? lookup(userId, id) : readConnection(userId, id)) : undefined;
  const provider = prior?.provider_type ?? legacySlot ?? body.providerType;
  if (!isApiProvider(provider) || body.providerType !== undefined && body.providerType !== provider) throw new AiConnectionError('请选择有效的 API 服务商');
  const priorDigest = prior && checkExistingKey(prior);
  const priorState = prior && credentialState(prior);
  const previousKey = priorState?.key;
  const submitted = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const key = submitted || previousKey;
  if (!key || !/^[\x21-\x7e]{8,4096}$/.test(key)) throw new AiConnectionError('请输入有效的 API Key');
  const baseUrl = normalizeByokBaseUrl(body.baseUrl ?? priorState?.baseUrl ?? defaultAiEndpoint(provider));
  if (prior && prior.base_url !== baseUrl && !submitted) {
    throw new AiConnectionError('更换 Base URL 时请重新输入该地址的 API Key');
  }
  const name = typeof body.name === 'string' ? body.name.trim() : prior?.name ?? AI_PROVIDER_NAMES[provider];
  if (!name || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)) throw new AiConnectionError('服务名称无效');
  const priorModels = prior && filteredModels(prior, accountModelFilter(userId));
  const models: unknown = body.models ?? priorModels?.models ?? [];
  if (!Array.isArray(models) || models.length > 40 || !models.every(isModelId)) throw new AiConnectionError('模型列表无效，最多支持 40 个模型 ID');
  const defaultModel = body.defaultModel ?? priorModels?.defaultModel ?? models[0] ?? '';
  if (defaultModel !== '' && !isModelId(defaultModel)) throw new AiConnectionError('默认模型 ID 无效');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new AiConnectionError('连接状态无效');
  let decoded: string;
  try { decoded = decodeURIComponent(baseUrl); }
  catch { throw new AiConnectionError('Base URL 编码无效'); }
  const fields = [baseUrl, decoded, name, ...models, defaultModel];
  if (typeof body.baseUrl === 'string') fields.push(body.baseUrl);
  if (fields.some(value => value.includes(key) || priorState?.known.some(secret => containsModelCredential(value, secret)))) {
    throw new AiConnectionError('请只在 API Key 字段填写凭据');
  }
  if (!prior || prior.base_url !== baseUrl || submitted) await validateByokEndpoint(baseUrl);
  if (accountVersion() !== account) throw new AiConnectionError('账号状态已变化，请重新登录', 403);
  const connectionId = id || randomUUID();
  const live = lookup(userId, connectionId);
  if (!isDeepStrictEqual(live, prior) ||
      live && (checkExistingKey(live) !== priorDigest || !isDeepStrictEqual(credentialState(live), priorState))) {
    throw new AiConnectionError('连接已更新，请刷新后重试', 409);
  }
  assertAccountModelsSafe(userId, [...models, ...(defaultModel ? [defaultModel] : [])]);
  const sameCredential = prior && prior.base_url === baseUrl && previousKey === key;
  const directory = sameCredential && priorModels ? priorModels.directory : [];
  const slot = prior?.legacy_slot ?? legacySlot ?? null;
  const enabled = body.enabled === undefined ? prior?.enabled !== 0 : body.enabled;
  // Re-enabling admits new work. A queue item frozen before a suspension
  // must never regain access just because the key itself did not change.
  const keepVersion = sameCredential && (prior.enabled || !enabled);
  const version = keepVersion ? prior.credential_version : randomUUID();
  const save = (preparing: boolean) => {
    if (!preparing && !sameCredential) prepareModelRetirement(userId, [key, ...(priorState?.known ?? [])]);
    writeConnection(userId, connectionId, provider, name, baseUrl,
      !preparing && enabled, [...new Set(models)], defaultModel, directory, version, slot);
  };
  if (keepVersion) withPersistenceTransaction(() => save(false));
  else replaceConnectionKey({
    user_id: userId, id: connectionId, credential_version: version, legacy_slot: slot,
  }, prior?.credential_version, {
    current: { key, version },
    previous: priorState?.versionKey && prior ? { key: priorState.versionKey, version: prior.credential_version } : undefined,
  } satisfies SealedConnection, save);
  return publicConnection(readConnection(userId, connectionId));
}

export function updateConnectionDirectory(userId: string, id: string, version: string, models: [string, string][]) {
  const current = readConnection(userId, id);
  if (!current.enabled || current.credential_version !== version) throw new AiConnectionError('连接已变化，请重新读取', 409);
  run('UPDATE ai_connections SET directory_models_json=?,updated_at=? WHERE user_id=? AND id=?',
    [JSON.stringify(filterDirectory(models, accountModelFilter(userId))), new Date().toISOString(), userId, id]);
}

export function deleteAiConnection(userId: string, id: string) {
  const row = readConnection(userId, id);
  checkLegacyForRemoval(row, checkExistingKey(row));
  let cleared: string[] = [];
  retireConnectionKey(row, () => {
    prepareModelRetirement(userId);
    run('DELETE FROM ai_model_pricing WHERE user_id=? AND connection_id=?', [userId, id]);
    cleared = clearRoutingReferences(userId, id);
  });
  return { deleted: true, cleared };
}

export function savedAiConnectionCredentialOwners(userId: string): string[] {
  return queryAll<ConnectionRow>('SELECT * FROM ai_connections WHERE user_id=?', [userId]).flatMap(credentialOwners);
}

export function clearSavedAiConnectionRows(userId: string) {
  run('DELETE FROM ai_connections WHERE user_id=?', [userId]);
  run('DELETE FROM orbit_ai_usage_connections_monthly WHERE user_id=?', [userId]);
  run('DELETE FROM ai_model_pricing WHERE user_id=?', [userId]);
  run('DELETE FROM orbit_ai_usage_events WHERE user_id=?', [userId]);
}
