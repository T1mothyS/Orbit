export const BYOK_PROVIDERS = ['openai', 'gemini', 'openai_compatible'] as const;
export type ByokProvider = typeof BYOK_PROVIDERS[number];
export const AI_PROVIDERS = ['workbuddy', 'chatgpt', ...BYOK_PROVIDERS, 'anthropic'] as const;
export type AiProvider = typeof AI_PROVIDERS[number];
export type ApiProvider = ByokProvider | 'anthropic';
export interface AiTarget { connectionId: string; modelId: string }
export const AI_ROUTABLE_FEATURES = ['home', 'ai_import', 'email_import', 'prompt_optimize', 'experience', 'weekly_insights', 'proactive'] as const;
export type AiRoutableFeature = typeof AI_ROUTABLE_FEATURES[number];

// An account default is not consent for a scheduled job. New features
// need an explicit decision before using a personal subscription.
export function chatGPTUse(feature: string) {
  switch (feature) {
    case 'home': case 'weekly_insights': return 'explicit';
    case 'chat': case 'ai_import': case 'experience': case 'prompt_optimize':
    case 'connection_test': case 'capability_probe': return 'manual';
    default: return 'blocked';
  }
}
export interface AiRouting { default: AiTarget | null; overrides: Partial<Record<AiRoutableFeature, AiTarget>> }
export interface AiRoutingSnapshot extends AiRouting {
  configured: boolean;
  revision?: string;
  unavailable?: ('default' | AiRoutableFeature)[];
}
// Pin only the features that inherited an existing default. Blocked features stay blocked.
export function recommendedRouting(before: AiRouting, modelId: string, unavailable: AiRoutingSnapshot['unavailable'] = []): AiRouting {
  const overrides = { ...before.overrides };
  if (before.default) {
    for (const key of AI_ROUTABLE_FEATURES) {
      if (!overrides[key] && !unavailable.includes(key)) overrides[key] = before.default;
    }
  }
  return { default: { connectionId: 'chatgpt', modelId }, overrides };
}

export interface AiConnection {
  id: string; providerType: AiProvider; name: string; baseUrl: string; enabled: boolean; connected: boolean;
  configuredModels: string[]; defaultModel: string; modelCount: number; builtin: boolean; legacySlot?: ByokProvider;
}
export interface AiProviderTemplate { id: AiProvider; name: string; defaultBaseUrl: string; builtin: boolean }
export interface ProviderStatus { id: AiProvider; connected: boolean; name?: string }
export const AI_PROVIDER_NAMES: Record<AiProvider, string> = {
  workbuddy: 'WorkBuddy', chatgpt: 'ChatGPT', openai: 'OpenAI API', gemini: 'Google Gemini', openai_compatible: 'OpenAI 兼容服务', anthropic: 'Anthropic Claude',
};
export function isAiProvider(value: unknown): value is AiProvider {
  return typeof value === 'string' && AI_PROVIDERS.some(id => id === value);
}
export function isByokProvider(value: unknown): value is ByokProvider {
  return typeof value === 'string' && BYOK_PROVIDERS.some(id => id === value);
}
export function isApiProvider(value: unknown): value is ApiProvider {
  return value === 'anthropic' || isByokProvider(value);
}
export function isAiConnectionId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,80}$/.test(value);
}
export function isModelId(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,200}$/.test(value);
}
export function parseAiTarget(value: unknown): AiTarget {
  const target = value as Partial<AiTarget> | null;
  if (!target || !isAiConnectionId(target.connectionId) || !isModelId(target.modelId)) {
    throw new Error('请选择有效的 AI 连接与模型');
  }
  return { connectionId: target.connectionId, modelId: target.modelId };
}
export const aiConnectionPath = (id: string) => '/api/orbit/ai-connections/' + encodeURIComponent(id);
export function aiModelsPath(provider: AiProvider): string {
  if (provider === 'chatgpt') return '/api/orbit/chatgpt/models';
  if (provider === 'workbuddy') return '/api/models';
  return '/api/orbit/byok/' + provider + '/models';
}
export interface AiSelection { provider: AiProvider; models: Partial<Record<AiProvider, string>> }
export interface SelectableModel { id: string; name: string }

export function selectableModels(value: unknown): SelectableModel[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const id = entry.id || entry.modelId || entry.orbit?.id;
    const name = entry.name || entry.displayName || entry.modelName || entry.orbit?.name;
    return typeof id === 'string' && id ? [{ id, name: typeof name === 'string' && name ? name : id }] : [];
  });
}

export function parseAiSelection(value: unknown): AiSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('模型偏好格式不正确');
  const selection = value as Record<string, unknown>;
  if (!isAiProvider(selection.provider)) throw new Error('AI 服务无效');
  if (!selection.models || typeof selection.models !== 'object' || Array.isArray(selection.models)) throw new Error('模型偏好格式不正确');
  const models: AiSelection['models'] = {};
  for (const [provider, id] of Object.entries(selection.models)) {
    if (!isAiProvider(provider) || typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 200 || /[\x00-\x1f\x7f]/.test(id)) throw new Error('模型名称无效');
    models[provider as AiProvider] = id;
  }
  if (!models[selection.provider]) throw new Error('请选择具体模型');
  return { provider: selection.provider, models };
}

/** A saved ID is exact: catalog ordering and new versions never replace it. */
export function initialModel(provider: AiProvider, models: SelectableModel[], remembered?: string, workBuddyDefault?: string): string {
  if (remembered) return remembered;
  if (provider === 'chatgpt') return models.find(model => /luna/i.test(model.id + ' ' + model.name))?.id || '';
  return workBuddyDefault || models[0]?.id || '';
}
