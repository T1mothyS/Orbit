import {
  AI_PROVIDER_NAMES, AI_ROUTABLE_FEATURES, chatGPTUse, isApiProvider, parseAiTarget,
  type AiConnection, type AiProvider, type AiRouting, type AiRoutableFeature, type AiTarget,
} from '../src/utils/ai-selection.js';
import { defaultModel, getAvailableModels, resolveCodeBuddyCredential } from './ai-credentials.js';
import { getUserById, getUserPreferredModel } from './database/queries/accounts.js';
import { chatGPTModels } from './ai-provider-chatgpt.js';
import { apiConnectionModels, modelInfo } from './ai-provider-byok.js';
import { withVerifiedCapabilities } from './ai-model-capabilities.js';
import { availableProviderVersion, orbitAiProvider } from './ai-provider-registry.js';
import {
  AiConnectionError, connectionCredential, listSavedConnections, readConnection,
} from './ai-connection-store.js';
import { AiExecutionError, aiErrorInfo, providerHttpError, structuredUnsupported } from './ai-execution.js';
import type { ProviderRequest } from './ai-provider-contract.js';
import { checkRoutingRevision, configuredTarget, getAiRouting, storeAiRouting, undoAutomaticSetup } from './ai-routing-store.js';
import { assertAccountModelsSafe } from './ai-credential-source.js';
import { authorizationChanged, modelAuthorization } from './ai-authorization.js';
import { generateAuthorized } from './ai-authorized-request.js';
import { DurabilityUnknown } from './persistence.js';

export { getAiRouting, targetForLegacy } from './ai-routing-store.js';

export type AiFeature = 'chat' | AiRoutableFeature | 'connection_test' | 'capability_probe';
export interface ResolvedAiTarget extends AiTarget { provider: AiProvider; credentialVersion: string; authorization: string }
type InvokeRequest = Omit<ProviderRequest, 'model' | 'connectionId' | 'usageSource' | 'feature'> & {
  feature: AiFeature; target?: AiTarget | ResolvedAiTarget;
  manualAction?: 'home' | 'weekly_insights';
};

