import { createProviderProxy } from './provider-proxy.js';

const origins = new Set(['https://api.openai.com', 'https://auth.openai.com']);
const getOpenAiProxy = createProviderProxy('ORBIT_OPENAI_PROXY_URL');

/** Optional OpenAI-only transport. Other clients retain their existing fetch/agents. */
export const openAIFetch: typeof fetch = async (input, init) => {
  const target = new URL(input instanceof Request ? input.url : String(input));
  const dispatcher = origins.has(target.origin) ? getOpenAiProxy() : undefined;
  if (!dispatcher) return fetch(input, init);
  // Following a redirect with the same dispatcher could proxy a different origin.
  // OpenAI API and issuer endpoints are fixed, so fail explicitly on redirects.
  return fetch(input, { ...init, dispatcher, redirect: 'error' } as RequestInit);
};
