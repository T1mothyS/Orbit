import { S3Client, HeadObjectCommand, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';

export interface ObjectStorage {
  origin: string;
  put(key: string, bytes: Buffer, mime: string, sha256: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

export function createR2Client(config: {
  bucket: string; account: string; origin: string; accessKeyId: string; secretAccessKey: string;
}): ObjectStorage {
  const { bucket, account, origin, accessKeyId, secretAccessKey } = config;
  if (![HeadObjectCommand, PutObjectCommand, GetObjectCommand, DeleteObjectCommand].every(command => typeof command === 'function')) {
    throw new Error('Incomplete object storage client');
  }
  const client = new S3Client({ region: 'auto', endpoint: `https://${account}.r2.cloudflarestorage.com`, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 2 });
  const send = (command: any) => client.send(command, { abortSignal: AbortSignal.timeout(20_000) });
  return {
    origin,
    async put(key, bytes, mime, sha256) {
      try {
        const existing: any = await send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        if (existing.Metadata?.sha256 !== sha256 || existing.ContentLength !== bytes.length) throw new Error('R2_HASH_CONFLICT');
        return;
      } catch (e: any) { if (e?.$metadata?.httpStatusCode !== 404) throw e; }
      await send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: mime, Metadata: { sha256 }, CacheControl: key.startsWith('tmp/') ? 'no-store' : 'public, max-age=31536000, immutable' }));
    },
    async get(key) {
      const result: any = await send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!result.Body || result.ContentLength > 5 * 1024 * 1024) throw new Error('R2_OBJECT_INVALID');
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of result.Body) {
        size += chunk.length;
        if (size > 5 * 1024 * 1024) { result.Body.destroy(); throw new Error('R2_OBJECT_INVALID'); }
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    },
    async remove(key) { await send(new DeleteObjectCommand({ Bucket: bucket, Key: key })); },
  };
}
