import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-android-controls-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', BACKUP_ENCRYPTION_KEY: 'synthetic-only' });
delete process.env.FIREBASE_SERVICE_ACCOUNT_FILE;
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const conn = await import('./database/connection.js');
const schedules = await import('./schedule-store.js');
const push = await import('./android-push.js');
const server = api.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}/api/android-push/notifications`;
test.after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

const epoch = Date.parse('2031-05-12T04:00:00.000Z');
const at = (offset = 0) => new Date(epoch + offset).toISOString();
function account() {
  const id = randomUUID();
  return db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: at(), updated_at: at() });
}

const input = () => ({ installationId: randomUUID(), installationKey: randomUUID(), fid: randomUUID().replaceAll('-', '').slice(0, 22),
  version: '0.77.0', label: 'My phone', permission: true });
const send = (token: string | null, suffix: string, body?: unknown) => fetch(base + suffix, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { ...(token && { Authorization: 'Bearer ' + token }), 'Content-Type': 'application/json', Connection: 'close' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
function setup(t: TestContext, withReminder = false) {
  t.mock.timers.enable({ apis: ['Date'], now: epoch });
  const owner = account(), other = account();
  const registration = input();
  const device = push.registerDevice(owner.id, registration);
  const calls: string[] = [];
  const previous = push.setPushSender(async msg => { calls.push(msg.data!.notificationId); return 'private-provider-reference'; });
  const scheduleId = randomUUID();
  t.after(() => {
    push.setPushSender(previous);
    if (withReminder) schedules.updateSchedule(scheduleId, { is_completed: true });
    push.setPushEnabled(owner.id, false);
  });
  const token = api.signUserToken(owner);
  const page = async (params = '') => {
    const result = await send(token, params);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('Cache-Control'), 'private, no-store');
    return await result.json() as any;
  };
  const command = async (id: string, body: object, expected = 200) => {
    const result = await send(token, '/' + id + '/control', body);
    assert.equal(result.status, expected);
    assert.equal(result.headers.get('Cache-Control'), 'private, no-store');
    return (await result.json() as any).receipt;
  };
  const row = (id: string) => conn.queryOne<import('./android-push.js').PushDelivery>(
    'SELECT * FROM android_push_deliveries WHERE id=? AND user_id=?', [id, owner.id])!;
  const read = async (id: string) => {
    const item = (await page()).items.find((k: any) => k.receipt.deliveryId === id);
    assert.ok(item);
    return item.receipt;
  };
  if (withReminder) {
    push.setPushEnabled(owner.id, true);
    schedules.createSchedule({ id: scheduleId, user_id: owner.id, calendar_id: 'personal', title: 'Original',
      type: 'event', start_time: at(), end_time: at(), all_day: false, is_unscheduled: false,
      is_completed: false, is_repeated: false, category: 'work', priority: 'medium', reminders: ['0'], is_high_risk: false });
  }
  return { owner, other, token, registration, device, calls, page, read, row, command, scheduleId,
    queue: () => push.queuePushTest(owner.id, device.id).id };
}
const pause = (revision: string) => ({ confirm: true, action: 'pause', revision });
const resume = (revision: string) => ({ confirm: true, action: 'resume', revision });
const review = (revision: string, result = 'stop') => ({ confirm: true, action: 'review', revision, result });

test('mobile list and control require owner authentication and explicit confirmation without exposing binding data', async t => {
  const { owner, other, token, registration, device, page, command, row, queue } = setup(t);
  const id = queue();
  const foreign = api.signUserToken(other);
  assert.equal((await send(null, '')).status, 401);
  assert.equal((await send(null, '/' + id + '/control', {})).status, 401);
  const list = await page();
  assert.equal(list.items.length, 1);
  const r = list.items[0].receipt;
  assert.deepEqual(r.actions, ['pause']);
  assert.equal(r.deliveryId, id);
  assert.equal(r.channel, 'push');
  assert.equal(r.queuedAt, at());
  assert.equal(r.acceptedAt, null);
  assert.equal(r.deadline, at(300000));
  assert.match(r.revision, /^[a-f0-9]{64}$/);
  for (const secret of [registration.installationId, registration.installationKey, registration.fid, device.id,
      device.generation, owner.id, row(id).body, 'targetPath', 'attemptId']) assert.ok(!JSON.stringify(list).includes(secret));
  assert.deepEqual(await (await send(foreign, '?userId=' + owner.id)).json(), { items: [], nextBefore: null });
  assert.equal((await send(foreign, '/' + id + '/control', { ...pause(r.revision), userId: owner.id })).status, 404);
  assert.equal((await send(foreign, '?before=' + id)).status, 409);
  for (const param of ['?before=', '?attention=0', '?before=a&before=b', '?before=' + 'z'.repeat(201)]) {
    assert.equal((await send(token, param)).status, 400);
  }
  for (const body of [{ action: 'pause', revision: r.revision }, { ...pause(r.revision), confirm: 1 },
      review(r.revision, 'invalid'), pause('wrong')]) await command(id, body, 400);
  await command(id, review(r.revision), 409);
  assert.equal(row(id).status, 'pending');
});

test('paused push stays physically stopped on restart, old actions cannot cross resume, exact deadline is closed', async t => {
  const { calls, page, read, row, command, queue } = setup(t);
  const id = queue();
  const start = await read(id);
  const paused = await command(id, pause(start.revision));
  assert.deepEqual(paused.actions, ['resume']);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.pausedAt, at());
  assert.equal(row(id).status, 'suppressed');
  assert.equal(row(id).attempts, 0);
  await db.initDb();
  assert.deepEqual(await read(id), paused);
  assert.equal((await page('?attention=1')).items[0].receipt.deliveryId, id);
  await push.processPushQueue(undefined, id);
  assert.equal(calls.length, 0);
  const active = await command(id, resume(paused.revision));
  assert.equal(active.resumedAt, at());
  assert.equal(active.state, 'pending');
  assert.notEqual(active.revision, start.revision);
  await command(id, pause(start.revision), 409);
  const again = await command(id, pause(active.revision));
  assert.notEqual(again.revision, paused.revision);
  t.mock.timers.tick(300000);
  await command(id, resume(again.revision), 409);
  assert.deepEqual((await read(id)).actions, []);
  await push.processPushQueue(undefined, id);
  assert.deepEqual(calls, []);
});

test('uncertain retry keeps the persisted backoff, requires explicit duplicate consent and cannot gain another attempt', async t => {
  const { calls, queue, row, read, command, page } = setup(t);
  const id = queue();
  push.setPushSender(async () => {
    calls.push(id);
    throw Object.assign(new Error('unsafe transport detail'), { code: calls.length === 1 ? 'unknown' : 'messaging/server-unavailable' });
  });
  await push.processPushQueue(undefined, id);
  const first = await read(id);
  assert.deepEqual(first.actions, ['pause', 'review']);
  assert.equal(first.state, 'uncertain');
  assert.ok(first.nextRetryAt >= at(15000) && first.nextRetryAt <= at(16000));
  const held = await command(id, pause(first.revision));
  assert.equal(held.requiresDuplicateConsent, true);
  assert.deepEqual(held.actions, ['resume', 'review']);
  assert.equal(row(id).next_retry_at, first.nextRetryAt);
  await command(id, resume(held.revision), 409);
  await command(id, { ...resume(held.revision), acceptDuplicate: 1 }, 400);
  const active = await command(id, { ...resume(held.revision), acceptDuplicate: true });
  assert.equal(active.nextRetryAt, first.nextRetryAt);
  assert.equal(active.state, 'uncertain');
  const delay = Date.parse(first.nextRetryAt) - epoch;
  t.mock.timers.tick(delay - 1);
  await push.processPushQueue(undefined, id);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await push.processPushQueue(undefined, id);
  assert.equal(calls.length, 2);
  const done = await read(id);
  assert.deepEqual(done.attempts.map((a: any) => a.outcome), ['unknown', 'rejected']);
  assert.deepEqual(done.actions, ['review']);
  await command(id, pause(done.revision), 409);
  const closed = await command(id, review(done.revision, 'observed'));
  assert.equal(closed.state, 'reviewed');
  assert.deepEqual(closed.actions, []);
  assert.deepEqual(closed.review, { result: 'observed', at: at(delay) });
  assert.deepEqual([closed.acceptedAt, closed.deviceReceiptAt, closed.displayedAt, closed.viewedAt], [null, null, null, null]);
  assert.deepEqual((await page('?attention=1')).items, []);
  assert.equal(row(id).receipt, null);
  await command(id, review(done.revision), 409);
  await db.initDb();
  await push.processPushQueue(undefined, id);
  assert.deepEqual(await read(id), closed);
  assert.equal(calls.length, 2);
});

test('claiming a previous page item wins over a stale pause, including an unresolved in-flight request', async t => {
  const { queue, command, read, page, row, device } = setup(t);
  const id = queue();
  const before = await read(id);
  let release!: (receipt: string) => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  push.setPushSender(() => new Promise(resolve => { release = resolve; started(); }));
  const pending = push.processPushQueue(undefined, id);
  await running;
  const active = await read(id);
  assert.equal(active.state, 'sending');
  assert.deepEqual(active.actions, []);
  await command(id, pause(before.revision), 409);
  await command(id, review(active.revision), 409);
  t.mock.timers.tick(120000);
  await push.processPushQueue(undefined, id);
  await pending;
  const timeout = await read(id);
  assert.deepEqual(timeout.actions, ['review']);
  const reviewed = await command(id, review(timeout.revision));
  assert.equal(reviewed.state, 'reviewed');
  assert.deepEqual(reviewed.review, { result: 'stop', at: at(120000) });
  t.mock.timers.tick(1000);
  release('private-provider-reference');
  await new Promise(setImmediate);
  await push.processPushQueue(undefined, id);
  const late = await read(id);
  assert.equal(late.acceptedAt, at(121000));
  assert.equal(late.acceptedBy, 'fcm');
  assert.equal(late.attempts[0].outcome, 'unknown');
  assert.equal(late.attempts[0].lateAcceptedAt, at(121000));
  assert.equal(row(id).status, 'sent');
  assert.deepEqual(late.review, reviewed.review);
  assert.deepEqual(late.actions, []);
  assert.equal(late.deviceReceiptAt, null);
  for (const secret of ['private-provider-reference', device.generation, 'fingerprint', 'attemptId', 'leaseUntil']) {
    assert.equal(JSON.stringify(await page()).includes(secret), false);
  }
});

test('a paused reminder cannot be resurrected by an edit, rescan, account switch, old credentials or a device rotation', async t => {
  const { owner, other, registration, calls, scheduleId, page, row, read, command } = setup(t, true);
  await push.scanPushReminders();
  const first = (await page()).items[0].receipt;
  const id = first.deliveryId;
  const held = await command(id, pause(first.revision));
  schedules.updateSchedule(scheduleId, { title: 'Revised' });
  await push.scanPushReminders();
  await command(id, resume(held.revision), 409);
  assert.deepEqual((await read(id)).actions, []);
  assert.equal(row(id).status, 'suppressed');
  push.registerDevice(other.id, { ...registration, label: 'Other account' });
  assert.equal((await page()).items[0].deviceLabel, null);
  await command(id, resume(held.revision), 409);
  push.registerDevice(owner.id, registration);
  await push.scanPushReminders();
  await push.processPushQueue(undefined, id);
  assert.equal(row(id).attempts, 0);
  assert.equal((await page()).items.length, 1);
  assert.deepEqual(calls, []);
});

for (const change of ['push', 'permission', 'revoke', 'auth'] as const) {
  test('cannot resume a reminder after losing ' + change, async t => {
    const { owner, device, registration, calls, page, command, row } = setup(t, true);
    await push.scanPushReminders();
    const first = (await page()).items[0].receipt;
    const id = first.deliveryId;
    const held = await command(id, pause(first.revision));
    if (change === 'push') {
      push.setPushEnabled(owner.id, false);
      push.setPushEnabled(owner.id, true);
    } else if (change === 'permission') {
      push.registerDevice(owner.id, { ...registration, permission: false });
      push.registerDevice(owner.id, registration);
    } else if (change === 'revoke') {
      push.revokeDevice(owner.id, device.id);
      push.registerDevice(owner.id, registration);
    } else {
      conn.run('UPDATE users SET auth_version=auth_version+1 WHERE id=?', [owner.id]);
      assert.throws(() => push.changePushReceipt(owner.id, id, resume(held.revision)), /变化/);
      push.registerDevice(owner.id, registration);
    }
    if (change !== 'auth') await command(id, resume(held.revision), 409);
    await push.scanPushReminders();
    await push.processPushQueue(undefined, id);
    assert.equal(row(id).status, 'suppressed');
    assert.deepEqual(calls, []);
  });
}

test('the next claim cannot silently replace a resumed reminder with a different message', async t => {
  const { calls, scheduleId, page, row, command } = setup(t, true);
  await push.scanPushReminders();
  const original = (await page()).items[0].receipt;
  const id = original.deliveryId;
  const held = await command(id, pause(original.revision));
  assert.deepEqual(held.actions, ['resume']);
  const pending = await command(id, resume(held.revision));
  assert.deepEqual(pending.actions, ['pause']);
  schedules.updateSchedule(scheduleId, { title: 'Do not send' });
  await push.scanPushReminders();
  await push.processPushQueue(undefined, id);
  assert.equal(row(id).status, 'suppressed');
  assert.deepEqual(calls, []);
});

test('limited reminder access cannot list or change push deliveries', async t => {
  const { device, queue, read, token, row } = setup(t);
  const id = queue();
  const r = await read(id);
  // Match send(): don't leave pooled sockets across synchronous fixture writes.
  const response = await fetch(base.replace('/notifications', '/reminder-sync-access'), {
    method: 'POST', headers: { Connection: 'close', Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: device.id }),
  });
  assert.equal(response.status, 200);
  const { credential } = await response.json() as { credential: string };
  assert.equal(typeof credential, 'string');
  for (const [suffix, body] of [['', undefined], ['/' + id + '/control', pause(r.revision)]] as const) {
    const probe = await fetch(base + suffix, {
      method: body ? 'POST' : 'GET', headers: { Connection: 'close', Authorization: 'Bearer ' + credential,
        'X-Orbit-Device': device.id, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.ok([401, 403].includes(probe.status));
    await probe.text();
  }
  assert.equal(row(id).status, 'pending');
});

test('bounded keyset pages use the same user and do not skip same-time items or leak device metadata', async t => {
  const { owner, queue, page, command } = setup(t);
  const ids = [queue()];
  for (let i = 0; i < 10; i++) {
    const d = push.registerDevice(owner.id, input());
    ids.push(push.queuePushTest(owner.id, d.id).id);
  }
  ids.sort().reverse();
  const top = await page();
  assert.deepEqual(top.items.map((x: any) => x.receipt.deliveryId), ids.slice(0, 10));
  assert.equal(top.nextBefore, ids[9]);
  const anchor = top.items[9].receipt;
  await command(anchor.deliveryId, pause(anchor.revision));
  const tail = await page('?before=' + top.nextBefore);
  assert.deepEqual(tail.items.map((x: any) => x.receipt.deliveryId), ids.slice(10));
  assert.equal(tail.nextBefore, null);
  const filtered = await page('?attention=1');
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.items[0].receipt.deliveryId, anchor.deliveryId);
});

test('a malformed control cannot grant the worker an attempt or leak its contents', async t => {
  const { queue, command, page, read, calls, row } = setup(t);
  const id = queue();
  const old = await read(id);
  conn.run("UPDATE android_push_deliveries SET attempt_control='private-invalid' WHERE id=?", [id]);
  assert.deepEqual((await read(id)).actions, []);
  await command(id, pause(old.revision), 409);
  await push.processPushQueue(undefined, id);
  assert.equal(row(id).status, 'suppressed');
  assert.equal(row(id).error, 'control_invalid');
  assert.equal(row(id).attempts, 0);
  assert.equal(JSON.stringify(await page()).includes('private-invalid'), false);
  assert.equal((await page('?attention=1')).items.length, 1);
  assert.deepEqual(calls, []);
});

test('unknown historical delivery can be closed without authorizing a new target or recording a transport result', async t => {
  const { queue, command, read, page, calls, row } = setup(t);
  const id = queue();
  conn.run("UPDATE android_push_deliveries SET attempts=1,status='failed',next_retry_at=? WHERE id=?", [at(30000), id]);
  const old = await read(id);
  assert.equal(old.previousAttempts, 1);
  assert.equal(old.state, 'uncertain');
  const held = await command(id, pause(old.revision));
  assert.equal(held.requiresDuplicateConsent, true);
  t.mock.timers.tick(300000);
  const late = await read(id);
  assert.deepEqual(late.actions, ['review']);
  await command(id, { ...resume(held.revision), acceptDuplicate: true }, 409);
  const closed = await command(id, review(late.revision));
  assert.equal(closed.state, 'reviewed');
  assert.equal(closed.acceptedAt, null);
  assert.deepEqual((await page('?attention=1')).items, []);
  assert.equal(row(id).status, 'suppressed');
  await push.processPushQueue(undefined, id);
  assert.deepEqual(calls, []);
});

test('same generation does not allow a changed Android transport format after pausing a reminder', async t => {
  const { registration, device, owner, page, command, calls, row, read } = setup(t, true);
  await push.scanPushReminders();
  const r = (await page()).items[0].receipt;
  const id = r.deliveryId;
  const stopped = await command(id, pause(r.revision));
  const changed = push.registerDevice(owner.id, { ...registration, version: '0.76.0' });
  assert.equal(changed.generation, device.generation);
  assert.equal((await read(id)).actions.includes('resume'), false);
  await command(id, resume(stopped.revision), 409);
  await push.scanPushReminders();
  await push.processPushQueue(undefined, id);
  assert.equal(row(id).attempts, 0);
  assert.deepEqual(calls, []);
});

test('the attention page includes incomplete historical acceptances and mismatched receipts without authorizing changes', async t => {
  const { owner, queue, read, page } = setup(t);
  const id = queue();
  for (const [status, sent, receipt, error] of [
    ['sent', at(), '   ', null],
    ['sent', at(), null, null],
    ['sent', null, 'unpaired', null],
    ['sent', 'invalid', 'unpaired', null],
    ['suppressed', null, 'unpaired', 'journal_invalid'],
    ['failed', at(), null, null],
  ]) {
    conn.run('UPDATE android_push_deliveries SET attempts=1,status=?,sent_at=?,receipt=?,error=? WHERE id=?',
      [status, sent, receipt, error, id]);
    const detail = push.pushResult(owner.id, id);
    assert.equal(detail.needsReview, true);
    assert.equal(detail.acceptedAt, null);
    const r = await read(id);
    assert.equal(r.state, 'invalid');
    assert.deepEqual(r.actions, []);
    assert.deepEqual((await page('?attention=1')).items.map((item: any) => item.receipt.deliveryId), [id]);
  }
});

for (const outcome of ['known rejection', 'unknown', 'legacy'] as const) {
  test('a paused ' + outcome + ' cannot bypass its recorded retry floor after reopening', async t => {
    const { queue, command, row, read, calls } = setup(t);
    const id = queue();
    if (outcome === 'legacy') {
      conn.run("UPDATE android_push_deliveries SET status='failed',attempts=1,next_retry_at=? WHERE id=?", [at(15000), id]);
    } else {
      push.setPushSender(async () => {
        calls.push(id);
        throw Object.assign(new Error(), { code: outcome === 'unknown' ? undefined : 'messaging/server-unavailable' });
      });
      await push.processPushQueue(undefined, id);
    }
    const initial = await read(id);
    await command(id, pause(initial.revision));
    const count = calls.length;
    for (const altered of [null, at(12)]) {
      conn.run('UPDATE android_push_deliveries SET next_retry_at=? WHERE id=?', [altered, id]);
      await db.initDb();
      const current = await read(id);
      assert.equal(current.state, 'invalid');
      assert.deepEqual(current.actions, []);
      await command(id, { ...resume(current.revision), acceptDuplicate: true }, 409);
      t.mock.timers.tick(100);
      await push.processPushQueue(undefined, id);
      assert.equal(row(id).attempts, 1);
      assert.equal(calls.length, count);
    }
  });
}

test('review closes the need for human action while transport uncertainty remains', async t => {
  const { owner, command, queue, read, page } = setup(t);
  const id = queue();
  conn.run("UPDATE android_push_deliveries SET attempts=1,status='suppressed',error='delivery_unconfirmed' WHERE id=?", [id]);
  const first = await read(id);
  assert.equal(push.pushResult(owner.id, id).needsReview, true);
  await command(id, review(first.revision, 'observed'));
  const detail = push.pushResult(owner.id, id);
  assert.equal(detail.needsReview, false);
  assert.equal(detail.uncertain, true);
  assert.equal(detail.acceptedAt, null);
  assert.deepEqual((await page('?attention=1')).items, []);
});

test('expired ordinary holds leave the attention page, while the full list retains the decision', async t => {
  const { queue, read, page, command } = setup(t);
  const id = queue();
  await command(id, pause((await read(id)).revision));
  assert.equal((await page('?attention=1')).items.length, 1);
  t.mock.timers.tick(300000);
  assert.deepEqual((await page('?attention=1')).items, []);
  assert.equal((await read(id)).state, 'expired');
  assert.equal((await read(id)).pausedAt, at());
});

test('a deferred provider timeout cannot offer another send while the local proof is being repaired', async t => {
  const { owner, calls, queue, read, row, command } = setup(t);
  const fs = (await import('node:fs')).default;
  const id = queue();
  let accept!: (value: string) => void;
  let start!: () => void;
  const waiting = new Promise<void>(resolve => { start = resolve; });
  push.setPushSender(() => new Promise(resolve => { accept = resolve; calls.push(id); start(); }));
  const work = push.processPushQueue(undefined, id);
  await waiting;
  const original = fs.renameSync;
  let failed = false;
  try {
    fs.renameSync = (from, to) => {
      if (String(to) === root + '/chat.db' && !failed) {
        failed = true;
        throw new Error('synthetic write interruption');
      }
      original(from, to);
    };
    t.mock.timers.tick(120000);
    await push.processPushQueue(undefined, id);
    assert.equal((await work).failed, 1);
  } finally { fs.renameSync = original; }
  assert.ok(failed);
  t.mock.timers.tick(1);
  await db.initDb();
  const held = await read(id);
  assert.deepEqual(held.actions, ['review']);
  const decided = await command(id, review(held.revision));
  await push.processPushQueue(undefined, id);
  const repaired = await read(id);
  assert.deepEqual(repaired.actions, []);
  assert.deepEqual(repaired.review, decided.review);
  assert.equal(row(id).status, 'suppressed');
  assert.equal(push.pushResult(owner.id, id).needsReview, false);
  accept('late private proof');
  await new Promise(setImmediate);
  await push.processPushQueue(undefined, id);
  const late = await read(id);
  assert.equal(late.acceptedBy, 'fcm');
  assert.equal(late.attempts[0].lateAcceptedAt, at(120001));
  assert.deepEqual(late.review, decided.review);
  assert.deepEqual(calls, [id]);
});

test('an intact journal prevents early dispatch if the retry clock is lost after resume', async t => {
  const { queue, command, row, read, calls } = setup(t);
  const id = queue();
  push.setPushSender(async () => {
    calls.push(id);
    throw Object.assign(new Error(), { code: 'messaging/server-unavailable' });
  });
  await push.processPushQueue(undefined, id);
  const prior = await read(id);
  const hold = await command(id, pause(prior.revision));
  await command(id, resume(hold.revision));
  conn.run('UPDATE android_push_deliveries SET next_retry_at=NULL WHERE id=?', [id]);
  await db.initDb();
  await push.processPushQueue(undefined, id);
  assert.equal(row(id).status, 'suppressed');
  assert.equal(row(id).error, 'journal_invalid');
  assert.deepEqual(calls, [id]);
});

test('a confirmed send leaves the attention filter even after a pause and resume', async t => {
  const { queue, command, read, page, calls } = setup(t);
  const id = queue();
  const held = await command(id, pause((await read(id)).revision));
  await command(id, resume(held.revision));
  await push.processPushQueue(undefined, id);
  assert.deepEqual(calls, [id]);
  assert.deepEqual((await page('?attention=1')).items, []);
  const current = await read(id);
  assert.equal(current.acceptedBy, 'fcm');
  assert.deepEqual(current.actions, []);
  assert.equal(current.pausedAt, at());
  assert.equal(current.resumedAt, at());
});

test('a failed owner decision does not consume a revision or apply a partial hold', async t => {
  const fs = (await import('node:fs')).default;
  const { owner, queue, read, row, command } = setup(t);
  const id = queue();
  const originalView = await read(id);
  const original = fs.renameSync;
  let interrupted = false;
  try {
    fs.renameSync = (from, to) => {
      if (!interrupted && String(to) === root + '/chat.db') {
        interrupted = true;
        throw new Error('synthetic local failure');
      }
      original(from, to);
    };
    assert.throws(() => push.changePushReceipt(owner.id, id, pause(originalView.revision)), /synthetic local failure/);
  } finally { fs.renameSync = original; }
  assert.ok(interrupted);
  assert.equal(row(id).attempt_control, null);
  assert.deepEqual(await read(id), originalView);
  await db.initDb();
  assert.deepEqual(await read(id), originalView);
  assert.equal((await command(id, pause(originalView.revision))).state, 'paused');
});

test('an ordinary retry can be held repeatedly but keeps the original remaining attempt budget', async t => {
  const { read, queue, calls, command, row } = setup(t);
  const id = queue();
  push.setPushSender(async () => {
    calls.push(id);
    throw Object.assign(new Error(), { code: 'messaging/server-unavailable' });
  });
  for (const delay of [15000,30000,60000]) {
    await push.processPushQueue(undefined, id);
    const remaining = row(id).attempts;
    const retryAt = row(id).next_retry_at;
    for (let n = 0; n < 2; n++) {
      const held = await command(id, pause((await read(id)).revision));
      await command(id, resume(held.revision));
      assert.equal(row(id).attempts, remaining);
      assert.equal(row(id).next_retry_at, retryAt);
    }
    t.mock.timers.tick(delay);
  }
  await push.processPushQueue(undefined, id);
  assert.deepEqual((await read(id)).actions, []);
  t.mock.timers.tick(120000);
  await push.processPushQueue(undefined, id);
  assert.equal(calls.length, 4);
  assert.equal(row(id).attempts, 4);
});

test('attention uses the same evidence as the list even for malformed holds, active claims and accepted rows', async t => {
  const { page, owner, queue, read } = setup(t);
  const id = queue();
  for (const [status, error, count, log, control, lease] of [
    ['suppressed', 'owner_reviewed', 1, null, null, null],
    ['suppressed', 'owner_reviewed', 1, null, '{}', null],
    ['pending', null, 0, 'bad', null, null],
    ['pending', null, 0, '[]', null, null],
    ['sending', null, 1, 'bad', null, at(1000)],
    ['failed', null, 0, null, '{}', null],
    ['sent', null, 1, 'bad', null, null],
  ] as const) {
    conn.run(`UPDATE android_push_deliveries SET status=?,error=?,attempts=?,attempt_log=?,attempt_control=?,
      lease_until=?,sent_at=?,receipt=? WHERE id=?`,
    [status, error, count, log, control, lease, status === 'sent' ? at() : null, status === 'sent' ? 'accepted' : null, id]);
    const r = await read(id);
    assert.equal(r.state, 'invalid');
    assert.deepEqual(r.actions, []);
    assert.equal(push.pushResult(owner.id, id).needsReview, true);
    assert.deepEqual((await page('?attention=1')).items.map((item: any) => item.receipt), [r]);
  }
});

test('a missing retry floor after a rejection appears in attention before and after the worker stops it', async t => {
  const { queue, page, row } = setup(t);
  const id = queue();
  push.setPushSender(async () => { throw Object.assign(new Error(), { code: 'messaging/server-unavailable' }); });
  await push.processPushQueue(undefined, id);
  assert.ok(row(id).next_retry_at);
  assert.deepEqual((await page('?attention=1')).items, []);
  conn.run('UPDATE android_push_deliveries SET next_retry_at=NULL WHERE id=?', [id]);
  for (let phase = 0; phase < 2; phase++) {
    const filtered = await page('?attention=1');
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].receipt.state, 'invalid');
    assert.deepEqual(filtered.items[0].receipt.actions, []);
    if (!phase) await push.processPushQueue(undefined, id);
  }
});

test('an owner stop marker must correspond to the persisted decision', async t => {
  const { command, page, read, queue, row } = setup(t);
  const id = queue();
  const held = await command(id, pause((await read(id)).revision));
  const paused = row(id).attempt_control;
  await command(id, resume(held.revision));
  const resumed = row(id).attempt_control;
  for (const [status, error, control] of [
    ['suppressed', 'owner_reviewed', paused], ['suppressed', 'owner_reviewed', resumed],
    ['suppressed', 'owner_paused', resumed], ['pending', 'owner_paused', paused],
  ]) {
    conn.run('UPDATE android_push_deliveries SET status=?, error=?, attempt_control=? WHERE id=?', [status, error, control, id]);
    const receipt = await read(id);
    assert.equal(receipt.state, 'invalid');
    assert.deepEqual(receipt.actions, []);
    assert.deepEqual((await page('?attention=1')).items.map((item: any) => item.receipt), [receipt]);
  }
});

for (const action of ['rotate', 'revoke'] as const) {
  test('an ordinary hold leaves attention when the installation is retired by ' + action, async t => {
    const { command, read, queue, device, owner, registration, row, page } = setup(t);
    const id = queue();
    const held = await command(id, pause((await read(id)).revision));
    if (action === 'rotate') {
      const next = push.registerDevice(owner.id, { ...registration, fid: input().fid });
      assert.notEqual(next.generation, device.generation);
    } else push.revokeDevice(owner.id, device.id);
    assert.equal(row(id).error, action === 'rotate' ? 'binding_changed' : 'device_revoked');
    assert.deepEqual((await page('?attention=1')).items, []);
    assert.deepEqual((await read(id)).actions, []);
    assert.equal((await read(id)).pausedAt, at());
    await command(id, resume(held.revision), 409);
  });
}

test('a changed transport destination cannot inherit a hold even if the generation was not rotated', async t => {
  const { command, read, queue, device, page, row } = setup(t);
  const id = queue();
  const held = await command(id, pause((await read(id)).revision));
  const replacement = input().fid;
  conn.run('UPDATE android_push_devices SET fid=? WHERE id=?', [replacement, device.id]);
  assert.deepEqual((await read(id)).actions, []);
  await command(id, resume(held.revision), 409);
  assert.equal(JSON.stringify(await page()).includes(replacement), false);
  assert.equal(row(id).attempt_control!.includes(replacement), false);
});

test('sparse attention scans have a bounded continuation and never lose an older matching row', async t => {
  const { queue, page, command, read } = setup(t);
  const id = queue();
  await command(id, pause((await read(id)).revision));
  conn.run(`WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<200)
    INSERT INTO android_push_deliveries (id, user_id, device_id, generation, trigger_at, expires_at,
      kind, title, body, target_path, created_at, dedupe_key)
    SELECT 'scan-'||i, user_id, device_id, generation, trigger_at, expires_at,
      kind, title, body, target_path, ?, 'synthetic-scan-'||i FROM android_push_deliveries,series WHERE id=?`, [at(1), id]);
  const first = await page('?attention=1');
  assert.deepEqual(first.items, []);
  assert.equal(first.nextBefore, 'scan-1');
  const older = await page('?attention=1&before=' + first.nextBefore);
  assert.deepEqual(older.items.map((item: any) => item.receipt.deliveryId), [id]);
  assert.equal(older.nextBefore, null);
  conn.run("UPDATE android_push_deliveries SET attempt_control='{}' WHERE id LIKE 'scan-%'");
  let before = '';
  const seen = new Set<string>();
  do {
    const next = await page('?attention=1' + (before ? '&before=' + before : ''));
    assert.equal(next.items.length, seen.size < 200 ? 10 : 1);
    for (const { receipt } of next.items) {
      assert.ok(!seen.has(receipt.deliveryId));
      seen.add(receipt.deliveryId);
    }
    before = next.nextBefore;
  } while (before);
  assert.equal(seen.size, 201);
  assert.ok(seen.has(id));
});

test('a recovered submission held before a delayed timeout is still reviewable but no longer resumable', async t => {
  const { row, read, queue, command, calls } = setup(t);
  const { PushJournal } = await import('./android-push-journal.js');
  const journal = new PushJournal(conn.queryAll, (sql, params) => conn.run(sql, params).changes);
  const id = queue();
  const initial = await command(id, pause((await read(id)).revision));
  await command(id, resume(initial.revision));
  const current = row(id);
  const { fingerprint } = JSON.parse(current.attempt_control!);
  const lease = journal.claim(current, fingerprint, at(), Date.parse(current.expires_at))!;
  assert.ok(journal.begin(lease, at()));
  journal.recover(at(20), true);
  const held = await command(id, pause((await read(id)).revision));
  assert.deepEqual(held.actions, ['resume', 'review']);
  assert.ok(journal.finish(lease, { outcome: 'unknown', code: 'provider_timeout' }, at(120000)));
  const stopped = await read(id);
  assert.equal(stopped.state, 'review');
  assert.deepEqual(stopped.actions, ['review']);
  assert.equal(stopped.pausedAt, held.pausedAt);
  await command(id, { ...resume(held.revision), acceptDuplicate: true }, 409);
  await command(id, review(stopped.revision));
  await push.processPushQueue(undefined, id);
  assert.deepEqual(calls, []);
});
