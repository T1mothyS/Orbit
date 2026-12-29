/** A failed optional import must not expose package paths or configuration in responses. */
export class OptionalModuleError extends Error {
  readonly code = 'OPTIONAL_MODULE_UNAVAILABLE';

  constructor(readonly capability: string, readonly reason: 'load' | 'timeout') {
    super(capability + (reason === 'timeout' ? '加载超时，请稍后重试' : '暂不可用，请稍后重试'));
    this.name = 'OptionalModuleError';
  }
}

/**
 * Share the module only. Credentials, clients and business actions belong to
 * the caller. Native import cannot be interrupted, so late results are ignored.
 */
export function optionalModule<T>(capability: string, importer: () => Promise<T>, timeoutMs = 10_000) {
  let loaded: { value: T } | undefined;
  let pending: Promise<T> | undefined;

  function begin() {
    // A long module evaluation can queue a microtask ahead of its overdue timer.
    const deadline = performance.now() + timeoutMs;
    const expired = () => performance.now() >= deadline;
    const timeout = () => new OptionalModuleError(capability, 'timeout');
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(timeout()), timeoutMs);
      Promise.resolve().then(() => {
        if (expired()) throw timeout();
        return importer();
      }).then(
        value => { clearTimeout(timer); resolve(value); },
        () => {
          clearTimeout(timer);
          reject(expired() ? timeout() : new OptionalModuleError(capability, 'load'));
        },
      );
    }).then(value => {
      if (expired()) throw timeout();
      loaded = { value };
      return value;
    }).finally(() => { pending = undefined; });
  }

  return async (signal?: AbortSignal): Promise<T> => {
    signal?.throwIfAborted();
    if (loaded) return loaded.value;
    const entry = pending ??= begin();
    if (!signal) return entry;
    let stop: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
    });
    try {
      return await Promise.race([entry, cancelled]);
    } finally {
      signal.removeEventListener('abort', stop!);
    }
  };
}
