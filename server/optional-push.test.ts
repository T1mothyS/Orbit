import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

function runPushFixture(app: string | null, messaging: string | null, body: string) {
  const root = createTemporaryFixture('orbit-push-engine-');
  const loads = path.join(root, 'loads.txt');
  const hook = `
    import { appendFileSync } from 'node:fs';
    const fixtures = ${JSON.stringify({ 'firebase-admin/app': app, 'firebase-admin/messaging': messaging })};
    export async function resolve(name, context, next) {
      if (!Object.hasOwn(fixtures, name)) return next(name, context);
      appendFileSync(${JSON.stringify(loads)}, name + '\\n');
      if (!fixtures[name]) throw new Error('fixture module unavailable: ' + name);
      return { url: 'data:text/javascript,' + encodeURIComponent(fixtures[name]), shortCircuit: true };
    }
  `;
  const script = `
    import { register } from 'node:module';
    import { randomUUID } from 'node:crypto';
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import net from 'node:net';
    let external = 0;
    net.Socket.prototype.connect = globalThis.fetch = () => { external++; throw new Error('external connection forbidden'); };
    register(${JSON.stringify('data:text/javascript,' + encodeURIComponent(hook))});
    const loads = () => fs.existsSync(${JSON.stringify(loads)})
      ? fs.readFileSync(${JSON.stringify(loads)}, 'utf8').trim().split('\\n') : [];
    const { initializeServer } = await import('./server/application.ts');
    await initializeServer();
    const db = await import('./server/db.ts');
    const push = await import('./server/android-push.ts');
    const stamp = new Date().toISOString();
    const owner = 'fixture-owner';
    db.createUser({ id: owner, email: 'push@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0,
      created_at: stamp, updated_at: stamp });
    const device = () => push.registerDevice(owner, { installationId: randomUUID(), installationKey: randomUUID(),
      fid: randomUUID().replaceAll('-', '').slice(0, 22), version: '0.77.0', label: 'fixture', permission: true });
    const current = device();
    assert.equal(push.pushConfigured(), false);
    assert.throws(() => push.queuePushTest(owner, current.id), /FCM 尚未配置/);
    assert.deepEqual(loads(), []);

    const file = ${JSON.stringify(path.join(root, 'fixture.json'))};
    fs.writeFileSync(file, JSON.stringify({ fixture: true }));
    process.env.FIREBASE_SERVICE_ACCOUNT_FILE = file;
    assert.deepEqual(await push.processPushQueue(), { sent: 0, failed: 0 });
    assert.deepEqual(loads(), []);
    const { id } = push.queuePushTest(owner, current.id);
    const result = () => push.pushResult(owner, id);
    globalThis.calls = [];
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

const app = `
  const apps = [];
  export function cert(input) { if (!input.fixture) throw Error('invalid'); calls.push('cert'); return {}; }
  export function getApps() { return apps; }
  export function initializeApp(options, name) { calls.push('init'); apps.push({ name }); return apps[0]; }
`;
const messaging = `
  export function getMessaging(app) {
    if (app.name !== 'orbit-android') throw Error('app name');
    return { async send(message) { calls.push(message.data.notificationId); return 'fixture-accepted'; } };
  }
`;

test('an unavailable push engine leaves the core available and records no external handoff', () => {
  runPushFixture(app, null, `
    assert.deepEqual(await push.processPushQueue(undefined, id), { sent: 0, failed: 1 });
    const row = result();
    assert.equal(row.error, 'configuration_invalid');
    assert.equal(row.attemptHistory[0].outcome, 'not_submitted');
    assert.equal(row.attemptHistory[0].submittedAt, null);
    assert.equal(row.acceptedAt, null);
    assert.equal(row.uncertain, false);
    assert.ok(row.nextRetryAt);
    assert.deepEqual(calls, []);
    assert.ok(loads().includes('firebase-admin/messaging'));
    assert.equal(db.getUserById(owner).id, owner);
  `);
});

test('device revocation during first load precedes any claim or credential use', () => {
  runPushFixture(app, `globalThis.started(); await globalThis.paused;` + messaging, `
    const ready = new Promise(resolve => { globalThis.started = resolve; });
    globalThis.paused = new Promise(resolve => { globalThis.resume = resolve; });
    const delivery = push.processPushQueue(undefined, id);
    await ready;
    assert.deepEqual(result().attemptHistory, []);
    assert.deepEqual(await push.processPushQueue(undefined, id), { sent: 0, failed: 0 });
    push.revokeDevice(owner, current.id);
    resume();
    assert.equal((await delivery).sent, 0);
    assert.deepEqual(result().attemptHistory, []);
    assert.deepEqual(calls, []);

    const another = device();
    const next = push.queuePushTest(owner, another.id).id;
    assert.deepEqual(await push.processPushQueue(undefined, next), { sent: 1, failed: 0 });
    assert.deepEqual(calls, ['cert', 'init', next]);
    const accepted = push.pushResult(owner, next);
    assert.equal(accepted.attemptHistory[0].outcome, 'accepted');
    assert.equal(accepted.acceptedBy, 'fcm');
    assert.equal(accepted.receipt, 'fixture-accepted');
    assert.deepEqual(await push.processPushQueue(undefined, next), { sent: 0, failed: 0 });
    assert.deepEqual(calls, ['cert', 'init', next]);
    assert.equal(loads().length, 2);
  `);
});

test('an injected sender never requests Firebase engines or reads service configuration', () => {
  runPushFixture(null, null, `
    fs.unlinkSync(file);
    push.setPushSender(async message => { calls.push(message.data.notificationId); return 'injected'; });
    assert.deepEqual(await push.processPushQueue(undefined, id), { sent: 1, failed: 0 });
    assert.deepEqual(calls, [id]);
    assert.deepEqual(loads(), []);
  `);
});

test('a delivery expiring while the SDK loads is suppressed without an attempt', () => {
  runPushFixture(app, `globalThis.started(); await globalThis.paused;` + messaging, `
    const ready = new Promise(resolve => { globalThis.started = resolve; });
    globalThis.paused = new Promise(resolve => { globalThis.resume = resolve; });
    const time = new Date();
    const work = push.processPushQueue(time, id);
    await ready;
    assert.equal(result().attempts, 0);
    time.setTime(time.getTime() + 6 * 60_000);
    resume();
    assert.deepEqual(await work, { sent: 0, failed: 0 });
    assert.equal(result().attempts, 0);
    assert.equal(result().error, 'expired');
    assert.deepEqual(calls, []);
  `);
});

test('late configuration removal prevents a handoff and real provider errors retain their own classification', () => {
  const transient = `
    globalThis.started();
    await globalThis.paused;
    export function getMessaging() {
      return { async send(message) {
        calls.push(message.data.notificationId);
        throw Object.assign(Error('fixture failure'), { code: 'messaging/server-unavailable' });
      } };
    }
  `;
  runPushFixture(app, transient, `
    const ready = new Promise(resolve => { globalThis.started = resolve; });
    globalThis.paused = new Promise(resolve => { globalThis.resume = resolve; });
    const work = push.processPushQueue(undefined, id);
    await ready;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_FILE;
    resume();
    assert.deepEqual(await work, { sent: 0, failed: 1 });
    assert.equal(result().attemptHistory[0].outcome, 'not_submitted');
    assert.equal(result().error, 'configuration_missing');
    assert.deepEqual(calls, []);
    process.env.FIREBASE_SERVICE_ACCOUNT_FILE = file;
    await push.processPushQueue(new Date(result().nextRetryAt), id);
    assert.deepEqual(calls, ['cert', 'init', id]);
    assert.equal(result().attemptHistory[1].outcome, 'rejected');
    assert.equal(result().error, 'messaging/server-unavailable');
    assert.equal(result().acceptedAt, null);
  `);
});
