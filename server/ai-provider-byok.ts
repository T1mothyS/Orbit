import { randomUUID } from 'node:crypto';
import { AI_PROVIDER_NAMES, type ByokProvider } from '../src/utils/ai-selection.js';
import { loadSecret, removeSecret, saveSecret } from './orbit-credential-vault.js';
import { normalizeByokBaseUrl, requestByok } from './ai-byok-transport.js';
import { withVerifiedCapabilities } from './ai-model-capabilities.js';
import { recordAiUsage } from './ai-usage.js';
import { ORBIT_TOOL_LIMITS, type AiProvider, type OrbitModel, type ProviderRequest } from './ai-provider-contract.js';

const official = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
} as const;
interface Credential {
  key: string; version: string; baseUrl: string; name: string; models: string[]; defaultModel: string; directory?: [string, string][];
}
const scope = (id: ByokProvider) => 'byok-' + id;
const credential = (userId: string, id: ByokProvider) => loadSecret<Credential>(scope(id), userId);
const validModel = (model: unknown): model is string => typeof model === 'string' && /^[^\s\x00-\x1f\x7f]{1,200}$/.test(model);

export function byokVersion(userId: string, id: ByokProvider) {
  return credential(userId, id)?.version;
}

export function byokStatus(userId: string, id: ByokProvider) {
  const saved = credential(userId, id);
  return {
    id, connected: !!saved, name: saved?.name || AI_PROVIDER_NAMES[id], baseUrl: saved?.baseUrl || '',
    configuredModels: saved?.models ?? [], defaultModel: saved?.defaultModel || '',
  };
}

