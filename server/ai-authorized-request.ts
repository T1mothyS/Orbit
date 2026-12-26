import type { AiProvider, ProviderRequest } from './ai-provider-contract.js';
import { AiExecutionError } from './ai-execution.js';
import { DurabilityUnknown } from './persistence.js';

// All adapters, including injected transports, receive guarded callbacks.
// A late local result must not reach a subsequent provider round. Progress
// notifications outside the active request can be dropped without publishing.
export async function generateAuthorized(provider: AiProvider, request: ProviderRequest, check: () => void) {
  let active = true;
  const assertAuthorized = () => {
    if (!active || request.controller?.signal.aborted) throw new AiExecutionError('CANCELLED', '生成已取消');
    request.assertAuthorized?.();
    check();
  };
  const guarded = <T>(notify?: (value: T) => void) => !notify ? undefined : (value: T) => {
    try { assertAuthorized(); }
    catch (error) {
      if (error instanceof AiExecutionError) return;
      throw error;
    }
    notify(value);
  };
  try {
    assertAuthorized();
    const result = await provider.generate({
      ...request, assertAuthorized,
      onStep: guarded(request.onStep), onEvidence: guarded(request.onEvidence),
      onWebSource: guarded(request.onWebSource), onWebCitation: guarded(request.onWebCitation),
      tools: request.tools?.map(tool => ({
        ...tool,
        async execute(args, signal) {
          assertAuthorized();
          const data = await tool.execute(args, signal);
          assertAuthorized();
          return data;
        },
      })),
    });
    assertAuthorized();
    return result;
  } catch (error) {
    // A stale budget error cannot become a successful partial reply.
    if (!(error instanceof DurabilityUnknown)) assertAuthorized();
    throw error;
  } finally {
    active = false;
  }
}
