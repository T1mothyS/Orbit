import { AI_PROVIDER_NAMES, AI_PROVIDERS, type AiProvider, type AiProviderTemplate } from '../src/utils/ai-selection.js';

const endpoints: Partial<Record<AiProvider, string>> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  anthropic: 'https://api.anthropic.com/v1',
};

export const AI_PROVIDER_CATALOG: AiProviderTemplate[] = AI_PROVIDERS.map(id => ({
  id,
  name: AI_PROVIDER_NAMES[id],
  defaultBaseUrl: endpoints[id] || '',
  builtin: id === 'workbuddy' || id === 'chatgpt',
}));

export const defaultAiEndpoint = (id: AiProvider) => endpoints[id] || '';

export function isOfficialGemini(provider: string, baseUrl?: string | null) {
  return provider === 'gemini' && baseUrl === defaultAiEndpoint('gemini');
}
