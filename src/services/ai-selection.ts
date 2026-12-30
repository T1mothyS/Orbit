import { hasFinalJsonStatus, isRecord, JsonBodyError, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import {
  isAiConnectionId, isAiProvider, isByokProvider, parseAiTarget, parseAiSelection, selectableModels,
  type AiConnection, type AiProvider, type AiRoutableFeature, type AiRouting, type AiRoutingSnapshot, type AiSelection, type AiTarget, type ProviderStatus,
} from '../utils/ai-selection';

const connectionsPath = '/api/orbit/ai-connections';
const routingPath = '/api/orbit/ai-routing';
const preferencesPath = '/api/orbit/preferences';
const failure = 'AI 模型暂时不可用';

// Only a verified PUT can produce this action. It never submits the change again.
export class SetupReadPending extends Error {
  constructor(readonly verify: () => Promise<string>) {
    super('配置可能已生效，暂时无法读取。请重新核对，无需再次保存。');
  }
}

function invalid(): never {
  throw new JsonRequestError('AI 连接读取失败，请重试。', 200);
}

// The capability picker also supports older lists without catalogue details.
export type ConnectionOption = Pick<AiConnection, 'id' | 'providerType' | 'name' | 'enabled' | 'connected' | 'builtin' | 'legacySlot'>;
function isConnectionOption(value: unknown): value is ConnectionOption {
  return isRecord(value) && isAiConnectionId(value.id)
    && isAiProvider(value.providerType) && typeof value.name === 'string'
    && typeof value.enabled === 'boolean' && typeof value.connected === 'boolean'
    && typeof value.builtin === 'boolean'
    && (value.legacySlot === undefined || isByokProvider(value.legacySlot) && value.legacySlot === value.providerType);
}

function hasCatalogFields(value: ConnectionOption & Partial<AiConnection>): value is AiConnection {
  return typeof value.defaultModel === 'string'
    && typeof value.baseUrl === 'string' && typeof value.modelCount === 'number'
    && Array.isArray(value.configuredModels) && value.configuredModels.every(id => typeof id === 'string');
}

function connectionOptions({ connections }: Record<string, unknown>) {
  if (!Array.isArray(connections) || !connections.every(isConnectionOption)
    || new Set(connections.map(c => c.id)).size !== connections.length) invalid();
  return connections;
}

function readConnections(data: Record<string, unknown>) {
  const connections = connectionOptions(data);
  if (!connections.every(hasCatalogFields)) invalid();
  return connections;
}

function blockedSlots(value: unknown) {
  if (value === undefined) return new Set<string>();
  if (!Array.isArray(value) || value.some(slot => typeof slot !== 'string' || !slot.trim())) invalid();
  const slots = new Set<string>(value);
  if (slots.size !== value.length) invalid();
  return slots;
}

function readRouting(data: Record<string, unknown>): AiRoutingSnapshot {
  if (typeof data.configured !== 'boolean' || !isRecord(data.overrides)
    || (data.revision !== undefined && (typeof data.revision !== 'string' || !data.revision.trim()))) invalid();
  const blocked = blockedSlots(data.unavailable);
  if ((blocked.has('default') && data.default !== null)
    || Object.keys(data.overrides).some(key => blocked.has(key))) invalid();
  try {
    if (data.default !== null) parseAiTarget(data.default);
    for (const target of Object.values(data.overrides)) parseAiTarget(target);
  } catch { invalid(); }
  // Preserve the complete overrides when saving a new default.
  return data as unknown as AiRoutingSnapshot;
}

function isProvider(value: unknown): value is ProviderStatus {
  return isRecord(value) && isAiProvider(value.id) && typeof value.connected === 'boolean'
    && (value.name === undefined || typeof value.name === 'string');
}

function matchesTarget(value: unknown, target: AiTarget) {
  return isRecord(value) && value.connectionId === target.connectionId && value.modelId === target.modelId;
}

function checkSavedRouting(result: Record<string, unknown> | AiRoutingSnapshot, next: AiRouting, expected: Set<string>) {
  const saved = result.overrides;
  const blocked = blockedSlots(result.unavailable);
  const sameDefault = next.default ? matchesTarget(result.default, next.default) : result.default === null;
  if (!sameDefault || !isRecord(saved) || Object.keys(saved).length !== Object.keys(next.overrides).length
    || Object.entries(next.overrides).some(([key, value]) => !matchesTarget(saved[key], value))
    || blocked.size !== expected.size || [...expected].some(slot => !blocked.has(slot))) {
    throw new JsonRequestError('无法确认模型路由已保存，请刷新后核对。', 200);
  }
}

export function hasUnifiedRouting(value: { routing: AiRoutingSnapshot | null; connections: AiConnection[] | null } | null) {
  // Only Home can have an override projected from legacy preferences.
  return Boolean(value?.routing?.configured || value?.routing?.unavailable?.length ||
    Object.keys(value?.routing?.overrides ?? {}).some(key => key !== 'home') ||
    value?.connections?.some(item => !item.builtin && !item.legacySlot));
}

function checkSlot(provider: AiProvider, connections: AiConnection[]) {
  const slots = connections.filter(item => item.providerType === provider &&
    (item.builtin ? item.id === provider : item.legacySlot === provider));
  if (slots.length !== 1 || !slots[0].enabled || !slots[0].connected) {
    throw new JsonRequestError('模型连接已变化，请重新读取。', 409);
  }
}

export function selectionApi(fetcher: JsonFetcher) {
  async function json(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' = 'GET', body?: Record<string, unknown>,
    signal = AbortSignal.timeout(20_000)) {
    const { data, status } = await requestJson(path, {
      fetcher, method, body, signal, fallback: failure,
    });
    if (data.error || data.success === false || (path === routingPath && !hasFinalJsonStatus(data, status))) {
      const message = typeof data.error === 'string' ? data.error.trim() : '';
      throw new JsonRequestError(message || failure, status);
    }
    return data;
  }

  async function optional<T>(path: string, decode: (data: Record<string, unknown>) => T) {
    try { return decode(await json(path)); }
    catch (error) {
      if (error instanceof JsonRequestError && [404, 405, 501].includes(error.status)) return null;
      if (error instanceof JsonBodyError && error.status === 200 && error.mediaType === 'text/html') return null;
      throw error;
    }
  }

  async function readPair() {
    // Only absence becomes a value. A genuine error on either leg must win in
    // both response orders, even if the other endpoint is an older SPA route.
    const [connections, routing] = await Promise.all([
      optional(connectionsPath, readConnections), optional(routingPath, readRouting),
    ]);
    fetcher.assertCurrent?.();
    // Do not hide evidence of a modern-only setup behind a missing peer.
    if ((!connections || !routing) && hasUnifiedRouting({ connections, routing })) {
      throw new JsonRequestError('模型路由信息不完整，请重新读取。', 409);
    }
    return { connections, routing };
  }

  async function sources() {
    const { connections, routing } = await readPair();
    return connections && routing ? { connections, routing } : null;
  }

  async function providers() {
    const { providers } = await json('/api/orbit/providers');
    if (!Array.isArray(providers) || !providers.every(isProvider)
      || new Set(providers.map(item => item.id)).size !== providers.length) invalid();
    return providers;
  }

  async function catalog(path: string, signal?: AbortSignal) {
    const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : undefined;
    const { models } = await json(path, 'GET', undefined, stop);
    if (!Array.isArray(models)) invalid();
    return selectableModels(models);
  }

  async function probe(connectionId: string, model: string, capability: 'images' | 'tools') {
    const { verified } = await json('/api/orbit/providers/probe', 'POST', { connectionId, model, capability },
      AbortSignal.timeout(65_000));
    if (verified !== true) invalid();
  }

  async function legacy() {
    const [list, preferences] = await Promise.all([providers(), json(preferencesPath)]);
    fetcher.assertCurrent?.();
    // A partial 200 response must never reset another provider's remembered model.
    if (!Object.hasOwn(preferences, 'aiSelection')) invalid();
    const saved = preferences.aiSelection === null ? null : parseAiSelection(preferences.aiSelection);
    return { providers: list, saved };
  }

  async function saveRouting(routing: AiRoutingSnapshot, changed: 'default' | AiRoutableFeature, next: AiRouting) {
    const followDefault = changed !== 'default' && !next.overrides[changed] && routing.unavailable?.includes(changed)
      ? changed : undefined;
    if (followDefault && !routing.revision) throw new JsonRequestError('请刷新后再选择跟随默认模型。', 409);
    const result = await json(routingPath, 'PUT', { ...next, expectedRevision: routing.revision, followDefault });
    // Both generations return the updated route. Only GET supplies configured
    // and revision. A receipt must cover the entire snapshot, including blocks.
    const expected = blockedSlots(routing.unavailable);
    expected.delete(changed);
    checkSavedRouting(result, next, expected);
    return { ...next, unavailable: routing.unavailable?.filter(slot => slot !== changed) };
  }

  async function setupSnapshot() {
    const value = readRouting(await json(routingPath, 'GET', undefined, AbortSignal.timeout(15_000)));
    if (!value.revision) invalid();
    // Automatic mode only projects the existing default and an optional Home choice.
    if (!value.configured && (value.unavailable?.length || Object.keys(value.overrides).some(key => key !== 'home'))) invalid();
    return value;
  }

  // Setup replaces a full snapshot. Verify the write itself as well as the
  // effective mode after reopening. An explicit empty default differs from automatic selection.
  async function saveSetup(next: AiRoutingSnapshot, expectedRevision: string) {
    if (!expectedRevision.trim() || (!next.configured && !next.revision?.trim())) invalid();
    const route = { default: next.default, overrides: next.overrides };
    const body = next.configured ? { ...route, expectedRevision }
      : { undoSetup: { ...route, revision: next.revision }, expectedRevision };
    const expected = blockedSlots(next.unavailable);
    const receipt = await json(routingPath, 'PUT', body);
    checkSavedRouting(receipt, next, expected);
    if (receipt.configured !== undefined && receipt.configured !== next.configured) invalid();
    if (receipt.revision !== undefined && (typeof receipt.revision !== 'string' || !receipt.revision.trim())) invalid();
    async function verify(): Promise<string> {
      let actual: AiRoutingSnapshot;
      try { actual = await setupSnapshot(); }
      catch (cause) {
        if ((cause instanceof JsonRequestError && (cause.kind === 'network' || cause.kind === 'unavailable'))
          || (cause instanceof Error && cause.name === 'TimeoutError')) throw new SetupReadPending(verify);
        throw cause;
      }
      checkSavedRouting(actual, next, expected);
      if (actual.configured !== next.configured || !actual.revision
        || (!next.configured && actual.revision !== next.revision)
        || (receipt.revision !== undefined && receipt.revision !== actual.revision)) invalid();
      return actual.revision;
    }
    return verify();
  }

  async function saveDefault(target: AiTarget, routing: AiRoutingSnapshot) {
    await saveRouting(routing, 'default', { default: target, overrides: routing.overrides });
  }

  async function saveFeature(feature: AiRoutableFeature, target: AiTarget | null, routing: AiRoutingSnapshot) {
    const overrides = { ...routing.overrides };
    if (target) overrides[feature] = target;
    else delete overrides[feature];
    return saveRouting(routing, feature, { default: routing.default, overrides });
  }

  async function prepareLegacyDefault(target: AiTarget): Promise<AiSelection> {
    // A picker can stay open across a server upgrade or a separate preference edit.
    const { connections, routing } = await readPair();
    if (connections && routing) throw new JsonRequestError('模型设置已更新，请重新读取。', 409);
    const { providers, saved } = await legacy();
    const provider = target.connectionId;
    if (!isAiProvider(provider) || !providers.some(item => item.id === provider && item.connected)) {
      throw new JsonRequestError('模型连接已变化，请重新读取。', 409);
    }
    if (connections) checkSlot(provider, connections);
    return { provider, models: { ...saved?.models, [provider]: target.modelId } };
  }

  async function checkHomeSelection(provider?: AiProvider) {
    const pair = await readPair();
    if (hasUnifiedRouting(pair)) throw new JsonRequestError('模型路由已更改，请刷新后核对。', 409);
    if (!provider) return;
    if (pair.connections) return checkSlot(provider, pair.connections);
    if (!(await providers()).some(item => item.id === provider && item.connected)) {
      throw new JsonRequestError('模型连接已变化，请重新读取。', 409);
    }
  }

  async function saveLegacy(value: AiSelection) {
    if ((await json(preferencesPath, 'PATCH', { aiSelection: value })).success !== true) invalid();
  }

  return {
    json, sources, legacy, providers, catalog, probe, setupSnapshot, saveDefault, saveFeature, saveSetup, prepareLegacyDefault, saveLegacy, checkHomeSelection,
    options: async () => connectionOptions(await json(connectionsPath)),
    routing: async () => readRouting(await json(routingPath)),
    connections: async () => readConnections(await json(connectionsPath)),
  };
}
// This picker consumes existing sources and routes. It never writes either one.
export async function readSourceOptions(fetcher: JsonFetcher, owner: AbortSignal) {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(20_000)]);
  async function get(path: string) {
    const { data, status } = await requestJson(path, { fetcher, signal, fallback: '暂时无法读取模型来源。' });
    if (!hasFinalJsonStatus(data, status)) invalid();
    return data;
  }
  const [connections, routing] = await Promise.all([get(connectionsPath), get(routingPath)]);
  fetcher.assertCurrent?.();
  return { connections: connectionOptions(connections).filter(row => row.enabled && row.connected), routing: readRouting(routing) };
}
