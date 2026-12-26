import type { AiProviderId } from './ai-provider-contract.js';
import { chatGPTProvider, chatGPTCapabilityVersion } from './ai-provider-chatgpt.js';
import { chatGPTStatus } from './chatgpt-connection.js';
import { workBuddyProvider } from './ai-provider-workbuddy.js';
import { resolveCodeBuddyCredential, workBuddyVersion } from './ai-credentials.js';
import { byokStatus, byokVersion, createByokProvider } from './ai-provider-byok.js';
import { BYOK_PROVIDERS } from '../src/utils/ai-selection.js';
import { anthropicProvider } from './ai-provider-anthropic.js';

const providers = {
  workbuddy: workBuddyProvider,
  chatgpt: chatGPTProvider,
  openai: createByokProvider('openai'),
  gemini: createByokProvider('gemini'),
  openai_compatible: createByokProvider('openai_compatible'),
  anthropic: anthropicProvider,
};

export function orbitAiProvider(id: AiProviderId) {
  return providers[id];
}

export function availableProviderVersion(userId: string, id: AiProviderId) {
  if (id === 'chatgpt') return chatGPTStatus(userId).connected ? chatGPTCapabilityVersion(userId) : undefined;
  if (id === 'workbuddy') {
    const saved = resolveCodeBuddyCredential(userId);
    return saved ? workBuddyVersion(userId, saved) : undefined;
  }
  return id === 'anthropic' ? undefined : byokVersion(userId, id);
}

export function orbitProviderStatus(userId: string) {
  return [
    { id: 'workbuddy', name: 'WorkBuddy', connected: !!resolveCodeBuddyCredential(userId) },
    { id: 'chatgpt', name: 'ChatGPT', ...chatGPTStatus(userId) },
    ...BYOK_PROVIDERS.map(id => {
      const status = byokStatus(userId, id);
      return { id, connected: status.connected, name: status.name };
    }),
  ];
}
