import { AI_PROVIDER_NAMES, isModelId as validModel, type ApiProvider, type ByokProvider } from '../src/utils/ai-selection.js';
import { accountModelFilter } from './ai-credential-source.js';
import { filterDirectory } from './ai-model-catalog.js';
import { requestByok } from './ai-byok-transport.js';
import { withVerifiedCapabilities } from './ai-model-capabilities.js';
import { beginAiUsage, reportedAiCost } from './ai-usage.js';
import { ORBIT_TOOL_LIMITS, type AiProvider, type OrbitModel, type ProviderRequest } from './ai-provider-contract.js';
import { connectionCredential, deleteAiConnection, getLegacyConnection, saveAiConnection, updateConnectionDirectory, type ConnectionCredential as Credential } from './ai-connection-store.js';
import { isOfficialGemini, defaultAiEndpoint } from './ai-provider-catalog.js';
import { AiExecutionError } from './ai-execution.js';
import { accountGeneration, authorizationChanged } from './ai-authorization.js';

export function byokVersion(userId: string, id: ByokProvider) {
  const saved = getLegacyConnection(userId, id);
  return saved?.enabled && saved.connected ? connectionCredential(userId, saved.id).version : undefined;
}

export function byokStatus(userId: string, id: ByokProvider) {
  const saved = getLegacyConnection(userId, id);
  return {
    id, connected: !!saved?.connected && saved.enabled, name: saved?.name || AI_PROVIDER_NAMES[id], baseUrl: saved?.baseUrl || '',
    configuredModels: saved?.configuredModels ?? [], defaultModel: saved?.defaultModel || '',
  };
}

export async function saveByok(userId: string, id: ByokProvider, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('服务配置格式不正确');
  const body = id === 'openai_compatible' ? input : { ...input, name: undefined, baseUrl: defaultAiEndpoint(id) };
  await saveAiConnection(userId, body, undefined, id);
  return byokStatus(userId, id);
}
export function deleteByok(userId: string, id: ByokProvider) {
  const existing = getLegacyConnection(userId, id);
  if (existing) return deleteAiConnection(userId, existing.id);
}

function getCredential(userId: string, id: ByokProvider) {
  const saved = getLegacyConnection(userId, id);
  if (!saved) throw new Error('请先在设置中连接 ' + AI_PROVIDER_NAMES[id]);
  return connectionCredential(userId, saved.id);
}
export function endpoint(saved: Credential, route: string) {
  return new URL(saved.baseUrl + '/' + route);
}
export function deadline(parent?: AbortSignal, budget = 45_000) {
  const timeout = AbortSignal.timeout(budget);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}
export function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function redact(value: string, key: string) {
  return value.replaceAll(key, '[凭据已隐藏]');
}

export async function byokModels(userId: string, id: ByokProvider, refresh = false, signal?: AbortSignal) {
  const connection = getLegacyConnection(userId, id);
  if (!connection) throw new Error('请先在设置中连接 ' + AI_PROVIDER_NAMES[id]);
  return apiConnectionModels(userId, connection.id, id, refresh, signal);
}

export function anthropicHeaders(key: string) {
  return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
}

export async function apiConnectionModels(userId: string, connectionId: string, id: ApiProvider, refresh = false, signal?: AbortSignal) {
  const saved = connectionCredential(userId, connectionId);
  const account = accountGeneration(userId);
  const check = () => {
    signal?.throwIfAborted();
    if (accountGeneration(userId) !== account || connectionCredential(userId, connectionId).version !== saved.version) {
      throw authorizationChanged();
    }
  };
  const models = new Map<string, string>(refresh ? undefined : saved.directory);
  if (refresh || (!saved.masked && !models.size && !saved.models.length && !saved.defaultModel)) {
    let raw;
    try {
      raw = jsonObject(await requestByok(endpoint(saved, 'models'), saved.key, deadline(signal), undefined,
        id === 'anthropic' ? anthropicHeaders(saved.key) : undefined, check));
    } catch (error) {
      if (error instanceof AiExecutionError && [400, 404, 405, 422].includes(error.diagnostic?.status ?? 0)) {
        throw new AiExecutionError('PARAMETER', '服务没有提供可用的模型目录，请手动填写模型 ID', 'connection');
      }
      throw error;
    }
    check();
    if (!Array.isArray(raw.data)) throw new Error('服务没有提供模型目录，请手动填写模型 ID');
    for (const entry of raw.data.slice(0, 1_000)) {
      const item = jsonObject(entry), model = item.id;
      const name = item.display_name ?? item.name;
      if (validModel(model) && !model.includes(saved.key)) models.set(model, typeof name === 'string' ? redact(name, saved.key).slice(0, 160) : model);
    }
    if (refresh) updateConnectionDirectory(userId, connectionId, saved.version, [...models]);
  }
  for (const model of [...saved.models, saved.defaultModel].filter(Boolean)) if (!models.has(model)) models.set(model, model);
  return filterDirectory([...models], accountModelFilter(userId)).map(([model, name]) => withVerifiedCapabilities(userId, { ...modelInfo(id, model, name), connectionId }, saved.version));
}

