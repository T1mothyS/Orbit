import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const bootApplication = `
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
`;
function runMediaFixture(engines: Record<string, string | null>, body: string, startup = bootApplication) {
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
    ${startup}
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

// The SDK and all command bodies below are local. No credential lookup or traffic.
const delayedR2 = `
  class Command { constructor(input) { this.input = input; } }
  export class HeadObjectCommand extends Command {}
  export class PutObjectCommand extends Command {}
  export class GetObjectCommand extends Command {}
  export class DeleteObjectCommand extends Command {}
  export class S3Client {
    send(command, { abortSignal }) {
      return globalThis.handle(command.constructor.name, command.input.Key, abortSignal);
    }
  }
`;
function runR2Fixture(body: string) {
  runMediaFixture({ sharp: null, '@aws-sdk/client-s3': delayedR2 }, timerFixture + body,
    "const { configuredR2 } = await import('./server/digest-v2-media.ts');");
}
const timerFixture = `
  const { mock } = await import('node:test');
  const { setImmediate: nextTurn } = await import('node:timers/promises');
  const timeout = 20_000;
  const bytes = Buffer.from('image');
  const put = key => storage.put(key, bytes, 'image/jpeg', 'fixture-sha');
  const missing = () => Promise.reject(Object.assign(new Error('absent'), { $metadata: { httpStatusCode: 404 } }));
  globalThis.handle = async () => ({});
  await storage.remove('warm-up');
  const watch = job => {
    let result = 'waiting';
    job.then(() => { result = 'complete'; }, error => { result = error.message; });
    return () => result;
  };
  mock.timers.enable({ apis: ['setTimeout'] });
`;

for (const operation of ['HeadObjectCommand', 'PutObjectCommand', 'GetObjectCommand', 'DeleteObjectCommand']) {
  test('R2 discards late ' + operation + ' when the SDK ignores cancellation', () => {
    runR2Fixture(`
      const operation = '${operation}';
      let pendingSignal, finish, fail, destroyed = 0;
      const calls = [];
      globalThis.handle = async (name,key,signal) => {
        calls.push(name);
        if (key === 'next') return {};
        if (operation === 'PutObjectCommand' && name === 'HeadObjectCommand') return missing();
        assert.equal(name, operation);
        pendingSignal = signal;
        return new Promise((resolve,reject) => { finish = resolve; fail = reject; });
      };
      const work = watch(operation === 'DeleteObjectCommand' ? storage.remove('k') :
        operation === 'GetObjectCommand' ? storage.get('k') : put('k'));
      await nextTurn();
      mock.timers.tick(timeout - 1); await nextTurn();
      assert.equal(work(), 'waiting');
      assert.equal(pendingSignal.aborted, false);
      mock.timers.tick(1); await nextTurn();
      assert.equal(work(), 'R2_TIMEOUT');
      assert.equal(pendingSignal.aborted, true);
      if (operation === 'HeadObjectCommand') fail({ $metadata: { httpStatusCode: 404 } });
      else if (operation === 'DeleteObjectCommand') fail(new Error('late'));
      else finish({ Body: { destroy() { destroyed++; } } });
      await nextTurn();
      assert.equal(work(), 'R2_TIMEOUT');
      assert.equal(destroyed, operation === 'GetObjectCommand' ? 1 : 0);
      assert.deepEqual(calls, operation === 'PutObjectCommand' ? ['HeadObjectCommand', operation] : [operation]);
      await storage.remove('next');
      mock.timers.reset();
    `);
  });
}

test('R2 counts body reads against the GET deadline and stops a stalled iterator', () => {
  runR2Fixture(`
    let finish, resume, destroyed = 0, reads = 0, requestSignal;
    globalThis.handle = async (_,__,signal) => {
      requestSignal = signal;
      return new Promise(resolve => { finish = resolve; });
    };
    const work = watch(storage.get('k'));
    await nextTurn();
    mock.timers.tick(timeout - 5);
    finish({ Body: {
      destroy() { destroyed++; },
      async *[Symbol.asyncIterator]() {
        reads++; yield bytes;
        reads++; yield await new Promise(resolve => { resume = resolve; });
        reads++; yield bytes;
      },
    } });
    await nextTurn(); assert.equal(reads, 2); assert.equal(work(), 'waiting');
    mock.timers.tick(5); await nextTurn();
    assert.equal(work(), 'R2_TIMEOUT');
    assert(requestSignal.aborted);
    assert.equal(destroyed, 1);
    resume(bytes); await nextTurn();
    assert.equal(reads, 2); assert.equal(destroyed, 1);
    mock.timers.reset();
  `);
});

test('R2 rejects invalid lengths, truncation and oversized responses while releasing the body', () => {
  runR2Fixture(`
    for (const length of [5 * 1024 * 1024 + 1, -1, NaN, 1.5, '5', 1, 6]) {
      let destroyed = 0;
      globalThis.handle = async () => ({ ContentLength: length, Body: {
        destroy() { destroyed++; },
        async *[Symbol.asyncIterator]() { yield bytes; },
      } });
      await assert.rejects(storage.get('invalid'), /R2_OBJECT_INVALID/);
      assert.equal(destroyed, 1);
    }
    const received = [];
    globalThis.handle = async (_,__,signal) => {
      received.push(signal);
      return { ContentLength: bytes.length, Body: [bytes] };
    };
    assert.deepEqual(await storage.get('ok'), bytes);
    mock.timers.tick(timeout); assert(!received[0].aborted);
    mock.timers.reset();
  `);
});

test('draining storage after a missing R2 object prevents a subsequent PUT', () => {
  runR2Fixture(`
    const maintenance = await import('./server/runtime/maintenance.ts');
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
    const calls = [];
    let drain;
    globalThis.handle = async name => {
      calls.push(name);
      if (name === 'HeadObjectCommand') {
        drain = maintenance.enterMaintenance();
        return missing();
      }
      return {};
    };
    const result = watch(maintenance.runWriter(() => put('pending')));
    await nextTurn();
    await drain;
    try {
      assert.deepEqual(calls, ['HeadObjectCommand']);
      assert.equal(result(), 'Orbit 正在维护，请稍后重试');
      assert.equal(maintenance.maintenanceStatus().activeWriters, 0);
    } finally { await maintenance.exitMaintenance(); }
    globalThis.handle = async name => { calls.push(name); if (name === 'HeadObjectCommand') return missing(); return {}; };
    await put('pending');
    assert.deepEqual(calls, ['HeadObjectCommand', 'HeadObjectCommand', 'PutObjectCommand']);
    mock.timers.reset();
  `);
});

test('a maintenance drain after R2 handoff stops a digest media batch before the next image', () => {
  runMediaFixture({ '@aws-sdk/client-s3': delayedR2 }, `
    const maintenance = await import('./server/runtime/maintenance.ts');
    const content = {
      date: '2026-12-01', stories: [], market: [], macro: [],
      evidence: [{ id: 'e', url: 'https://content.example.com/story' }],
      media: ['Company', 'International'].map((category, i) => ({
        id: 'm' + i, url: 'https://images.example.com/cover' + i, evidence_id: 'e', category,
      })),
    };
    const calls = [];
    let drain;
    globalThis.handle = async name => {
      calls.push(name);
      if (name === 'HeadObjectCommand') throw Object.assign(new Error('missing'), { $metadata: { httpStatusCode: 404 } });
      drain ??= maintenance.enterMaintenance();
      return {};
    };
    const result = await maintenance.runWriter(() => prepareDigestMedia(content, { mode: 'shadow', rules: [] }))
      .then(() => 'unexpected-success', error => error.code);
    await drain;
    try {
      assert.deepEqual(calls, ['HeadObjectCommand', 'PutObjectCommand']);
      assert.equal(result, 'ORBIT_MAINTENANCE');
      assert.equal(maintenance.maintenanceStatus().activeWriters, 0);
    } finally { await maintenance.exitMaintenance(); }
  `);
});

test('R2 preserves unknown-length fragmented binary input, including empty chunks', () => {
  runR2Fixture(`
    const expected = Buffer.alloc(2048);
    for (let i = 0; i < expected.length; ++i) expected[i] = i % 256;
    globalThis.handle = async () => ({ Body: {
      async *[Symbol.asyncIterator]() {
        for (const value of expected) {
          yield new Uint8Array(0);
          yield Uint8Array.of(value);
        }
      },
    } });
    assert.deepEqual(await storage.get('unknown-size'), expected);
    mock.timers.reset();
  `);
});

test('an R2 timeout does not advertise a late upload and retains the local mirror', () => {
  runMediaFixture({ '@aws-sdk/client-s3': delayedR2 }, timerFixture + `
    const content = {
      date: '2026-12-01', stories: [], market: [], macro: [],
      evidence: [{ id: 'e', url: 'https://content.example.com/story' }],
      media: [{ id: 'm', url: 'https://images.example.com/cover', evidence_id: 'e', category: 'Company' }],
    };
    const { dailyReportMediaRoot } = await import('./server/daily-report-media-service.ts');
    const path = await import('node:path');
    const { createHash } = await import('node:crypto');
    let started, finish, sent = 0;
    const ready = new Promise(resolve => { started = resolve; });
    globalThis.handle = (name,k,signal) => {
      if (name === 'HeadObjectCommand') return missing();
      assert.equal(name, 'PutObjectCommand');
      sent++; started(signal);
      return new Promise(resolve => { finish = resolve; });
    };
    const task = prepareDigestMedia(content, { mode: 'shadow', rules: [] });
    const signal = await ready;
    mock.timers.tick(timeout);
    const [image] = await task;
    assert(signal.aborted);
    assert.equal(image.failure, 'R2_UPLOAD_FAILED');
    assert.equal(image.failureStage, 'storage');
    assert.equal(image.publicUrl, '');
    const file = path.join(dailyReportMediaRoot(), image.filename);
    assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), image.sha256);
    finish({}); await nextTurn();
    assert.equal(image.publicUrl, ''); assert.equal(sent, 1);
    mock.timers.reset();
  `);
});

test('an overdue R2 result cannot win while the timeout callback is queued', () => {
  runR2Fixture(`
    let now = 10;
    mock.method(performance, 'now', () => now);
    for (const step of ['head', 'put', 'get', 'body', 'delete']) {
      let released = 0, reads = 0, lastSignal;
      const sent = [];
      globalThis.handle = async (name, _, signal) => {
        sent.push(name); lastSignal = signal;
        if (step === 'put' && name === 'HeadObjectCommand') return missing();
        if (step !== 'body') now += timeout;
        if (step === 'head' && name === 'HeadObjectCommand') return missing();
        if (name === 'GetObjectCommand') return { Body: {
          destroy() { released++; },
          async *[Symbol.asyncIterator]() { reads++; now += timeout; yield bytes; reads++; },
        } };
        return {};
      };
      const job = step === 'head' || step === 'put' ? put('late') : step === 'delete' ? storage.remove('late') : storage.get('late');
      await assert.rejects(job, /R2_TIMEOUT/);
      assert(lastSignal.aborted);
      if (step === 'head') assert.deepEqual(sent, ['HeadObjectCommand']);
      if (step === 'get' || step === 'body') {
        assert.equal(released, 1);
        assert.equal(reads, step === 'get' ? 0 : 1);
      }
    }
    mock.restoreAll();
  `);
});

test('R2 releases blocked iterators and web readers without waiting for cleanup', () => {
  runR2Fixture(`
    let returned = 0, cancelled = 0;
    const stalled = () => new Promise(() => {});
    const stream = new ReadableStream({ cancel() { cancelled++; return stalled(); } });
    const iterable = { [Symbol.asyncIterator]() {
      return { next: stalled, return() { returned++; return stalled(); } };
    } };
    globalThis.handle = async (_, key) => ({ Body: key === 'stream' ? stream : iterable });
    const requests = [watch(storage.get('stream')), watch(storage.get('iterator'))];
    await nextTurn();
    assert(stream.locked);
    mock.timers.tick(timeout); await nextTurn();
    assert.deepEqual(requests.map(read => read()), ['R2_TIMEOUT', 'R2_TIMEOUT']);
    assert.equal(returned, 1);
    assert.equal(cancelled, 1);
    assert.equal(stream.locked, false);
    mock.timers.reset();
  `);
});

test('R2 rejects non-iterable bodies as invalid objects', () => {
  runR2Fixture(`
    let destroyed = 0;
    globalThis.handle = async () => ({ Body: { destroy() { destroyed++; } } });
    await assert.rejects(storage.get('invalid'), /R2_OBJECT_INVALID/);
    assert.equal(destroyed, 1);
    mock.timers.reset();
  `);
});

test('a digest drain prevents another DNS lookup on redirect and a request after DNS', () => {
  runMediaFixture({ '@aws-sdk/client-s3': delayedR2 }, `
    const maintenance = await import('./server/runtime/maintenance.ts');
    const content = {
      date: '2026-12-01', stories: [], market: [], macro: [],
      evidence: [{ id: 'e', url: 'https://content.example.com/story' }],
      media: [{ id: 'm', url: 'https://images.example.com/a', evidence_id: 'e', category: 'Company' }],
    };
    const rules = [{ pageHost: 'content.example.com', imageHosts: ['images.example.com'], policy: 'LICENSED', licenseRef: 'test' }];
    for (const stage of ['redirect', 'dns']) {
      const calls = [];
      let drain;
      const fetchOptions = {
        lookup: async () => {
          calls.push('dns');
          if (stage === 'dns') drain ??= maintenance.enterMaintenance();
          return [{ address: '8.8.8.8', family: 4 }];
        },
        fetcher: async u => {
          calls.push(u.pathname);
          drain ??= maintenance.enterMaintenance();
          return new Response(null, { status: 302, headers: { location: '/b' } });
        },
      };
      const job = maintenance.runWriter(() => prepareDigestMedia(content, { mode: 'shadow', rules, fetchOptions }));
      await assert.rejects(job, { code: 'ORBIT_MAINTENANCE' });
      await drain;
      try {
        assert.deepEqual(calls, stage === 'dns' ? ['dns'] : ['dns', '/a']);
        assert.equal(maintenance.maintenanceStatus().activeWriters, 0);
      } finally { await maintenance.exitMaintenance(); }
    }
  `);
});

test('early R2 rejection handles a Node reader error during asynchronous destroy', () => {
  runR2Fixture(`
    const { Readable } = await import('node:stream');
    let reads = 0, closed = 0;
    const body = new Readable({
      read() { reads++; this.push(null); },
      destroy(_, done) { setImmediate(() => done(new Error('fixture transport close failed'))); },
    });
    body.on('close', () => closed++);
    globalThis.handle = async () => ({ Body: body, ContentLength: 6 * 1024 * 1024 });
    await assert.rejects(storage.get('invalid'), /R2_OBJECT_INVALID/);
    await nextTurn(); await nextTurn();
    assert.equal(closed, 1);
    assert.equal(reads, 0);
    assert.equal(body.listenerCount('error'), 0);
    mock.timers.reset();
  `);
});
