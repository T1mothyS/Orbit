import {
  AI_PROVIDER_NAMES, AI_ROUTABLE_FEATURES, isAiProvider, isApiProvider, isByokProvider, parseAiTarget,
  type AiConnection, type AiProvider, type AiRouting, type AiRoutableFeature, type AiSelection, type AiTarget,
} from '../src/utils/ai-selection.js';
import { defaultModel, getAvailableModels, resolveCodeBuddyCredential } from './ai-credentials.js';
import { getUserById, getUserPreferredModel } from './database/queries/accounts.js';
import { chatGPTModels } from './ai-provider-chatgpt.js';
import { apiConnectionModels, modelInfo } from './ai-provider-byok.js';
import { withVerifiedCapabilities } from './ai-model-capabilities.js';
import { availableProviderVersion, orbitAiProvider } from './ai-provider-registry.js';
import {
  AiConnectionError, connectionCredential, legacyConnectionId, listSavedConnections, readConnection,
  storedAiRouting, storeAiRouting,
} from './ai-connection-store.js';
import { AiExecutionError, aiErrorInfo, providerHttpError, structuredUnsupported } from './ai-execution.js';
import type { ProviderRequest } from './ai-provider-contract.js';
import { getAiSelection, getHomePreferences } from './orbit-store.js';

export type AiFeature = 'chat' | AiRoutableFeature | 'connection_test' | 'capability_probe';
export interface ResolvedAiTarget extends AiTarget { provider: AiProvider; credentialVersion: string }
type InvokeRequest = Omit<ProviderRequest, 'model' | 'connectionId' | 'usageSource' | 'feature'> & {
  feature: AiFeature; target?: AiTarget;
};

export function targetForLegacy(userId: string, provider: AiProvider, modelId: string): AiTarget {
  if (provider === 'anthropic') throw new AiConnectionError('请选择具体的 Anthropic 连接');
  return { connectionId: isByokProvider(provider) ? legacyConnectionId(userId, provider) : provider, modelId };
}

function selectionTarget(userId: string, selection: AiSelection | null) {
  if (!selection || selection.provider === 'anthropic') return null;
  const model = selection.models[selection.provider];
  return model ? targetForLegacy(userId, selection.provider, model) : null;
}

export function getAiRouting(userId: string): AiRouting {
  const stored = storedAiRouting(userId);
  if (stored) return stored;
  const home = selectionTarget(userId, getHomePreferences(userId).selection);
  return { default: selectionTarget(userId, getAiSelection(userId)), overrides: home ? { home } : {} };
}

export function listAiConnections(userId: string): AiConnection[] {
  const builtin = (['workbuddy', 'chatgpt'] as const).map(id => ({
    id, providerType: id, name: AI_PROVIDER_NAMES[id], baseUrl: '', enabled: true,
    connected: !!availableProviderVersion(userId, id), builtin: true, modelCount: 0,
    defaultModel: id === 'workbuddy' ? getUserPreferredModel(userId, defaultModel) : '',
    configuredModels: [],
  }));
  return [...builtin, ...listSavedConnections(userId)];
}

export function connectionProvider(userId: string, connectionId: string): AiProvider {
  return connectionId === 'workbuddy' || connectionId === 'chatgpt' ? connectionId : readConnection(userId, connectionId).provider_type;
}

export function connectionVersion(userId: string, connectionId: string) {
  const provider = connectionProvider(userId, connectionId);
  return isApiProvider(provider) ? connectionCredential(userId, connectionId).version : availableProviderVersion(userId, provider);
}

export function pickAiTarget(userId: string, feature: AiFeature, explicit?: AiTarget): AiTarget {
  const routing = explicit ? undefined : getAiRouting(userId);
  return parseAiTarget(explicit || routing?.overrides[feature as AiRoutableFeature] || routing?.default ||
    { connectionId: 'workbuddy', modelId: getUserPreferredModel(userId, defaultModel) });
}

export function resolveAiTarget(userId: string, feature: AiFeature, explicit?: AiTarget): ResolvedAiTarget {
  const account = getUserById(userId);
  if (!account || account.disabled) throw new AiConnectionError('账号已停用或不可用', 403);
  const target = pickAiTarget(userId, feature, explicit);
  const provider = connectionProvider(userId, target.connectionId);
  let credentialVersion: string | undefined;
  if (isApiProvider(provider)) {
    const saved = connectionCredential(userId, target.connectionId);
    if (target.modelId.includes(saved.key)) throw new AiConnectionError('请只在 API Key 字段填写凭据');
    credentialVersion = saved.version;
  } else {
    const credential = provider === 'workbuddy' ? resolveCodeBuddyCredential(userId) : undefined;
    if (credential && target.modelId.includes(credential.api_key)) throw new AiConnectionError('请只在 API Key 字段填写凭据');
    credentialVersion = availableProviderVersion(userId, provider);
  }
  if (!credentialVersion) throw new AiConnectionError('请先连接 ' + AI_PROVIDER_NAMES[provider], 401);
  return { ...target, provider, credentialVersion };
}