export function modelInfo(id: ApiProvider, model: string, name: string): OrbitModel {
  const vision = id === 'gemini' && /^gemini-/.test(model) && !/tts|image|audio|embedding/.test(model)
    || id === 'openai' && /^(gpt-4o|gpt-4\.1|gpt-5|o3|o4)/.test(model) && !/audio|realtime|transcribe|search/.test(model)
    || id === 'anthropic' && /^claude-(?:3|opus-4|sonnet-4|haiku-4)/.test(model);
  const unknown = { supported: null, evidence: 'unknown' } as const;
  return { id: model, name, provider: id, capabilities: { images: vision ? { supported: true, evidence: 'catalog' } : unknown, tools: unknown, files: unknown } };
}
export function byokImageCapability(userId: string, id: ByokProvider, model: string) {
  const saved = getCredential(userId, id);
  return withVerifiedCapabilities(userId, modelInfo(id, model, model), saved.version).capabilities.images.supported === true;
}

export function createByokProvider(id: ByokProvider): AiProvider {
  return { id, async generate(input: ProviderRequest) {
    const credentialForRequest = () => input.connectionId ? connectionCredential(input.userId, input.connectionId) : getCredential(input.userId, id);
    const saved = credentialForRequest();
    if (input.credentialVersion && input.credentialVersion !== saved.version) throw new Error('模型凭据已变化，请重新发送');
    if (!validModel(input.model) || input.model.includes(saved.key)) throw new Error('请选择合适的模型');
    const officialGemini = isOfficialGemini(id, saved.baseUrl);
    const signal = deadline(input.controller?.signal, officialGemini ? 120_000 : 45_000);
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: input.instructions },
      { role: 'user', content: input.input.every(part => part.type === 'text') ? input.input.map(part => part.text || '').join('\n') :
        input.input.map(part => part.type === 'image' ? { type: 'image_url', image_url: { url: 'data:' + part.mime + ';base64,' + part.data } }
          : { type: 'text', text: part.text || '' }) },
    ];
    const tools = input.tools ?? [];
    const step = (id: string, name: string, state: 'running' | 'completed' | 'failed') => input.onStep?.({ id, label: name, state, at: new Date().toISOString() });
    const declarations = tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.schema } }));
    let called = 0;
    for (let round = 0; round <= ORBIT_TOOL_LIMITS.rounds; round++) {
      signal.throwIfAborted();
      if (credentialForRequest().version !== saved.version) throw new Error('模型凭据已变化，请重新发送');
      let finishUsage: ReturnType<typeof beginAiUsage> | undefined;
      const value = jsonObject(await requestByok(endpoint(saved, 'chat/completions'), saved.key, signal, {
        model: input.model, messages, ...(id === 'openai' ? { max_completion_tokens: 4096 } : { max_tokens: 4096 }),
        ...(declarations.length && round < ORBIT_TOOL_LIMITS.rounds && called < ORBIT_TOOL_LIMITS.calls ? { tools: declarations } : {}),
      }, undefined, () => {
        input.assertAuthorized?.();
        finishUsage = beginAiUsage({ ...input, connectionName: saved.name, connectionBaseUrl: saved.baseUrl }, id);
      }).catch(error => { finishUsage?.(undefined, undefined, 'error'); throw error; }));
      const choice = jsonObject(Array.isArray(value.choices) ? value.choices[0] : undefined);
      const message = jsonObject(choice.message);
      const text = typeof message.content === 'string' ? redact(message.content, saved.key) : '';
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      const reported = reportedAiCost(value.usage, new URL(saved.baseUrl).origin === 'https://openrouter.ai' ? 'USD' : undefined);
      const status = signal.aborted || choice.finish_reason === 'length' ? 'partial' : text.trim() || calls.length ? 'ok' : 'error';
      finishUsage?.(value.usage ?? {}, reported, status);
      signal.throwIfAborted();
      input.assertAuthorized?.();
      if (!calls.length) {
        if (!text.trim()) throw new Error('模型没有返回可用内容');
        return text;
      }
      if (round >= ORBIT_TOOL_LIMITS.rounds || called + calls.length > ORBIT_TOOL_LIMITS.calls) throw new Error('已达到模型工具调用上限');
      const converted = calls.map(call => {
        const entry = jsonObject(call), fn = jsonObject(entry.function);
        if (typeof entry.id !== 'string' || typeof fn.name !== 'string' || typeof fn.arguments !== 'string' || !entry.id
          || entry.id.length > 240 || fn.arguments.length > 24_000 || JSON.stringify(entry).includes(saved.key)) throw new Error('模型工具调用格式无效');
        return { id: entry.id, type: 'function', function: { name: fn.name, arguments: fn.arguments } };
      });
      messages.push({ role: 'assistant', content: text || null, tool_calls: converted });
      for (const call of converted) {
        signal.throwIfAborted();
        called++;
        const tool = tools.find(entry => entry.name === call.function.name);
        let content = JSON.stringify({ error: '工具不可用或查询失败' });
        if (tool) {
          step(call.id, tool.name, 'running');
          try {
            const args = JSON.parse(call.function.arguments);
            const result = await tool.execute(args, signal);
            content = redact(JSON.stringify(result) || 'null', saved.key).slice(0, 24_000);
            input.onEvidence?.({ tool: tool.name, args, data: content.slice(0, 2_000) });
            step(call.id, tool.name, 'completed');
          } catch { signal.throwIfAborted(); input.assertAuthorized?.(); step(call.id, tool.name, 'failed'); }
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content });
      }
    }
    throw new Error('模型工具调用未完成');
  } };
}
