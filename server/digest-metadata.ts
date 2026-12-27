import { setImmediate as nextTurn } from 'node:timers/promises';

interface MetadataOptions {
  timeoutMs: number;
  deadline?: number;
  signal?: AbortSignal | null;
  timeout(): Error;
  readBody(response: Response): boolean;
  maxBytes: number;
  tooLarge: string;
  missing?: string;
}

/** Keep transport, status policy and cache mutations separate. Late work only releases its response. */
export async function fetchDigestMetadata(request: (signal: AbortSignal) => Promise<Response>, options: MetadataOptions) {
  options.signal?.throwIfAborted();
  const started = performance.now();
  const expires = Math.min(started + options.timeoutMs, options.deadline ?? Infinity);
  if (started >= expires) throw options.timeout();
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  let stop!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
  });
  const timer = setTimeout(() => controller.abort(options.timeout()), Math.ceil(expires - started));
  function checkTime() {
    signal.throwIfAborted();
    if (performance.now() >= expires) throw options.timeout();
  }
  async function load() {
    const response = await request(signal);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let released = false;
    const cancel = () => {
      if (released) return;
      released = true;
      // A peer may never acknowledge cancellation. Release the local reader regardless.
      void (reader ? reader.cancel() : response.body?.cancel())?.catch(() => {});
    };
    try {
      checkTime();
      if (!options.readBody(response)) return { response, text: '' };
      if (!response.body) throw new Error(options.missing ?? options.tooLarge);
      if (Number(response.headers.get('content-length')) > options.maxBytes) throw new Error(options.tooLarge);
      reader = response.body.getReader();
      signal.addEventListener('abort', cancel, { once: true });
      const bytes = Buffer.alloc(options.maxBytes);
      let size = 0;
      for (let reads = 0; ; reads++) {
        if (reads && reads % 64 === 0) await nextTurn();
        checkTime();
        const part = await reader.read();
        checkTime();
        if (part.done) break;
        if (size + part.value.byteLength > bytes.length) throw new Error(options.tooLarge);
        bytes.set(part.value, size);
        size += part.value.byteLength;
      }
      released = true;
      return { response, text: bytes.toString('utf8', 0, size) };
    } finally {
      signal.removeEventListener('abort', cancel);
      cancel();
      reader?.releaseLock();
    }
  }
  try {
    const value = await Promise.race([interrupted, load()]);
    checkTime();
    return value;
  } catch (error) {
    // Timer callbacks can run after a late resolution or rejection following a stall.
    if (!signal.aborted && performance.now() >= expires) {
      const expired = options.timeout();
      controller.abort(expired);
      throw expired;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
