import { createProviderProxy } from './provider-proxy.js';

const origins = new Set(['https://api.openai.com', 'https://auth.openai.com']);
const getOpenAiProxy = createProviderProxy('ORBIT_OPENAI_PROXY_URL');

/** Optional OpenAI-only transport. Other clients retain their existing fetch/agents. */
export function prepareOpenAIRequest(input: Parameters<typeof fetch>[0], init?: RequestInit) {
  const target = new URL(input instanceof Request ? input.url : String(input));
  const signal = init?.signal === undefined && input instanceof Request ? input.signal : init?.signal;
  const dispatcher = origins.has(target.origin) ? getOpenAiProxy(signal) : undefined;
  if (!dispatcher) return () => fetch(input, init);
  signal?.throwIfAborted();
  // Following a redirect with the same dispatcher could proxy a different origin.
  // OpenAI API and issuer endpoints are fixed, so fail explicitly on redirects.
  return () => fetch(input, { ...init, dispatcher, redirect: 'error' } as RequestInit);
}

export const openAIFetch: typeof fetch = async (input, init) => prepareOpenAIRequest(input, init)();
