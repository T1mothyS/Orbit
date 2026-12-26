import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createRuntime } from './runtime/bootstrap.js';
import { createJobRunner } from './runtime/job-runner.js';
import { writerRouter } from './runtime/http-writers.js';
import { coordinateMaintenance, maintenanceStatus } from './runtime/maintenance.js';

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const fixture = fileURLToPath(new URL('./maintenance-lock.fixture.ts', import.meta.url));

function dataDirectory(t: { after: (callback: () => void) => void }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-maintenance-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'operations'));
  fs.writeFileSync(path.join(root, 'operations', 'synthetic-lock-fixture'), 'test');
  return root;
}

function startChild(root: string, administrator = false) {
  const child = fork(fixture, [], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot,
      PORT: '0', DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false',
      ...(administrator ? { ORBIT_MAINTENANCE_TEST_ADMIN: '1', BACKUP_ENCRYPTION_KEY: 'synthetic-archive-key' } : {}),
    },
  });
  let log = '';
  child.stdout?.on('data', data => { log += data.toString(); });
  child.stderr?.on('data', data => { log += data.toString(); });
  const closed = once(child, 'close');
  const outcome = Promise.race([
    once(child, 'message').then(([message]) => ({ message: message as { port: number; token?: string }, log })),
    closed.then(([status]) => ({ message: undefined, log, status })),
  ]);
  return { child, closed, outcome };
}

test('live owner, alias contention, dead-owner races, release, foreign and damaged writers', { timeout: 30000, skip: process.platform === 'win32' }, async t => {
  const root = dataDirectory(t);
  const alias = root + '-alias';
  fs.symlinkSync(root, alias);
  t.after(() => fs.unlinkSync(alias));
  const children: ReturnType<typeof startChild>[] = [];
  const launch = (directory: string) => {
    const current = startChild(directory);
    children.push(current);
    return current;
  };
  const lock = path.join(root, 'operations/data-writer');
  try {
    const first = [launch(root), launch(alias)];
    const results = await Promise.all(first.map(item => item.outcome));
    assert.equal(results.filter(item => item.message).length, 1);
    assert.match(results.find(item => !item.message)!.log, /DATA_DIR_LOCK_BUSY/);
    const live = first[results.findIndex(item => item.message)];
    const additional = await launch(root).outcome;
    assert.match(additional.log, /DATA_DIR_LOCK_BUSY/);
    assert.doesNotMatch(additional.log, /业务数据库初始化完成/);
    live.child.kill('SIGKILL');
    assert.equal((await live.closed)[1], 'SIGKILL');
    assert.equal(fs.existsSync(path.join(lock, '1.released')), false);

    const competing = [launch(root), launch(alias)];
    const resumed = await Promise.all(competing.map(item => item.outcome));
    assert.equal(resumed.filter(item => item.message).length, 1);
    assert.match(resumed.find(item => !item.message)!.log, /DATA_DIR_LOCK_BUSY/);
    const winner = competing[resumed.findIndex(item => item.message)];
    winner.child.kill('SIGTERM');
    assert.equal((await winner.closed)[0], 0);
    assert(fs.existsSync(path.join(lock, '2.released')));

    const reopened = launch(root);
    assert((await reopened.outcome).message);
    reopened.child.kill('SIGTERM');
    assert.equal((await reopened.closed)[0], 0);
    assert(fs.existsSync(path.join(lock, '3.released')));

    const record = JSON.parse(fs.readFileSync(path.join(lock, '3.owner'), 'utf8'));
    const unknown = dataDirectory(t);
    const unknownLock = path.join(unknown, 'operations/data-writer');
    fs.mkdirSync(unknownLock);
    fs.writeFileSync(path.join(unknownLock, '1.owner'), JSON.stringify({ ...record, host: '0'.repeat(64) }));
    assert.match((await launch(unknown).outcome).log, /DATA_DIR_LOCK_FOREIGN_HOST/);
    assert.deepEqual(fs.readdirSync(unknownLock), ['1.owner']);
    fs.writeFileSync(path.join(unknownLock, '1.owner'), '{"pid":');
    assert.match((await launch(unknown).outcome).log, /DATA_DIR_LOCK_INVALID/);
    assert(!fs.existsSync(path.join(unknown, 'chat.db')));
  } finally {
    for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.all(children.map(item => item.closed));
  }
});