export function saveAiRouting(userId: string, value: unknown): AiRouting {
  const input = value as Partial<AiRouting> | null;
  if (!input || !Object.hasOwn(input, 'default') || !input.overrides || typeof input.overrides !== 'object' || Array.isArray(input.overrides))
    throw new AiConnectionError('AI 路由配置格式不正确');
  const validate = (raw: unknown) => {
    const target = parseAiTarget(raw);
    resolveAiTarget(userId, 'chat', target);
    return target;
  };
  const overrides: AiRouting['overrides'] = {};
  const prior = storedAiRouting(userId);
  for (const [feature, target] of Object.entries(input.overrides)) {
    if (!AI_ROUTABLE_FEATURES.some(name => name === feature)) throw new AiConnectionError('未知 AI 功能');
    const key = feature as AiRoutableFeature;
    overrides[key] = sameTarget(target, prior?.overrides[key]) ? parseAiTarget(target) : validate(target);
  }
  const routing = { default: input.default == null ? null : sameTarget(input.default, prior?.default) ?
    parseAiTarget(input.default) : validate(input.default), overrides };
  storeAiRouting(userId, routing);
  return routing;
}

function sameTarget(first: AiTarget | undefined | null, second: AiTarget | undefined | null) {
  return !!first && !!second && first.connectionId === second.connectionId && first.modelId === second.modelId;
}

export function updateLegacyRouting(userId: string, feature: 'chat' | 'home', selection: AiSelection | null) {
  const routing = storedAiRouting(userId);
  if (!routing) return;
  const target = selectionTarget(userId, selection);
  if (feature === 'chat') routing.default = target;
  else if (target) routing.overrides.home = target;
  else delete routing.overrides.home;
  storeAiRouting(userId, routing);
}

export function legacySelectionForTarget(userId: string, target: AiTarget | null, previous: AiSelection | null): AiSelection | null {
  if (!target) return null;
  const provider = connectionProvider(userId, target.connectionId);
  if (!isAiProvider(provider)) return previous;
  if (isApiProvider(provider) && readConnection(userId, target.connectionId).legacy_slot !== provider) return previous;
  return { provider, models: { ...previous?.models, [provider]: target.modelId } };
}

export async function connectionModels(userId: string, connectionId: string, refresh = false, signal?: AbortSignal) {
  const provider = connectionProvider(userId, connectionId);
  if (provider === 'chatgpt') return chatGPTModels(userId);
  if (provider === 'workbuddy') {
    const saved = resolveCodeBuddyCredential(userId);
    if (!saved) throw new AiConnectionError('请先连接 WorkBuddy', 401);
    return (await getAvailableModels(userId, saved, refresh)).map(item => item.orbit);
  }
  return apiConnectionModels(userId, connectionId, provider, refresh, signal);
}

export function targetSupportsImages(userId: string, target: ResolvedAiTarget) {
  if (!isApiProvider(target.provider)) return undefined;
  return withVerifiedCapabilities(userId, { ...modelInfo(target.provider, target.modelId, target.modelId), connectionId: target.connectionId },
    target.credentialVersion).capabilities.images.supported === true;
}

export async function invokeAi({ feature, target, ...request }: InvokeRequest): Promise<string> {
  let scrub = (text: string) => text;
  try {
    request.controller?.signal.throwIfAborted();
    const resolved = resolveAiTarget(request.userId, feature, target);
    const connection = isApiProvider(resolved.provider) ? connectionCredential(request.userId, resolved.connectionId) : undefined;
    const key = resolved.provider === 'workbuddy' ? resolveCodeBuddyCredential(request.userId)?.api_key : connection?.key;
    if (key) scrub = text => text.replaceAll(key, '[凭据已隐藏]');
    if (request.credentialVersion && request.credentialVersion !== resolved.credentialVersion) {
      throw new AiExecutionError('AUTH', '模型凭据已变化，请重新发送', 'connection');
    }
    const usageSource = feature === 'chat' ? 'orbit' : feature === 'connection_test' ? 'test' : feature === 'capability_probe' ? 'probe' : feature;
    return scrub(await orbitAiProvider(resolved.provider).generate({
      ...request, feature, usageSource, connectionId: resolved.connectionId,
      connectionName: connection?.name ?? AI_PROVIDER_NAMES[resolved.provider], connectionBaseUrl: connection?.baseUrl ?? '',
      model: resolved.modelId, credentialVersion: resolved.credentialVersion,
    }));
  } catch (error) {
    if (error instanceof AiExecutionError) {
      const upstream = error.diagnostic?.status;
      if (upstream && error.stage === 'transport' && !structuredUnsupported(error)) throw providerHttpError(upstream);
      if (error.stage === 'connection') throw new AiExecutionError(error.code, scrub(error.message), error.stage, upstream ? { status: upstream } : undefined);
      const info = aiErrorInfo(error);
      const clean = structuredUnsupported(error)
        ? new AiExecutionError(error.code, '模型不支持原生结构化输出', 'format', { status: 400, param: 'outputFormat' })
        : new AiExecutionError(error.code, info.message, info.stage, upstream ? { status: upstream } : undefined);
      if (error.partialReply) clean.partialReply = scrub(error.partialReply);
      throw clean;
    }
    if (error instanceof AiConnectionError) {
      throw new AiExecutionError(error.status === 400 ? 'PARAMETER' : 'AUTH', error.message, 'connection');
    }
    const info = aiErrorInfo(request.controller?.signal.aborted ? new Error('取消') : error);
    throw new AiExecutionError(info.code, info.message, info.stage);
  }
}