export function saveByok(userId: string, id: ByokProvider, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('服务配置格式不正确');
  const body = input as Record<string, unknown>;
  const prior = credential(userId, id);
  const submitted = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const key = submitted || prior?.key;
  if (!key || !/^[\x21-\x7e]{8,4096}$/.test(key)) throw new Error('请输入有效的 API Key');
  const baseUrl = id === 'openai_compatible' ? normalizeByokBaseUrl(body.baseUrl) : official[id];
  if (prior && prior.baseUrl !== baseUrl && !submitted) throw new Error('更换 Base URL 时请重新输入 API Key');
  const name = id === 'openai_compatible' && typeof body.name === 'string' ? body.name.trim() : AI_PROVIDER_NAMES[id];
  if (!name || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('服务名称无效');
  const models = body.models ?? [];
  if (!Array.isArray(models) || models.length > 40 || !models.every(validModel)) throw new Error('模型列表无效，最多支持 40 个模型 ID');
  const proposed = body.defaultModel || (id === 'openai_compatible' ? models[0] : '');
  if (proposed && !validModel(proposed)) throw new Error('默认模型 ID 无效');
  const defaultModel = validModel(proposed) ? proposed : '';
  if ([decodeURIComponent(baseUrl), name, ...models, defaultModel].some(value => value.includes(key))) throw new Error('请只在 API Key 字段填写凭据');
  const same = prior && prior.baseUrl === baseUrl && prior.key === key;
  saveSecret(scope(id), userId, { key, baseUrl, name, models: [...new Set(models)], defaultModel,
    directory: same ? prior.directory : undefined, version: same ? prior.version : randomUUID() } satisfies Credential);
  return byokStatus(userId, id);
}
export function deleteByok(userId: string, id: ByokProvider) {
  removeSecret(scope(id), userId);
}

function getCredential(userId: string, id: ByokProvider) {
  const saved = credential(userId, id);
  if (!saved) throw new Error('请先在设置中连接 ' + AI_PROVIDER_NAMES[id]);
  return saved;
}
function endpoint(saved: Credential, route: string) {
  return new URL(saved.baseUrl + '/' + route);
}
function deadline(parent?: AbortSignal) {
  const timeout = AbortSignal.timeout(45_000);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}
function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function redact(value: string, key: string) {
  return value.replaceAll(key, '[凭据已隐藏]');
}

export async function byokModels(userId: string, id: ByokProvider, refresh = false, signal?: AbortSignal) {
  const saved = getCredential(userId, id);
  const models = new Map<string, string>(refresh ? undefined : saved.directory);
  if (refresh || (!models.size && !saved.models.length && !saved.defaultModel)) {
    const raw = jsonObject(await requestByok(endpoint(saved, 'models'), saved.key, deadline(signal)));
    signal?.throwIfAborted();
    if (!Array.isArray(raw.data)) throw new Error('服务没有提供模型目录，请手动填写模型 ID');
    for (const entry of raw.data.slice(0, 1_000)) {
      const item = jsonObject(entry), model = item.id;
      if (validModel(model) && !model.includes(saved.key)) models.set(model, typeof item.name === 'string' ? redact(item.name.slice(0, 160), saved.key) : model);
    }
    const current = credential(userId, id);
    if (!current || current.version !== saved.version) throw new Error('模型凭据已变化，请重新读取');
    if (refresh && models.size) saveSecret(scope(id), userId, { ...current, directory: [...models] });
  }
  for (const model of [...saved.models, saved.defaultModel].filter(Boolean)) if (!models.has(model)) models.set(model, model);
  return [...models].map(([model, name]) => withVerifiedCapabilities(userId, modelInfo(id, model, name), saved.version));
}

function modelInfo(id: ByokProvider, model: string, name: string): OrbitModel {
  const vision = id === 'gemini' && /^gemini-/.test(model) && !/tts|image|audio|embedding/.test(model)
    || id === 'openai' && /^(gpt-4o|gpt-4\.1|gpt-5|o3|o4)/.test(model) && !/audio|realtime|transcribe|search/.test(model);
  const unknown = { supported: null, evidence: 'unknown' } as const;
  return { id: model, name, provider: id, capabilities: { images: vision ? { supported: true, evidence: 'catalog' } : unknown, tools: unknown, files: unknown } };
}
export function byokImageCapability(userId: string, id: ByokProvider, model: string) {
  const saved = getCredential(userId, id);
  return withVerifiedCapabilities(userId, modelInfo(id, model, model), saved.version).capabilities.images.supported === true;
}

export function createByokProvider(id: ByokProvider): AiProvider {
  return { id, async generate(input: ProviderRequest) {
    const saved = getCredential(input.userId, id);
    if (input.credentialVersion && input.credentialVersion !== saved.version) throw new Error('模型凭据已变化，请重新发送');
    if (!validModel(input.model) || input.model.includes(saved.key)) throw new Error('请选择合适的模型');
    const signal = deadline(input.controller?.signal);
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
      if (byokVersion(input.userId, id) !== saved.version) throw new Error('模型凭据已变化，请重新发送');
      const value = jsonObject(await requestByok(endpoint(saved, 'chat/completions'), saved.key, signal, {
        model: input.model, messages, ...(id === 'openai' ? { max_completion_tokens: 4096 } : { max_tokens: 4096 }),
        ...(declarations.length && round < ORBIT_TOOL_LIMITS.rounds && called < ORBIT_TOOL_LIMITS.calls ? { tools: declarations } : {}),
      }));
      const usage = jsonObject(value.usage);
      recordAiUsage(input, id, { input_tokens: usage.prompt_tokens ?? usage.input_tokens, output_tokens: usage.completion_tokens ?? usage.output_tokens }, usage.cost_usd ?? (usage.currency === 'USD' || new URL(saved.baseUrl).origin === 'https://openrouter.ai' ? usage.cost : undefined));
      signal.throwIfAborted();
      const choice = jsonObject(Array.isArray(value.choices) ? value.choices[0] : undefined);
      const message = jsonObject(choice.message);
      const text = typeof message.content === 'string' ? redact(message.content, saved.key) : '';
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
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
          } catch { signal.throwIfAborted(); step(call.id, tool.name, 'failed'); }
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content });
      }
    }
    throw new Error('模型工具调用未完成');
  } };
}
