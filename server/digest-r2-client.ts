import { canStartWriter, MaintenanceError } from './runtime/maintenance.js';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Readable } from 'node:stream';
import { S3Client, HeadObjectCommand, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';

export interface ObjectStorage {
  origin: string;
  put(key: string, bytes: Buffer, mime: string, sha256: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

const MAX_OBJECT_BYTES = 5 * 1024 * 1024;

interface ObjectBody {
  destroy?(): unknown;
  getReader?(): ReadableStreamDefaultReader<Uint8Array>;
  [Symbol.asyncIterator]?(): AsyncIterator<Uint8Array>;
  [Symbol.iterator]?(): Iterator<Uint8Array>;
}

async function readObject(result: { Body?: unknown; ContentLength?: number }, signal: AbortSignal, checkTime: () => void) {
  const body = result?.Body as ObjectBody | undefined;
  if (!body) throw new Error('R2_OBJECT_INVALID');
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let iterator: AsyncIterator<Uint8Array> | Iterator<Uint8Array> | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      // Before the first next(), Node's iterator has not installed an error listener.
      // A destroy callback can still report an asynchronous transport error.
      if (body instanceof Readable && !body.closed) {
        const ignoreCloseError = () => {};
        body.once('error', ignoreCloseError);
        body.once('close', () => body.off('error', ignoreCloseError));
      }
      const cleanup = reader ? reader.cancel() : body.destroy ? body.destroy() : iterator?.return?.();
      void Promise.resolve(cleanup).catch(() => {});
    } catch { /* A broken transport cannot mask the deadline or validation failure. */ }
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    if (body.getReader) reader = body.getReader();
    else iterator = body[Symbol.asyncIterator]?.() ?? body[Symbol.iterator]?.();
    checkTime();
    const length = result.ContentLength;
    if ((!reader && !iterator) || (length !== undefined && (!Number.isSafeInteger(length) || length < 0 || length > MAX_OBJECT_BYTES))) {
      throw new Error('R2_OBJECT_INVALID');
    }
    // Bound retained memory even for a stream fragmented into single bytes.
    const bytes = Buffer.alloc(length ?? MAX_OBJECT_BYTES);
    let size = 0;
    for (let reads = 0; ; reads++) {
      if (reads && reads % 64 === 0) await nextTurn();
      checkTime();
      const part = await (reader ? reader.read() : iterator!.next());
      checkTime();
      if (part.done) break;
      const chunk = part.value;
      if (!(chunk instanceof Uint8Array) || size + chunk.byteLength > bytes.length) throw new Error('R2_OBJECT_INVALID');
      bytes.set(chunk, size);
      size += chunk.byteLength;
    }
    if (length !== undefined && length !== size) throw new Error('R2_OBJECT_INVALID');
    return size === bytes.length ? bytes : Buffer.from(bytes.subarray(0, size));
  } catch (error) {
    close();
    throw error;
  } finally {
    signal.removeEventListener('abort', close);
    reader?.releaseLock();
  }
}

export function createR2Client(config: {
  bucket: string; account: string; origin: string; accessKeyId: string; secretAccessKey: string;
}): ObjectStorage {
  const { bucket, account, origin, accessKeyId, secretAccessKey } = config;
  if (![HeadObjectCommand, PutObjectCommand, GetObjectCommand, DeleteObjectCommand].every(command => typeof command === 'function')) {
    throw new Error('Incomplete object storage client');
  }
  const client = new S3Client({ region: 'auto', endpoint: `https://${account}.r2.cloudflarestorage.com`, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 2 });
  // Keep the existing per-command budget through the final GET byte.
  // A late HEAD rejection must never authorize a later PUT.
  async function send<T>(run: (abortSignal: AbortSignal, checkTime: () => void) => Promise<T>) {
    if (!canStartWriter()) throw new MaintenanceError();
    const limit = 20_000;
    const expires = performance.now() + limit;
    const controller = new AbortController();
    function checkTime() {
      // The event loop can resume with a late SDK result before running the timer.
      if (controller.signal.aborted || performance.now() >= expires) {
        controller.abort();
        throw new Error('R2_TIMEOUT');
      }
    }
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('R2_TIMEOUT'));
        controller.abort();
      }, limit);
    });
    try {
      const value = await Promise.race([run(controller.signal, checkTime), deadline]);
      checkTime();
      return value;
    } catch (error) {
      checkTime();
      throw error;
    } finally { clearTimeout(timer!); }
  }

  return {
    origin,
    async put(key, bytes, mime, sha256) {
      try {
        const existing = await send(abortSignal => client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal }));
        if (existing.Metadata?.sha256 !== sha256 || existing.ContentLength !== bytes.length) throw new Error('R2_HASH_CONFLICT');
        return;
      } catch (e: any) { if (e?.$metadata?.httpStatusCode !== 404) throw e; }
      await send(abortSignal => client.send(new PutObjectCommand({
        Bucket: bucket, Key: key, Body: bytes, ContentType: mime, Metadata: { sha256 },
        CacheControl: key.startsWith('tmp/') ? 'no-store' : 'public, max-age=31536000, immutable',
      }), { abortSignal }));
    },
    async get(key) {
      return send(async (abortSignal, checkTime) => {
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal });
        return readObject(result, abortSignal, checkTime);
      });
    },
    async remove(key) {
      await send(abortSignal => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), { abortSignal }));
    },
  };
}
