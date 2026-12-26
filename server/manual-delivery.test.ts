import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-manual-delivery-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', BACKUP_ENCRYPTION_KEY: 'synthetic-only',
  SMTP_HOST: 'smtp.163.com', SMTP_PORT: '465', SMTP_PASS: 'synthetic-only', IMAP_PASS: '' });
delete process.env.SMTP_USER;
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const store = await import('./activity-store.js');
const { setEmailTransportForTests } = await import('./email-service.js');
const { processNotificationQueue } = await import('./notification-service.js');
const now = () => new Date().toISOString();
function setup() {
  const id = randomUUID();
  const email = id + '@example.invalid';
  const owner = db.createUser({ id, email, password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: now(), updated_at: now() });
  const preference = db.upsertReminder({ id, user_id: id, enabled: 0, hour: 9, minute: 0, timezone: 'UTC',
    email_enabled: 0, reminder_email: email, created_at: now(), updated_at: now() });
  return { owner, id, email, preference, operationId: randomUUID(),
    actor: { userId: id, authVersion: owner.auth_version ?? 0 },
    rows: () => store.listNotifications(id) };
}

test('one authenticated manual command retains its identity in flight and on a repeated POST', async t => {
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const a = setup(), b = setup();
  const post = async (s: typeof a, key: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/action-center/send-email?userId=${b.id}`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + api.signUserToken(s.owner),
        'Idempotency-Key': key, Connection: 'close' },
    });
    const body = await response.json() as any;
    return { status: response.status, key: response.headers.get('X-Orbit-Operation-Id'), body };
  };
  let resume!: () => void;
  let notify!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const entered = new Promise<void>(resolve => { notify = resolve; });
  const calls: Array<{ to: unknown; trace: unknown }> = [];
  setEmailTransportForTests({ async sendMail(message) {
    calls.push({ to: message.to, trace: message.messageId });
    notify();
    if (calls.length === 1) await wait;
    return { accepted: [message.to] };
  } });
  const first = post(a, a.operationId);
  try {
    await Promise.race([entered, first.then(() => assert.fail('first request did not submit'))]);
    assert.equal(a.rows().length, 1);
    assert.equal(b.rows().length, 0);
    const active = a.rows()[0];
    assert.equal(active.status, 'sending');
    assert.equal(store.notificationReceipt(active.id, a.id)?.state, 'submitting');
    assert.equal((await processNotificationQueue()).claimed, 0);
    const conflict = await post(a, a.operationId.toUpperCase());
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.deliveryId, active.id);
    assert.equal(conflict.key, a.operationId);
    assert.equal(calls.length, 1);
  } finally { resume(); await first; }
  const success = await first;
  assert.equal(success.status, 200);
  assert.equal(success.key, a.operationId);
  assert.equal(success.body.success, true);
  assert.equal(success.body.deliveryId, a.rows()[0].id);
  assert.equal(success.body.inboxVerified, false);
  assert.equal(store.notificationReceipt(success.body.deliveryId, a.id)?.acceptedBy, 'smtp');
  assert.equal(store.notificationReceipt(success.body.deliveryId, b.id), null);
  db.upsertReminder({ ...a.preference, reminder_email: 'changed@example.invalid' });
  const replay = await post(a, a.operationId);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.deliveryId, success.body.deliveryId);
  assert.ok(!JSON.stringify(replay.body).includes('changed@'));
  assert.equal(calls.length, 1);
  const other = await post(b, a.operationId);
  assert.equal(other.status, 200);
  assert.notEqual(other.body.deliveryId, success.body.deliveryId);
  assert.equal((await post(b, 'invalid')).status, 400);
  assert.deepEqual(calls.map(c => c.to), [a.email, b.email]);
  assert.ok(calls.every(c => typeof c.trace === 'string'));
  assert.notEqual(calls[0].trace, calls[1].trace);
});

for (const mode of ['rejected', 'disconnect', 'pending', 'wrong address', 'wrong envelope'] as const) {
  test('manual dispatch ' + mode + ' cannot silently become a background send', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2035-01-01T10:00:00Z') });
    const { sendManualDigest } = await import('./manual-digest.js');
    const x = setup();
    let calls = 0;
    setEmailTransportForTests({ async sendMail(message) {
      calls++;
      if (mode === 'disconnect') throw new Error('private message');
      if (mode === 'rejected') return { rejected: [message.to] };
      if (mode === 'pending') return { pending: [message.to] };
      if (mode === 'wrong address') return { accepted: ['wrong@example.invalid'] };
      return { accepted: [message.to], envelope: { to: ['wrong@example.invalid'] } };
    } });
    const send = () => sendManualDigest(x.actor, x.operationId, () => true);
    const response = await send();
    const item = x.rows()[0];
    assert.equal(response.deliveryId, item.id);
    assert.equal(response.state, mode === 'rejected' ? 'rejected' : 'unknown');
    assert.ok(!JSON.stringify(response).includes('private message'));
    const receipt = store.notificationReceipt(item.id, x.id)!;
    assert.equal(receipt.attempts[0].outcome, response.state);
    assert.equal(receipt.acceptedBy, null);
    assert.equal(receipt.nextRetryAt, null);
    assert.equal(store.retryNotification(item.id, x.id, true), null);
    assert.equal((await send()).replayed, true);
    t.mock.timers.tick(24 * 60 * 60_000);
    await processNotificationQueue();
    assert.equal(calls, 1);
    assert.equal(x.rows()[0].attempts, 1);
  });
}

test('a disconnected caller cannot authorize a submission after weather returns', async t => {
  const { sendManualDigest } = await import('./manual-digest.js');
  const x = setup();
  db.upsertReminder({ ...x.preference, home_latitude: 31, home_longitude: 121, home_timezone: 'Asia/Shanghai',
    home_location_name: 'fixture' });
  let connected = true, calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    connected = false;
    return new Response('unavailable', { status: 503 });
  });
  setEmailTransportForTests({ async sendMail(m) { calls++; return { accepted: [m.to] }; } });
  const result = await sendManualDigest(x.actor, x.operationId, () => connected);
  assert.equal(connected, false);
  assert.equal(result.state, 'changed');
  assert.equal(calls, 0);
  assert.equal(store.notificationReceipt(x.rows()[0].id, x.id)!.attempts[0].submittedAt, null);
  assert.equal((await sendManualDigest(x.actor, x.operationId, () => true)).replayed, true);
  assert.equal(calls, 0);
});

test('a manual answer lost across account replacement is archived without authority to replay', async () => {
  const { sendManualDigest } = await import('./manual-digest.js');
  const x = setup();
  let calls = 0;
  setEmailTransportForTests({ async sendMail(m) { calls++; return { accepted: [m.to] }; } });
  const original = await sendManualDigest(x.actor, x.operationId, () => true);
  assert.equal(original.state, 'accepted');
  const backup = store.exportUserActivity(x.id);
  const notice = backup.notifications[0] as any;
  notice.id = randomUUID();
  notice.dedupe_key += ':restore:' + randomUUID();
  store.restoreUserActivity(x.id, backup, 'replace');
  const replay = await sendManualDigest(x.actor, x.operationId, () => true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.deliveryId, notice.id);
  assert.equal(replay.state, 'unknown');
  assert.equal(calls, 1);
  assert.equal(x.rows().length, 1);
});

for (const edit of ['timezone', 'midnight', 'lease'] as const) {
  test('manual preparation cannot outlive its ' + edit, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(edit === 'lease' ? '2035-02-23T12:00:00Z' : '2035-02-24T23:59:59.900Z') });
    const { sendManualDigest } = await import('./manual-digest.js');
    const x = setup();
    const pref = db.upsertReminder({ ...x.preference, home_latitude: 20, home_longitude: 120,
      home_timezone: 'UTC', home_location_name: 'fixture' });
    let calls = 0, weather = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      weather++;
      if (edit === 'timezone') db.upsertReminder({ ...pref, timezone: 'Europe/London' });
      else t.mock.timers.tick(edit === 'lease' ? 120_000 : 100);
      return new Response('unavailable', { status: 503 });
    });
    setEmailTransportForTests({ async sendMail(m) { calls++; return { accepted: [m.to] }; } });
    const send = () => sendManualDigest(x.actor, x.operationId, () => true);
    assert.equal((await send()).state, 'changed');
    assert.ok(weather);
    const receipt = store.notificationReceipt(x.rows()[0].id, x.id)!;
    assert.equal(receipt.attempts[0].submittedAt, null);
    assert.deepEqual(receipt.actions, []);
    assert.equal((await send()).replayed, true);
    assert.equal(calls, 0);
  });
}

test('expiry in flight may close as unknown, then only the original transport can report acceptance', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2035-01-30T12:00:00Z') });
  const { sendManualDigest } = await import('./manual-digest.js');
  const x = setup();
  const send = () => sendManualDigest(x.actor, x.operationId, () => true);
  let calls = 0;
  setEmailTransportForTests({ async sendMail(m) {
    calls++;
    t.mock.timers.tick(120_000);
    assert.equal((await processNotificationQueue()).claimed, 0);
    assert.equal((await send()).state, 'unknown');
    return { accepted: [m.to] };
  } });
  const response = await send();
  assert.equal(response.state, 'accepted');
  const receipt = store.notificationReceipt(x.rows()[0].id, x.id)!;
  assert.equal(receipt.attempts[0].outcome, 'unknown');
  assert.equal(receipt.attempts[0].lateAcceptedAt, now());
  assert.equal(receipt.acceptedBy, 'smtp');
  assert.equal((await send()).state, 'accepted');
  assert.equal(calls, 1);
});

for (const file of ['chat.db', 'activity.db']) {
  test('failed reservation rolls back the manual command before any external submission on ' + file, async t => {
    const { sendManualDigest } = await import('./manual-digest.js');
    const x = setup();
    const rename = fs.renameSync;
    let injected = false, calls = 0;
    t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (!injected && String(to) === path.join(root, file)) {
        injected = true;
        throw Object.assign(new Error('synthetic activity write failure'), { code: 'EIO' });
      }
      rename(from, to);
    });
    setEmailTransportForTests({ async sendMail(m) { calls++; return { accepted: [m.to] }; } });
    const send = () => sendManualDigest(x.actor, x.operationId, () => true);
    await assert.rejects(send);
    assert.ok(injected);
    assert.equal(x.rows().length, 0);
    const { manualMailReserved } = await import('./database/queries/operations.js');
    assert.equal(manualMailReserved(x.id, x.operationId), false);
    assert.equal(calls, 0);
    assert.equal((await send()).state, 'accepted');
    assert.equal((await send()).replayed, true);
    assert.equal(calls, 1);
  });
}

test('preparation and submission crashes never turn manual commands into background work', () => {
  const directory = createTemporaryFixture('orbit-manual-restart-');
  fs.writeFileSync(path.join(directory, 'fixture.marker'), 'manual-recovery', { flag: 'wx' });
  const fixture = fileURLToPath(new URL('./manual-delivery.fixture.ts', import.meta.url));
  for (const [phase, expected] of Object.entries({ weather: 77, smtp: 78, verify: 0, reopen: 0 })) {
    const child = spawnSync(process.execPath, ['--import', 'tsx', fixture, phase], {
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'test', DATA_DIR: directory, APP_ENV: 'development', APP_TIMEZONE: 'UTC', BACKGROUND_JOBS_ENABLED: 'false',
        SMTP_HOST: 'smtp.163.com', SMTP_PORT: '465', SMTP_PASS: 'synthetic-only', IMAP_PASS: '' },
      timeout: 60_000, encoding: 'utf8',
    });
    assert.ifError(child.error);
    assert.equal(child.status, expected, phase + '\n' + child.stderr);
  }
});

for (const state of ['accepted', 'unknown'] as const) {
  test('account replacement before an operation cannot consume the same command twice: ' + state, async () => {
    const { sendManualDigest } = await import('./manual-digest.js');
    const { createUserBackup, restoreUserBackup } = await import('./backup-service.js');
    const x = setup(), other = setup();
    const pass = 'fixture-passphrase-only';
    const { withExclusiveStorage } = await import('./runtime/maintenance.js');
    const snapshot = await withExclusiveStorage(() => createUserBackup(x.id, pass));
    db.upsertReminder({ ...x.preference, reminder_email: 'changed@example.invalid' });
    let calls = 0;
    setEmailTransportForTests({ async sendMail(m) {
      calls++;
      if (state === 'unknown') throw new Error('lost reply');
      return { accepted: [m.to] };
    } });
    const send = () => sendManualDigest(x.actor, x.operationId, () => true);
    assert.equal(db.getReminderEmail(x.id), 'changed@example.invalid');
    const result = await send();
    assert.equal(result.state, state);
    assert.equal(calls, 1);
    db.saveOperationResult(x.id, 'ai-plan', x.operationId, { old: true });
    db.saveOperationResult(other.id, 'ai-plan', x.operationId, { retained: true });
    for (let round = 0; round < 2; round++) {
      await withExclusiveStorage(() => restoreUserBackup(x.id, snapshot, pass, 'replace'), 'business');
      assert.equal(db.getReminderEmail(x.id), x.email);
      assert.equal(db.getOperationResult(x.id, 'ai-plan', x.operationId), undefined);
      assert.deepEqual(db.getOperationResult(other.id, 'ai-plan', x.operationId), { retained: true });
      assert.equal(x.rows().length, 0);
      const repeated = await send();
      assert.equal(calls, 1);
      assert.deepEqual(repeated, { state: 'unknown', deliveryId: null, replayed: true });
      assert.equal(x.rows().length, 0);
    }
    assert.equal((await sendManualDigest(other.actor, x.operationId, () => true)).state, state);
    assert.equal(calls, 2);
    assert.equal((await sendManualDigest(x.actor, randomUUID(), () => true)).state, state);
    assert.equal(calls, 3);
  });
}

test('an account erasure removes its denial marker without retaining mail or granting another account', async () => {
  const { sendManualDigest } = await import('./manual-digest.js');
  const { manualMailReserved } = await import('./database/queries/operations.js');
  const { queryAll } = await import('./database/connection.js');
  const { withPersistenceTransaction } = await import('./persistence.js');
  const a = setup(), b = setup();
  setEmailTransportForTests({ async sendMail(m) { return { accepted: [m.to] }; } });
  for (const x of [a, b]) {
    assert.equal(manualMailReserved(x.id, a.operationId), false);
    assert.equal((await sendManualDigest(x.actor, a.operationId, () => true)).state, 'accepted');
    assert.equal(manualMailReserved(x.id, a.operationId), true);
  }
  const markers = queryAll<{ operation_id: string; result: string; input_digest: string | null }>(
    'SELECT operation_id,result,input_digest FROM operation_results WHERE user_id IN (?,?)', [a.id, b.id]);
  assert.equal(markers.length, 2);
  assert.notEqual(markers[0].operation_id, markers[1].operation_id);
  for (const entry of markers) {
    assert.match(entry.operation_id, /^[a-f0-9]{64}$/);
    assert.equal(entry.result, 'true');
    assert.equal(entry.input_digest, null);
  }
  withPersistenceTransaction(() => {
    store.deleteUserActivity(a.id);
    db.clearUserData(a.id);
  });
  assert.equal(manualMailReserved(a.id, a.operationId), false);
  assert.equal(manualMailReserved(b.id, a.operationId), true);
  assert.equal(a.rows().length, 0);
  assert.equal(b.rows().length, 1);
});