export function listAiConnections(userId: string): AiConnection[] {
  let parserModel = getUserPreferredModel(userId, defaultModel);
  try { assertAccountModelsSafe(userId, [parserModel]); }
  catch (error) {
    if (!(error instanceof AiConnectionError) || error.status !== 400) throw error;
    parserModel = '';
  }
  const builtin = (['workbuddy', 'chatgpt'] as const).map(id => ({
    id, providerType: id, name: AI_PROVIDER_NAMES[id], baseUrl: '', enabled: true,
    connected: !!availableProviderVersion(userId, id), builtin: true, modelCount: 0,
    defaultModel: id === 'workbuddy' ? parserModel : '',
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

function assertSubscriptionFeature(feature: AiFeature) {
  if (chatGPTUse(feature) === 'blocked') {
    throw new AiConnectionError('ChatGPT 仅限手动使用，不能用于后台任务。请在「按功能选择模型」中指定其他连接。');
  }
}

export function pickAiTarget(userId: string, feature: AiFeature, explicit?: AiTarget): AiTarget {
  const target = parseAiTarget(explicit || configuredTarget(userId, feature) ||
    { connectionId: 'workbuddy', modelId: getUserPreferredModel(userId, defaultModel) });
  if (target.connectionId === 'chatgpt') assertSubscriptionFeature(feature);
  return target;
}

export function resolveAiTarget(userId: string, feature: AiFeature, explicit?: AiTarget): ResolvedAiTarget {
  const account = getUserById(userId);
  if (!account || account.disabled) throw new AiConnectionError('账号已停用或不可用', 403);
  const target = pickAiTarget(userId, feature, explicit);
  const provider = connectionProvider(userId, target.connectionId);
  assertAccountModelsSafe(userId, [target.modelId]);
  const credentialVersion = isApiProvider(provider)
    ? connectionCredential(userId, target.connectionId).version
    : availableProviderVersion(userId, provider);
  if (!credentialVersion) throw new AiConnectionError('请先连接 ' + AI_PROVIDER_NAMES[provider], 401);
  const authorization = modelAuthorization(userId, provider, target.connectionId, target.modelId, credentialVersion);
  return { ...target, provider, credentialVersion, authorization };
}

export function assertTargetAuthorized(userId: string, target: Omit<ResolvedAiTarget, 'credentialVersion'>) {
  try {
    const { connectionId, provider, modelId, authorization } = target;
    if (connectionProvider(userId, connectionId) !== provider || !authorization ||
        modelAuthorization(userId, provider, connectionId, modelId, connectionVersion(userId, connectionId)) !== authorization) {
      throw authorizationChanged();
    }
  } catch (error) {
    if (error instanceof DurabilityUnknown) throw error;
    throw authorizationChanged();
  }
}

function readSetupUndo(value: unknown) {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'undoSetup')) return;
  const { undoSetup, expectedRevision } = value as { undoSetup?: unknown; expectedRevision?: unknown };
  // Keeping the route nested also makes older servers reject this operation.
  if (Object.keys(value).length !== 2 || typeof expectedRevision !== 'string' || !expectedRevision.trim()
    || !undoSetup || typeof undoSetup !== 'object' || Array.isArray(undoSetup)
    || !Object.hasOwn(undoSetup, 'default') || !Object.hasOwn(undoSetup, 'overrides')
    || Object.keys(undoSetup).length !== 3 || !('revision' in undoSetup)
    || typeof undoSetup.revision !== 'string' || !undoSetup.revision.trim()) {
    throw new AiConnectionError('请重新核对原模型配置');
  }
  return { route: undoSetup, expectedRevision, previousRevision: undoSetup.revision };
}

export function saveAiRouting(userId: string, value: unknown): AiRouting {
  const undo = readSetupUndo(value);
  const input = (undo?.route ?? value) as (Partial<AiRouting> & { followDefault?: AiRoutableFeature }) | null;
  if (!input || !Object.hasOwn(input, 'default') || !input.overrides || typeof input.overrides !== 'object' || Array.isArray(input.overrides))
    throw new AiConnectionError('AI 路由配置格式不正确');
  checkRoutingRevision(userId, undo ?? input);
  const validate = (raw: unknown, feature: AiFeature = 'chat') => {
    const target = parseAiTarget(raw);
    resolveAiTarget(userId, feature, target);
    return target;
  };
  const overrides: AiRouting['overrides'] = {};
  // An unchanged legacy projection can be offline. Repairing a different
  // feature must not require reconnecting that unrelated slot.
  const prior = getAiRouting(userId);
  for (const [feature, target] of Object.entries(input.overrides)) {
    if (!AI_ROUTABLE_FEATURES.some(name => name === feature)) throw new AiConnectionError('未知 AI 功能');
    const key = feature as AiRoutableFeature;
    overrides[key] = sameTarget(target, prior.overrides[key]) ? parseAiTarget(target) : validate(target, key);
  }
  const routing = { default: input.default == null ? null : sameTarget(input.default, prior.default) ?
    parseAiTarget(input.default) : validate(input.default), overrides };
  const { followDefault } = input;
  if (followDefault !== undefined &&
    (!AI_ROUTABLE_FEATURES.includes(followDefault) || overrides[followDefault] ||
     (!Object.hasOwn(input, 'expectedRevision') && !Object.hasOwn(input, 'revision')))) {
    throw new AiConnectionError('请刷新后再选择跟随默认模型');
  }
  if (undo) undoAutomaticSetup(userId, routing, undo.expectedRevision, undo.previousRevision);
  else storeAiRouting(userId, routing, followDefault);
  return routing;
}

function sameTarget(first: AiTarget | undefined | null, second: AiTarget | undefined | null) {
  return !!first && !!second && first.connectionId === second.connectionId && first.modelId === second.modelId;
}

// Bind the connection before asynchronous model discovery, when no
// particular model is known yet. This never authorizes generation.
export function watchAiDirectory(userId: string, connectionId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const provider = connectionProvider(userId, connectionId);
  const authorization = modelAuthorization(userId, provider, connectionId, '', connectionVersion(userId, connectionId));
  const check = () => {
    signal?.throwIfAborted();
    assertTargetAuthorized(userId, { provider, connectionId, modelId: '', authorization });
  };
  const read = async (refresh = false) => {
    check();
    let models;
    if (provider === 'chatgpt') models = await chatGPTModels(userId);
    else if (provider === 'workbuddy') {
      const saved = resolveCodeBuddyCredential(userId);
      if (!saved) throw new AiConnectionError('请先连接 WorkBuddy', 401);
      models = (await getAvailableModels(userId, saved, refresh)).map(item => item.orbit);
    } else models = await apiConnectionModels(userId, connectionId, provider, refresh, signal);
    check();
    return models;
  };
  return { check, read };
}

export async function connectionModels(userId: string, connectionId: string, refresh = false, signal?: AbortSignal) {
  const directory = watchAiDirectory(userId, connectionId, signal);
  const models = await directory.read(refresh);
  directory.check();
  return models;
}

export function targetSupportsImages(userId: string, target: ResolvedAiTarget) {
  if (!isApiProvider(target.provider)) return undefined;
  return withVerifiedCapabilities(userId, { ...modelInfo(target.provider, target.modelId, target.modelId), connectionId: target.connectionId },
    target.credentialVersion).capabilities.images.supported === true;
}

export async function invokeAi({ feature, target, manualAction, ...request }: InvokeRequest): Promise<string> {
  let scrub = (text: string) => text;
  try {
    request.controller?.signal.throwIfAborted();
    if (target && 'authorization' in target) assertTargetAuthorized(request.userId, target);
    const resolved = resolveAiTarget(request.userId, feature, target);
    if (resolved.provider === 'chatgpt') {
      assertSubscriptionFeature(feature);
      if (chatGPTUse(feature) === 'explicit' && manualAction !== feature) {
        throw new AiConnectionError('ChatGPT 仅限手动使用，请手动刷新首页推荐或生成个人周报洞察。');
      }
    }
    const connection = isApiProvider(resolved.provider) ? connectionCredential(request.userId, resolved.connectionId) : undefined;
    const key = resolved.provider === 'workbuddy' ? resolveCodeBuddyCredential(request.userId)?.api_key : connection?.key;
    if (key) scrub = text => text.replaceAll(key, '[凭据已隐藏]');
    if (request.credentialVersion && request.credentialVersion !== resolved.credentialVersion) {
      throw new AiExecutionError('AUTH', '模型凭据已变化，请重新发送', 'connection');
    }
    const usageSource = feature === 'chat' ? 'orbit' : feature === 'connection_test' ? 'test' : feature === 'capability_probe' ? 'probe' : feature;
    return scrub(await generateAuthorized(orbitAiProvider(resolved.provider), {
      ...request, feature, usageSource, connectionId: resolved.connectionId,
      connectionName: connection?.name ?? AI_PROVIDER_NAMES[resolved.provider], connectionBaseUrl: connection?.baseUrl ?? '',
      model: resolved.modelId, credentialVersion: resolved.credentialVersion,
    }, () => assertTargetAuthorized(request.userId, resolved)));
  } catch (error) {
    if (error instanceof DurabilityUnknown) throw error;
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
