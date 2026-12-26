import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

function runMediaFixture(engines: Record<string, string | null>, body: string) {
  const root = createTemporaryFixture('orbit-optional-media-');
  const loads = path.join(root, 'loads.txt');
  const hook = `
    import { appendFileSync } from 'node:fs';
    const engines = ${JSON.stringify(engines)};
    export async function resolve(name, context, next) {
      if (Object.hasOwn(engines, name)) {
        appendFileSync(${JSON.stringify(loads)}, name + '\\n');
        if (!engines[name]) throw new Error('fixture module unavailable: ' + name);
        return { url: 'data:text/javascript,' + encodeURIComponent(engines[name]), shortCircuit: true };
      }
      return next(name, context);
    }
  `;
  const script = `
    import { register } from 'node:module';
    import assert from 'node:assert/strict';
    import net from 'node:net';
    import fs from 'node:fs';
    let external = 0;
    net.Socket.prototype.connect = globalThis.fetch = () => { external++; throw new Error('external connection forbidden'); };
    register(${JSON.stringify('data:text/javascript,' + encodeURIComponent(hook))});
    const loads = () => fs.existsSync(${JSON.stringify(loads)})
      ? fs.readFileSync(${JSON.stringify(loads)}, 'utf8').trim().split('\\n') : [];
    const { initializeServer } = await import('./server/application.ts');
    await initializeServer();
    const { configuredR2, transformDigestImage, prepareDigestMedia } = await import('./server/digest-v2-media.ts');
    const { getProfile, saveAvatar } = await import('./server/orbit-profile.ts');
    const { probeCapability } = await import('./server/ai-capability-probe.ts');
    const db = await import('./server/db.ts');
    const now = new Date().toISOString();
    const owner = 'fixture-owner';
    db.createUser({ id: owner, email: 'media@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0,
      created_at: now, updated_at: now });
    assert.deepEqual(loads(), []);
    assert.equal(configuredR2(), null);
    process.env.DIGEST_R2_BUCKET = 'synthetic-bucket';
    assert.throws(() => configuredR2(), /R2_CONFIGURATION_INVALID/);
    process.env.DIGEST_R2_ACCOUNT_ID = 'a'.repeat(32);
    process.env.DIGEST_R2_PUBLIC_ORIGIN = 'https://media.example.com';
    assert.throws(() => configuredR2(), /R2_CREDENTIALS_MISSING/);
    process.env.DIGEST_R2_ACCESS_KEY_ID = 'fixture';
    process.env.DIGEST_R2_SECRET_ACCESS_KEY = 'fixture';
    const storage = configuredR2();
    assert.equal(storage.origin, 'https://media.example.com');
    assert.deepEqual(loads(), []);
    ${body}
    assert.equal(external, 0);
  `;
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    encoding: 'utf8', timeout: 45_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: root, TMPDIR: root, HOME: root,
      NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false', DATA_DIR: path.join(root, 'data') },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr.replace(/data:text\/javascript,[^\s]+/g, '<fixture>').slice(-1200));
}

test('image and object storage outages spare the core, invalid inputs, cancellations and profile state', () => {
  runMediaFixture({ sharp: null, '@aws-sdk/client-s3': null }, `
    assert.equal(getProfile(owner).avatarId, null);
    await assert.rejects(saveAvatar(owner, { mimeType: 'image/png', base64: 'AAAA' }), /内容与文件类型/);
    const controller = new AbortController();
    const provider = { generate: async () => { throw new Error('unexpected provider'); } };
    controller.abort();
    await assert.rejects(probeCapability(provider, owner, 'synthetic', 'images', controller), { name: 'AbortError' });
    assert.deepEqual(loads(), []);
    const failed = { code: 'OPTIONAL_MODULE_UNAVAILABLE' };
    const bytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    await assert.rejects(saveAvatar(owner, { mimeType: 'image/png', base64: bytes.toString('base64') }), failed);
    assert.equal(getProfile(owner).avatarId, null);
    await assert.rejects(transformDigestImage(bytes), failed);
    assert.deepEqual([...new Set(loads())], ['sharp']);
    await assert.rejects(storage.put('fixture', bytes, 'image/png', 'unused'), failed);
    await assert.rejects(storage.get('fixture'), failed);
    await assert.rejects(storage.remove('fixture'), failed);
    assert.ok(loads().includes('@aws-sdk/client-s3'));
    assert.equal(db.getUserById(owner).id, owner);
  `);
});

