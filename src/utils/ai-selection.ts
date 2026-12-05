export const BYOK_PROVIDERS = ['openai', 'gemini', 'openai_compatible'] as const;
export type ByokProvider = typeof BYOK_PROVIDERS[number];
export const AI_PROVIDERS = ['workbuddy', 'chatgpt', ...BYOK_PROVIDERS] as const;
export type AiProvider = typeof AI_PROVIDERS[number];
export interface ProviderStatus { id: AiProvider; connected: boolean; name?: string }
export const AI_PROVIDER_NAMES: Record<AiProvider, string> = {
  workbuddy: 'WorkBuddy', chatgpt: 'ChatGPT', openai: 'OpenAI API', gemini: 'Google Gemini', openai_compatible: 'OpenAI 兼容服务',
};
export function isAiProvider(value: unknown): value is AiProvider {
  return typeof value === 'string' && AI_PROVIDERS.some(id => id === value);
}
export function isByokProvider(value: unknown): value is ByokProvider {
  return typeof value === 'string' && BYOK_PROVIDERS.some(id => id === value);
}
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