test('drained full restore restarts gracefully and keeps the operator maintenance hold', { timeout: 30000 }, async t => {
  const root = dataDirectory(t);
  const children: ReturnType<typeof startChild>[] = [];
  const launch = () => {
    const child = startChild(root, true);
    children.push(child);
    return child;
  };
  const operator = launch();
  try {
    const result = await operator.outcome;
    assert(result.message?.token, result.log);
    const base = 'http://127.0.0.1:' + result.message.port;
    const Authorization = 'Bearer ' + result.message.token;
    const post = (url: string, body: object = {}) => fetch(base + url, {
      method: 'POST', headers: { Authorization, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const exportResponse = await post('/api/admin/backups');
    assert.equal(exportResponse.status, 200);
    const snapshot = await exportResponse.json();
    const archive = await (await fetch(base + '/api/admin/backups/' + snapshot.backup.filename,
      { headers: { Authorization } })).arrayBuffer();
    const restore = (bytes: ArrayBuffer) => fetch(base + '/api/admin/backups/restore', {
      method: 'POST', headers: { Authorization, 'Content-Type': 'application/octet-stream',
        'X-Restore-Confirmation': 'RESTORE AI CALENDAR' }, body: bytes,
    });
    assert.equal((await restore(new ArrayBuffer(0))).status, 503);
    assert.equal((await post('/api/admin/maintenance', { action: 'enter' })).status, 200);
    assert.equal((await restore(new ArrayBuffer(0))).status, 400);
    const restored = await restore(archive);
    assert.equal(restored.status, 200);
    assert.deepEqual(await restored.json(), { success: true, restartRequired: true });
    assert.equal((await operator.closed)[0], 0);
    const next = launch();
    const resumed = await next.outcome;
    assert(resumed.message?.token, resumed.log);
    const ready = await fetch('http://127.0.0.1:' + resumed.message.port + '/api/health');
    assert.equal((await ready.json()).maintenance, 'MAINTENANCE');
    next.child.send('stop');
    assert.equal((await next.closed)[0], 0);
  } finally {
    for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.all(children.map(item => item.closed));
  }
});

test('HTTP and detached jobs drain before snapshot; resume preserves Android, CalDAV and notification behavior', { timeout: 30000 }, async t => {
  const root = dataDirectory({ after() {} });
  Object.assign(process.env, {
    DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false',
    PORT: '0', BACKUP_ENCRYPTION_KEY: 'synthetic-backup-only', SMTP_PASS: 'synthetic-transport-only',
    ORBIT_CREDENTIALS_ENCRYPTION_KEY: 'synthetic-credentials-only',
    CALDAV_BRIDGE_ENABLED: 'true', CALDAV_BRIDGE_WRITE_ENABLED: 'false', CALDAV_BRIDGE_USER_ID: 'operator',
    CALDAV_BRIDGE_CALENDAR_IDS: 'operator:personal', CALDAV_BRIDGE_COLLECTION_URL: 'https://fixture.invalid/calendar/',
    CALDAV_BRIDGE_USERNAME: 'fixture', CALDAV_BRIDGE_PASSWORD: 'fixture-only',
  });
  const app = await import('./application.js');
  const db = await import('./db.js');
  const schedule = await import('./schedule-store.js');
  const activity = await import('./activity-store.js');
  const email = await import('./email-service.js');
  const queue = await import('./notification-service.js');
  const backups = await import('./backup-service.js');
  const ai = await import('./orbit-queue.js');
  const { finishChatReply } = await import('./ai-chat-state.js');
  const orbit = await import('./orbit-store.js');
  const { run } = await import('./database/connection.js');
  const aiArrived = signal();
  const aiContinue = signal();
  const aiResumed = signal();
  const aiStarts: string[] = [];
  ai.setOrbitWorker(async ({userId, body}) => {
    aiStarts.push(body.text);
    if (body.text === 'first') {
      aiArrived.resolve();
      await aiContinue.promise;
    }
    return () => {
      if (body.text === 'second') aiResumed.resolve();
      return finishChatReply(userId, { intent: 'chat', reply: body.text });
    };
  });
  const lateArrived = signal();
  const lateContinue = signal();
  const routeArrived = signal();
  const routeContinue = signal();
  const sendArrived = signal();
  const sendContinue = signal();
  let sendCalls = 0;
  let returnedWithoutReceipt = false;
  email.setEmailTransportForTests({ async sendMail(options) {
    sendCalls++;
    if (sendCalls === 1) {
      sendArrived.resolve();
      await sendContinue.promise;
    }
    if (sendCalls === 3) returnedWithoutReceipt = true;
    return { accepted: [options.to] };
  } });
  const route = writerRouter();
  route.post('/api/synthetic-in-flight', async (_req, res) => {
    routeArrived.resolve();
    await routeContinue.promise;
    schedule.createSchedule({
      id: 'after-client-close', user_id: 'detached-owner', title: 'accepted before maintenance', calendar_id: 'personal',
      type: 'todo', start_time: '2026-12-11T09:00:00', all_day: false, category: 'other', priority: 'medium',
      is_completed: false, is_repeated: false, reminders: [], is_high_risk: false,
    });
    if (!res.destroyed) res.sendStatus(204);
  });
  route.post('/api/synthetic-late', async (_req, res) => {
    lateArrived.resolve();
    await lateContinue.promise;
    if (!res.destroyed) res.sendStatus(204);
  });
  app.app.use(route);
  const ticks: Array<() => Promise<void>> = [];
  let stops = 0;
  const runner = createJobRunner([{ name: 'fixture-notifications', expression: '* * * * *', async run() { await queue.processNotificationQueue(); } }],
    (_name, error) => { throw error; },
    (_job, run) => { ticks.push(run); return { stop() { stops++; }, destroy() {} }; });
  const runtime = createRuntime({ ...app, managedStorage: true, loopbackOnly: true, backgroundJobs: runner,
    runtimeConfig: { PORT: '0', backgroundJobsEnabled: true },
  });
  const server = await runtime.start();
  t.after(async () => {
    routeContinue.resolve();
    sendContinue.resolve();
    aiContinue.resolve();
    lateContinue.resolve();
    coordinateMaintenance({ pause: runner.pause });
    try { await runtime.stop(); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  assert.equal((server.address() as AddressInfo).address, '127.0.0.1');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const now = new Date().toISOString();
  const admin = db.createUser({ id: 'operator', email: 'operator@example.invalid', password_hash: 'synthetic', role: 'admin',
    disabled: 0, created_at: now, updated_at: now });
  const auth = 'Bearer ' + app.signUserToken(admin);
  const get = (url: string) => fetch(base + url, { headers: { Authorization: auth } });
  const post = (url: string, body: object = {}, signal?: AbortSignal) => fetch(base + url, {
    method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const device = { installationId: '10000000-0000-4000-8000-000000000001', installationKey: 'a'.repeat(48),
    fid: 'B'.repeat(22), label: 'phone', permission: true, version: '0.85.2' };
  const registered = await post('/api/android-push/devices', device);
  assert.equal(registered.status, 200);
  const binding = await registered.json();
  const enqueue = (sourceId: string) => activity.enqueueNotification({
    userId: admin.id, sourceType: 'fixture', sourceId, channel: 'email', kind: 'fixture',
    title: 'Synthetic email', body: 'Test', scheduledAt: '2026-01-01T00:00:00Z', dedupeKey: sourceId,
  });
  const conversation = orbit.createConversation(admin.id, 'Synthetic queue');
  for (const name of ['first', 'second']) run(
    "INSERT INTO orbit_requests (id,user_id,conversation_id,state,body,created_at) VALUES (?,?,?,'queued',?,?)",
    ['fixture-' + name, admin.id, conversation.id,
      JSON.stringify({ text: name, targetDate: '2026-12-11', calendarId: 'personal' }), now],
  );
  ai.resumeOrbitQueue();
  await aiArrived.promise;
  const first = enqueue('first-email');
  const second = enqueue('second-email');
  const running = ticks[0]();
  await sendArrived.promise;
  const controller = new AbortController();
  const request = post('/api/synthetic-in-flight', {}, controller.signal).catch(() => {});
  await routeArrived.promise;
  controller.abort();
  await request;

  const entering = post('/api/admin/maintenance', { action: 'enter' });
  for (let i = 0; i < 100 && maintenanceStatus().state !== 'ENTERING_MAINTENANCE'; i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(maintenanceStatus().state, 'ENTERING_MAINTENANCE');
  assert.equal(stops, 1);
  assert.equal((await post('/api/schedules', { title: 'must be blocked' })).status, 503);
  assert.equal((await post('/api/admin/backups')).status, 503);
  await ticks[0]();
  sendContinue.resolve();
  aiContinue.resolve();
  await running;
  assert.equal(maintenanceStatus().state, 'ENTERING_MAINTENANCE', 'disconnected writer still owns work');
  routeContinue.resolve();
  assert.equal((await entering).status, 200);
  assert.equal(maintenanceStatus().state, 'MAINTENANCE');
  assert(schedule.getSchedule('after-client-close'));
  assert.equal(activity.getNotification(first.id)?.status, 'sent');
  assert.equal(activity.getNotification(second.id)?.status, 'pending');
  assert.deepEqual(aiStarts, ['first']);
  assert.equal(orbit.getRequest(admin.id, 'fixture-first')?.state, 'completed');
  assert.equal(orbit.getRequest(admin.id, 'fixture-second')?.state, 'queued');
  assert.equal((await post('/api/android-push/devices', device)).status, 503);
  assert.equal((await post('/api/integrations/caldav/preview')).status, 503);
  assert.equal((await get('/api/admin/backups')).status, 200);
  assert.equal((await get('/api/health')).status, 200);
  assert.throws(() => schedule.deleteSchedule('after-client-close'), /维护/);
  assert.throws(() => backups.createSystemSnapshot(false), /排空/);
  assert.equal((await post('/api/admin/backups')).status, 200);

  assert.equal((await post('/api/admin/maintenance', { action: 'resume' })).status, 200);
  assert.equal(maintenanceStatus().state, 'NORMAL');
  assert.equal(ticks.length, 2);
  await aiResumed.promise;
  assert.deepEqual(aiStarts, ['first', 'second']);
  assert.equal(orbit.getRequest(admin.id, 'fixture-second')?.state, 'completed');
  const after = await post('/api/android-push/devices', device);
  assert.equal(after.status, 200);
  assert.equal((await after.json()).id, binding.id);
  assert.equal((await post('/api/integrations/caldav/preview')).status, 200);
  await ticks[1]();
  assert.equal(sendCalls, 2);
  assert.equal(activity.getNotification(first.id)?.attempts, 1);
  assert.equal(activity.getNotification(second.id)?.status, 'sent');

  const ambiguous = enqueue('accepted-without-receipt');
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (returnedWithoutReceipt && String(to) === path.join(root, 'activity.db')) {
        throw Object.assign(new Error('synthetic receipt EIO'), { code: 'EIO' });
      }
      rename(from, to);
    };
    await ticks[1]();
  } finally { fs.renameSync = rename; }
  assert.equal(activity.getNotification(ambiguous.id)?.status, 'sending');
  assert.equal((await post('/api/admin/maintenance', { action: 'enter' })).status, 200);
  assert.equal((await post('/api/admin/maintenance', { action: 'resume' })).status, 200);
  await ticks.at(-1)!();
  assert.equal(sendCalls, 3, 'a missing receipt never triggers another accepted external delivery');

  const lateController = new AbortController();
  const late = post('/api/synthetic-late', {}, lateController.signal).catch(() => {});
  await lateArrived.promise;
  lateController.abort();
  await late;
  coordinateMaintenance({ drainTimeoutMs: 50 });
  assert.equal((await post('/api/admin/maintenance', { action: 'enter' })).status, 503);
  assert.equal(maintenanceStatus().state, 'FAILED_SAFE');
  assert.equal(maintenanceStatus().activeWriters, 1);
  assert.equal((await post('/api/admin/maintenance', { action: 'resume' })).status, 503);
  assert.equal((await post('/api/admin/backups')).status, 503);
  lateContinue.resolve();
});