test('R2 loads on first object use, keeps each batch isolated and preserves the storage protocol', () => {
  const sdk = `
    class Command { constructor(input) { this.input = input; } }
    export class HeadObjectCommand extends Command {}
    export class PutObjectCommand extends Command {}
    export class GetObjectCommand extends Command {}
    export class DeleteObjectCommand extends Command {}
    export class S3Client {
      constructor(options) {
        if (options.maxAttempts !== 2 || options.region !== 'auto') throw new Error('invalid options');
        this.owner = options.endpoint.split('.')[0];
        clients.push(this.owner);
      }
      async send(command, options) {
        if (!(options.abortSignal instanceof AbortSignal) || options.abortSignal.aborted) throw new Error('missing timeout');
        const input = command.input;
        const id = [this.owner, input.Bucket, input.Key].join('/');
        requests.push([command.constructor.name, id]);
        if (input.Key === 'forbidden') throw Object.assign(new Error('denied'), { $metadata: { httpStatusCode: 403 } });
        if (command instanceof PutObjectCommand) {
          const { Metadata, Body, CacheControl } = input;
          objects.set(id, { Metadata, Body: [Body], ContentLength: Body.length, CacheControl });
        } else if (command instanceof DeleteObjectCommand) {
          objects.delete(id);
        } else if (objects.has(id)) {
          return objects.get(id);
        } else {
          throw Object.assign(new Error('missing'), { $metadata: { httpStatusCode: 404 } });
        }
      }
    }
  `;
  runMediaFixture({ sharp: null, '@aws-sdk/client-s3': sdk }, `
    globalThis.clients = [];
    globalThis.objects = new Map();
    globalThis.requests = [];
    const a = 'https://' + 'a'.repeat(32);
    const b = 'https://' + 'b'.repeat(32);
    process.env.DIGEST_R2_ACCOUNT_ID = 'b'.repeat(32);
    process.env.DIGEST_R2_BUCKET = 'another';
    const other = configuredR2();
    assert.deepEqual(loads(), []);
    const key = 'published/file.jpg';
    const bytes = Buffer.from('fixture');
    await Promise.all([
      storage.put(key, bytes, 'image/jpeg', 'first'),
      storage.put('tmp/file.jpg', bytes, 'image/jpeg', 'temp'),
      other.put(key, bytes, 'image/jpeg', 'second'),
    ]);
    assert.deepEqual(clients.sort(), [a, b]);
    assert.deepEqual([...new Set(loads())], ['@aws-sdk/client-s3']);
    const first = a + '/synthetic-bucket/';
    assert.equal(objects.get(first + key).Metadata.sha256, 'first');
    assert.equal(objects.get(first + key).CacheControl, 'public, max-age=31536000, immutable');
    assert.equal(objects.get(first + 'tmp/file.jpg').CacheControl, 'no-store');
    assert.equal(objects.get(b + '/another/' + key).Metadata.sha256, 'second');
    assert.deepEqual(await storage.get(key), bytes);
    await storage.put(key, bytes, 'image/jpeg', 'first');
    await assert.rejects(storage.put(key, bytes, 'image/jpeg', 'changed'), /R2_HASH_CONFLICT/);
    await assert.rejects(storage.put(key, Buffer.alloc(3), 'image/jpeg', 'first'), /R2_HASH_CONFLICT/);
    await assert.rejects(storage.put('forbidden', bytes, 'image/jpeg', 'first'), /denied/);
    assert.equal(requests.filter(([op]) => op === 'PutObjectCommand').length, 3);
    let stopped = 0;
    objects.set(first + 'large', { Body: {
      async *[Symbol.asyncIterator]() { yield Buffer.alloc(5 * 1024 * 1024); yield Buffer.from([1]); },
      destroy() { stopped++; },
    } });
    await assert.rejects(storage.get('large'), /R2_OBJECT_INVALID/);
    assert.equal(stopped, 1);
    await storage.remove(key);
    await assert.rejects(storage.get(key), /missing/);
    assert.deepEqual(await other.get(key), bytes);
    assert.equal(clients.length, 2);
  `);
});

test('a cancelled upload does not resume or stop a different request sharing the image import', () => {
  runMediaFixture({ sharp: `
    globalThis.started();
    await globalThis.pause;
    export default function sharp(input) {
      pipelineCalls++;
      if (input.create?.width !== 8) throw Error('unexpected upload');
      return { png() { return this; }, async toBuffer() { return Buffer.from('fixture'); } };
    }
  ` }, `
    const { uploadCheckinPhoto } = await import('./server/checkin-photos.ts');
    const { listAttachments } = await import('./server/activity-store.ts');
    const controller = new AbortController();
    const pending = new Promise(resolve => { globalThis.started = resolve; });
    globalThis.pause = new Promise(resolve => { globalThis.resume = resolve; });
    globalThis.pipelineCalls = 0;
    const upload = uploadCheckinPhoto(owner, {
      name: 'example.png', mime: 'image/png',
      base64: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'),
    }, controller.signal);
    await pending;
    const probe = probeCapability({ generate: async () => 'red' }, owner, 'fixture', 'images', new AbortController());
    controller.abort();
    await assert.rejects(upload, { name: 'AbortError' });
    assert.equal(pipelineCalls, 0);
    resume();
    await probe;
    assert.equal(pipelineCalls, 1);
    assert.deepEqual(loads(), ['sharp']);
    assert.deepEqual(listAttachments(owner), []);
  `);
});

test('a local digest fallback needs no R2 and a missing R2 client cannot publish a hosted URL', () => {
  runMediaFixture({ '@aws-sdk/client-s3': null }, `
    const content = {
      date: '2026-12-01', stories: [], market: [], macro: [],
      evidence: [{ id: 'e', url: 'https://content.example.com/story' }],
      media: [{ id: 'm', url: 'https://images.example.com/cover', evidence_id: 'e', category: 'Company' }],
    };
    const options = { mode: 'shadow', rules: [] };
    process.env.APP_URL = 'https://site.example.com';
    process.env.DIGEST_V2_MEDIA_STORE = 'local';
    const [local] = await prepareDigestMedia(content, options);
    assert.equal(local.fallback, true);
    assert.equal(local.publicUrl, 'https://site.example.com/daily-report-media/' + local.filename);
    assert.equal(local.failure, 'LICENSE_NOT_APPROVED');
    assert.deepEqual(loads(), []);
    delete process.env.DIGEST_V2_MEDIA_STORE;
    const [missing] = await prepareDigestMedia(content, options);
    assert.equal(missing.failure, 'R2_UPLOAD_FAILED');
    assert.equal(missing.failureStage, 'storage');
    assert.equal(missing.publicUrl, '');
    assert.equal(missing.sha256, local.sha256);
    assert.ok(loads().includes('@aws-sdk/client-s3'));
  `);
});
