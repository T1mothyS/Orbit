import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-android-journal-');
process.env.DATA_DIR = root;
const db = await import('./db.js');
const conn = await import('./database/connection.js');
const push = await import('./android-push.js');
await db.initDb();
const uid = randomUUID();
const epoch = Date.parse('2031-05-12T04:00:00.000Z');
const stamp = (after = 0) => new Date(epoch + after).toISOString();
db.createUser({ id: uid, email: 'test-push@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0,
  created_at: stamp(), updated_at: stamp() });
const chat = path.join(root, 'chat.db');
const providerError = (code?: string) => Object.assign(new Error('private-provider-error'), { code });

function prepare(t: TestContext, timers = false) {
  t.mock.timers.enable({ apis: timers ? ['Date', 'setTimeout'] : ['Date'], now: new Date(epoch) });
  const calls: string[] = [];
  const previous = push.setPushSender(async message => { calls.push(message.data!.notificationId); return 'accepted'; });
  const input = { installationId: randomUUID(), installationKey: randomUUID(), fid: randomUUID().replaceAll('-', '').slice(0, 22),
    version: '0.77.0', label: 'synthetic', permission: true };
  const device = push.registerDevice(uid, input);
  const { id } = push.queuePushTest(uid, device.id);
  t.after(() => {
    push.setPushSender(previous);
    conn.run('DELETE FROM android_push_deliveries WHERE id=?', [id]);
    push.revokeDevice(uid, device.id);
  });
  return {
    id, input, device, calls,
    result: () => push.pushResult(uid, id),
    process: () => push.processPushQueue(undefined, id),
    row: () => conn.queryOne<{ attempt_log: string; lease_until: string | null; status: string }>(
      'SELECT * FROM android_push_deliveries WHERE id=?', [id])!,
  };
}

test('a durable submission is not provider acceptance and provider acceptance is not a phone observation', async t => {
  const { id, input, device, process, result, row } = prepare(t);
  assert.equal(result().deliveryId, id);
  assert.deepEqual(result().attemptHistory, []);
  assert.equal(result().queuedAt, stamp());
  let whileSending: ReturnType<typeof result> | undefined;
  let active: ReturnType<typeof row> | undefined;
  push.setPushSender(async () => {
    whileSending = result();
    active = row();
    t.mock.timers.tick(230);
    return 'provider-accepted';
  });
  assert.deepEqual(await process(), { sent: 1, failed: 0 });
  assert.equal(whileSending?.acceptedAt, null);
  assert.equal(whileSending?.attemptHistory[0].submittedAt, stamp());
  assert.equal(whileSending?.attemptHistory[0].endedAt, null);
  assert.equal(active?.lease_until, stamp(120_000));
  const view = result();
  assert.equal(view.deliveryId, id);
  assert.equal(view.deadline, stamp(300_000));
  assert.equal(view.status, 'sent');
  assert.equal(view.acceptedBy, 'fcm');
  assert.equal(view.acceptedAt, stamp(230));
  assert.equal(view.acceptedAt, view.sentAt);
  assert.equal(view.receipt, 'provider-accepted');
  assert.deepEqual([view.deviceReceiptAt, view.displayedAt, view.viewedAt], [null, null, null]);
  assert.equal(view.attemptHistory[0].outcome, 'accepted');
  assert.equal(view.attemptHistory[0].endedAt, stamp(230));
  assert.equal(row().lease_until, null);
  for (const secret of [input.fid, input.installationKey, device.generation, 'fingerprint', 'attemptId', 'leaseUntil']) {
    assert.equal(JSON.stringify(view).includes(secret), false);
  }
  assert.throws(() => push.pushResult('another-user', id), /通知不存在/);
  await db.initDb();
  assert.deepEqual(result(), view);
  assert.deepEqual(await process(), { sent: 0, failed: 0 });
});

test('unknown transport gets a single bounded retry, even when the followup is rejected', async t => {
  const { id, process, result, calls } = prepare(t);
  push.setPushSender(async message => {
    calls.push(message.data!.notificationId);
    throw providerError(calls.length === 1 ? undefined : 'messaging/server-unavailable');
  });
  await process();
  const first = result();
  assert.equal(first.uncertain, true);
  assert.equal(first.attemptHistory[0].outcome, 'unknown');
  assert.equal(first.attemptHistory[0].nextRetryAt, first.nextRetryAt);
  const delay = Date.parse(first.nextRetryAt!) - epoch;
  assert.ok(delay >= 15_000 && delay <= 16_000);
  t.mock.timers.tick(delay - 1);
  await db.initDb();
  await process();
  assert.deepEqual(calls, [id]);
  t.mock.timers.tick(1);
  await process();
  await db.initDb();
  t.mock.timers.tick(180_000);
  await process();
  assert.deepEqual(calls, [id, id]);
  const final = result();
  assert.deepEqual(final.attemptHistory.map(a => a.outcome), ['unknown', 'rejected']);
  assert.equal(final.uncertain, true);
  assert.equal(final.needsReview, true);
  assert.equal(final.status, 'suppressed');
  assert.equal(final.nextRetryAt, null);
  assert.equal(final.acceptedAt, null);
  assert.equal(JSON.stringify(final).includes('private-provider-error'), false);
});

test('a changed payload cannot spend the single retry of an uncertain result', async t => {
  const { id, process, result, calls } = prepare(t);
  push.setPushSender(async () => { calls.push(id); throw providerError('messaging/not-a-real-provider-identifier'); });
  await process();
  assert.equal(result().error, 'transport_failure');
  conn.run("UPDATE android_push_deliveries SET title='changed' WHERE id=?", [id]);
  t.mock.timers.tick(16_000);
  await process();
  assert.equal(result().needsReview, true);
  assert.equal(result().nextRetryAt, null);
  assert.equal(result().attempts, 1);
  assert.deepEqual(calls, [id]);
});

test('preflight and explicit rejection retain independent slots and the original deadline', async t => {
  const { id, process, result, calls } = prepare(t);
  push.setPushSender(async () => {
    calls.push(id);
    if (calls.length < 4) throw providerError(calls.length === 1 ? 'configuration_missing' : 'messaging/server-unavailable');
    return 'accepted';
  });
  for (const delay of [0, 15_000, 30_000, 60_000]) {
    t.mock.timers.tick(delay);
    await process();
    await db.initDb();
  }
  const view = result();
  assert.equal(view.attempts, 4);
  assert.equal(view.deadline, stamp(300_000));
  assert.deepEqual(view.attemptHistory.map(a => a.outcome), ['not_submitted', 'rejected', 'rejected', 'accepted']);
  assert.equal(view.attemptHistory[0].submittedAt, null);
  assert.deepEqual(view.attemptHistory.map(a => a.nextRetryAt), [stamp(15_000), stamp(45_000), stamp(105_000), null]);
  assert.equal(view.uncertain, false);
  assert.equal(view.acceptedBy, 'fcm');
});

test('a provider acknowledgement survives a failed local receipt write without another send', async t => {
  const { id, process, result, calls } = prepare(t);
  const original = fs.renameSync;
  let fault = false;
  try {
    fs.renameSync = (from, to) => {
      if (calls.length && String(to) === chat) { fault = true; throw new Error('simulated failed push acknowledgement'); }
      original(from, to);
    };
    assert.deepEqual(await process(), { sent: 0, failed: 1 });
  } finally { fs.renameSync = original; }
  assert.equal(fault, true);
  assert.equal(result().status, 'sending');
  await process();
  assert.equal(result().status, 'sending');
  t.mock.timers.tick(15_000);
  await process();
  assert.equal(result().status, 'sent');
  assert.equal(result().acceptedAt, stamp());
  assert.equal(result().receipt, 'accepted');
  assert.deepEqual(calls, [id]);
  await db.initDb();
  t.mock.timers.tick(121_000);
  await process();
  assert.deepEqual(calls, [id]);
});

test('a malformed journal never authorizes sending and leaves its original bytes available', async t => {
  const { id, process, calls, row, result } = prepare(t);
  conn.run("UPDATE android_push_deliveries SET attempt_log='broken',attempts=1 WHERE id=?", [id]);
  await process();
  assert.deepEqual(calls, []);
  assert.equal(row().attempt_log, 'broken');
  assert.equal(result().uncertain, true);
  assert.equal(result().previousAttempts, null);
  assert.equal(result().status, 'suppressed');
  assert.equal(result().error, 'journal_invalid');
  assert.equal(result().acceptedAt, null);
  assert.equal(result().needsReview, true);
});

test('a legacy chat store has an exact pre-migration copy and keeps old observations unknown', async t => {
  const { id, result } = prepare(t);
  conn.run("UPDATE android_push_deliveries SET attempts=2,status='sent',sent_at=?,receipt='prior' WHERE id=?", [stamp(), id]);
  const backup = path.join(root, 'migration-backups');
  const copies = () => fs.existsSync(backup) ? fs.readdirSync(backup).filter(k => k.startsWith('android-delivery-')) : [];
  for (const fields of [['attempt_log', 'lease_until'], ['attempt_log'], ['lease_until'],
    ['attempt_control'], ['attempt_control', 'attempt_log', 'lease_until']]) {
    const prior = copies();
    if (fields.includes('lease_until')) conn.run('DROP INDEX IF EXISTS idx_android_push_lease');
    for (const column of fields) conn.run('ALTER TABLE android_push_deliveries DROP COLUMN ' + column);
    const original = fs.readFileSync(chat);
    await db.initDb();
    await db.initDb();
    const added = copies().filter(k => !prior.includes(k));
    assert.equal(added.length, 1);
    assert.deepEqual(fs.readdirSync(path.join(backup, added[0])), ['chat.db']);
    assert.ok(fs.readFileSync(path.join(backup, added[0], 'chat.db')).equals(original));
    const view = result();
    assert.equal(view.status, 'sent');
    assert.equal(view.acceptedAt, stamp());
    assert.equal(view.previousAttempts, 2);
    assert.deepEqual(view.attemptHistory, []);
    assert.deepEqual([view.deviceReceiptAt, view.displayedAt, view.viewedAt], [null, null, null]);
  }
});

test('an empty transport reply cannot be called provider acceptance', async t => {
  const { process, result } = prepare(t);
  push.setPushSender(async () => '');
  assert.deepEqual(await process(), { sent: 0, failed: 1 });
  assert.equal(result().status, 'failed');
  assert.equal(result().acceptedAt, null);
  assert.equal(result().uncertain, true);
});

test('a failure too close to expiry has no scheduled retry outside the allowed window', async t => {
  const { process, result } = prepare(t);
  t.mock.timers.tick(285_000);
  push.setPushSender(async () => { throw providerError('messaging/server-unavailable'); });
  assert.equal((await process()).failed, 1);
  assert.equal(result().nextRetryAt, null);
  assert.equal(result().status, 'suppressed');
  assert.equal(result().error, 'expired');
});

test('a pending acknowledgement is replayed only as a receipt across a store reopen', async t => {
  const { id, process, result, calls } = prepare(t);
  const original = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (calls.length && String(to) === chat) throw new Error('write unavailable');
      original(from, to);
    };
    assert.equal((await process()).failed, 1);
  } finally { fs.renameSync = original; }
  t.mock.timers.tick(1_000);
  await db.initDb();
  assert.equal(result().attemptHistory[0].outcome, 'unknown');
  await process();
  t.mock.timers.tick(5_000);
  await process();
  const receipt = result();
  assert.deepEqual(calls, [id]);
  assert.equal(receipt.status, 'sent');
  assert.equal(receipt.acceptedAt, stamp());
  assert.equal(receipt.attemptHistory[0].outcome, 'unknown');
  assert.equal(receipt.attemptHistory[0].endedAt, stamp(1_000));
  assert.equal(receipt.attemptHistory[0].lateAcceptedAt, stamp());
  assert.equal(receipt.needsReview, false);
});

test('a failed snapshot leaves the original file and no unusable migration folder', async t => {
  const { result } = prepare(t);
  const backup = path.join(root, 'migration-backups');
  const copies = () => fs.existsSync(backup) ? fs.readdirSync(backup).filter(k => k.startsWith('android-delivery-')).sort() : [];
  const prior = copies();
  conn.run('DROP INDEX IF EXISTS idx_android_push_lease');
  conn.run('ALTER TABLE android_push_deliveries DROP COLUMN lease_until');
  const bytes = fs.readFileSync(chat);
  const original = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (String(to).startsWith(path.join(backup, 'android-delivery-'))) throw new Error('snapshot storage unavailable');
      original(from, to);
    };
    await assert.rejects(db.initDb(), /snapshot storage unavailable/);
  } finally { fs.renameSync = original; }
  const after = copies();
  assert.ok(bytes.equals(fs.readFileSync(chat)));
  await db.initDb();
  assert.equal(result().status, 'pending');
  assert.deepEqual(after, prior);
  assert.equal(copies().length, prior.length + 1);
});

test('a locally claimed but never submitted lease expires without manufacturing an uncertain result', async t => {
  const { id, process, result, calls } = prepare(t);
  const { PushJournal } = await import('./android-push-journal.js');
  const journal = new PushJournal(conn.queryAll, (sql, params) => conn.run(sql, params).changes);
  const initial = conn.queryOne<import('./android-push-journal.js').PushDelivery>(
    'SELECT * FROM android_push_deliveries WHERE id=?', [id])!;
  const lease = journal.claim(initial, 'a'.repeat(64), stamp(), Date.parse(initial.expires_at));
  assert.ok(lease);
  assert.equal(journal.claim(initial, 'a'.repeat(64), stamp(), Date.parse(initial.expires_at)), null);
  assert.equal(journal.begin({ ...lease, userId: 'wrong' }, stamp()), false);
  assert.equal(journal.begin({ ...lease, generation: 'wrong' }, stamp()), false);
  assert.equal(journal.begin({ ...lease, attemptId: 'wrong' }, stamp()), false);
  t.mock.timers.tick(119_999);
  await process();
  assert.equal(result().status, 'sending');
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  assert.equal(journal.begin(lease, new Date().toISOString()), false);
  assert.deepEqual(await process(), { sent: 1, failed: 0 });
  assert.deepEqual(calls, [id]);
  assert.equal(result().uncertain, false);
  assert.deepEqual(result().attemptHistory.map(a => a.outcome), ['not_submitted', 'accepted']);
  assert.equal(journal.finish(lease, { outcome: 'accepted', receipt: 'late' }, stamp(120_001)), false);
  assert.equal(result().receipt, 'accepted');
});

test('system backup byte image removes push dispatches including their journal', async t => {
  const { id, input, process, result, row } = prepare(t);
  await process();
  const [{ attemptId, fingerprint }] = JSON.parse(row().attempt_log);
  const live = db.exportChatDb();
  const material = [id, input.fid, attemptId, fingerprint];
  const before = material.map(v => live.includes(Buffer.from(v)));
  const safe = conn.sanitizeAndroidPushBackup(live);
  assert.deepEqual(material.map(v => live.includes(Buffer.from(v))), before);
  for (const value of material) {
    assert.ok(live.includes(Buffer.from(value)));
    assert.equal(safe.includes(Buffer.from(value)), false);
  }
  assert.equal(result().status, 'sent');
  assert.equal(result().attemptHistory[0].outcome, 'accepted');
});

test('recovery of live push leases does not scan the entire delivery history', () => {
  const plan = conn.queryAll<{ detail: string }>(
    'EXPLAIN QUERY PLAN SELECT * FROM android_push_deliveries WHERE sent_at IS NULL AND receipt IS NULL AND lease_until<=?',
    [stamp()]);
  assert.ok(plan.some(r => r.detail.includes('SEARCH') && r.detail.includes('idx_android_push_lease')), JSON.stringify(plan));
});

test('an unknown reply with a rotated binding never transfers the follow-up to a new target', async t => {
  const { id, input, process, result, calls } = prepare(t);
  push.setPushSender(async () => { calls.push(id); throw providerError(); });
  await process();
  push.registerDevice(uid, { ...input, fid: 'q'.repeat(22) });
  t.mock.timers.tick(120_000);
  await db.initDb();
  await process();
  assert.deepEqual(calls, [id]);
  assert.equal(result().needsReview, true);
  assert.equal(result().status, 'suppressed');
});

test('a successful retry of an unknown call retains the unresolved first observation', async t => {
  const { id, process, result, calls } = prepare(t);
  let intermediate: ReturnType<typeof result> | undefined;
  push.setPushSender(async message => {
    calls.push(message.data!.notificationId);
    if (calls.length === 1) throw providerError();
    intermediate = result();
    return 'accepted-retry';
  });
  await process();
  t.mock.timers.tick(16_001);
  await process();
  await db.initDb();
  assert.deepEqual(calls, [id, id]);
  assert.equal(result().receipt, 'accepted-retry');
  assert.deepEqual(result().attemptHistory.map(a => a.outcome), ['unknown', 'accepted']);
  assert.equal(result().needsReview, false);
  assert.equal(result().acceptedAt, stamp(16_001));
  assert.equal(intermediate?.status, 'sending');
  assert.equal(intermediate?.error, null);
  assert.equal(intermediate?.acceptedAt, null);
});

test('a stale delivery cannot claim a changed target or spend a different lease', async t => {
  const { id, result } = prepare(t);
  const { PushJournal } = await import('./android-push-journal.js');
  const journal = new PushJournal(conn.queryAll, (sql, params) => conn.run(sql, params).changes);
  const read = () => conn.queryOne<import('./android-push-journal.js').PushDelivery>(
    'SELECT * FROM android_push_deliveries WHERE id=?', [id])!;
  const current = read();
  const deadline = Date.parse(current.expires_at);
  const fingerprint = 'b'.repeat(64);
  conn.run("UPDATE android_push_deliveries SET title='new title' WHERE id=?", [id]);
  assert.equal(journal.claim(current, fingerprint, stamp(), deadline), null);
  assert.equal(journal.claim(read(), 'invalid', stamp(), deadline), null);
  assert.equal(result().attempts, 0);
  const lease = journal.claim(read(), fingerprint, stamp(), deadline)!;
  assert.ok(lease);
  const altered = { ...lease, leaseUntil: stamp(5_000) };
  assert.equal(journal.begin(altered, stamp()), false);
  assert.equal(journal.begin(lease, stamp(-1)), false);
  assert.equal(journal.begin(lease, stamp()), true);
  assert.equal(journal.finish(altered, { outcome: 'accepted', receipt: 'bad' }, stamp(1)), false);
  assert.equal(journal.finish(lease, { outcome: 'accepted', receipt: '   ' }, stamp(1)), false);
  assert.equal(journal.finish(lease, { outcome: 'accepted', receipt: 'good' }, stamp(1)), true);
  assert.equal(result().receipt, 'good');
});

test('an edited retry marker cannot manufacture a third attempt after an ambiguous submission', async t => {
  const { id, row, calls, process, result } = prepare(t);
  push.setPushSender(async () => { calls.push(id); throw providerError(); });
  await process();
  t.mock.timers.tick(16_000);
  await process();
  assert.equal(result().needsReview, true);
  const attempts = JSON.parse(row().attempt_log);
  attempts[1].limited = false;
  const damaged = JSON.stringify(attempts);
  conn.run(`UPDATE android_push_deliveries SET status='failed',attempt_log=? WHERE id=?`, [damaged, id]);
  t.mock.timers.tick(60_000);
  await db.initDb();
  await process();
  assert.deepEqual(calls, [id, id]);
  assert.equal(row().attempt_log, damaged);
  assert.equal(result().needsReview, true);
  assert.equal(result().error, 'journal_invalid');
});

test('a present but invalid receipt cannot produce proof of provider acceptance', async t => {
  const { id, process, result, calls } = prepare(t);
  conn.run("UPDATE android_push_deliveries SET status='sent',sent_at=?,receipt='  ',attempts=1 WHERE id=?", [stamp(), id]);
  await db.initDb();
  await process();
  assert.equal(result().acceptedAt, null);
  assert.equal(result().acceptedBy, null);
  assert.equal(result().uncertain, true);
  assert.equal(result().needsReview, true);
  assert.deepEqual(calls, []);
});

test('a prior unobserved submission has only one remaining safe follow-up', async t => {
  const { id, process, result, calls } = prepare(t);
  conn.run("UPDATE android_push_deliveries SET status='sending',attempts=1 WHERE id=?", [id]);
  await db.initDb();
  assert.equal(result().previousAttempts, 1);
  assert.equal(result().uncertain, true);
  push.setPushSender(async () => { calls.push(id); throw providerError('messaging/server-unavailable'); });
  await process();
  t.mock.timers.tick(90_000);
  await db.initDb();
  await process();
  assert.equal(result().needsReview, true);
  assert.equal(result().nextRetryAt, null);
  assert.equal(result().previousAttempts, 1);
  assert.deepEqual(result().attemptHistory.map(a => a.number), [2]);
  assert.deepEqual(calls, [id]);
});

test('a contradictory provider classification cannot reset the unknown budget', async t => {
  const { id, row, process, result, calls } = prepare(t);
  push.setPushSender(async () => { calls.push(id); throw providerError(); });
  await process();
  const [initial] = JSON.parse(row().attempt_log);
  assert.equal(initial.error, 'transport_failure');
  const damaged = JSON.stringify([{ ...initial, outcome: 'rejected' }]);
  conn.run('UPDATE android_push_deliveries SET attempt_log=? WHERE id=?', [damaged, id]);
  await db.initDb();
  push.setPushSender(async () => { calls.push(id); throw providerError('messaging/server-unavailable'); });
  for (const dt of [16_000, 30_000, 60_000]) {
    t.mock.timers.tick(dt);
    await process();
  }
  assert.deepEqual(calls, [id]);
  assert.equal(row().attempt_log, damaged);
  assert.equal(result().error, 'journal_invalid');
  assert.equal(result().needsReview, true);
});

test('an invalid registration immediately ends its own retry and all siblings', async t => {
  const { id, device, result, process, calls } = prepare(t);
  const other = push.queuePushTest(uid, device.id, new Date(epoch + 31_000)).id;
  t.after(() => { conn.run('DELETE FROM android_push_deliveries WHERE id=?', [other]); });
  push.setPushSender(async () => { calls.push(id); throw providerError('messaging/registration-token-not-registered'); });
  await process();
  assert.equal(result().status, 'suppressed');
  assert.equal(result().error, 'binding_invalid');
  assert.equal(result().attemptHistory[0].outcome, 'rejected');
  assert.equal(result().attemptHistory[0].nextRetryAt, null);
  assert.equal(result().nextRetryAt, null);
  const sibling = push.pushResult(uid, other);
  assert.equal(sibling.status, 'suppressed');
  assert.equal(sibling.error, 'device_revoked');
  assert.equal(sibling.nextRetryAt, null);
  await db.initDb();
  t.mock.timers.tick(66_000);
  await push.processPushQueue();
  assert.deepEqual(calls, [id]);
});

test('one receipt failing to persist twice cannot block an unrelated device or cause a resend', async t => {
  const { id, process, result, calls } = prepare(t);
  const extra = push.registerDevice(uid, { installationId: randomUUID(), installationKey: randomUUID(),
    fid: randomUUID().replaceAll('-', '').slice(0, 22), label: 'other', version: '0.77.0', permission: true });
  const other = push.queuePushTest(uid, extra.id).id;
  t.after(() => {
    conn.run('DELETE FROM android_push_deliveries WHERE id=?', [other]);
    push.revokeDevice(uid, extra.id);
  });
  const original = fs.renameSync;
  let faults = 0;
  try {
    fs.renameSync = (from, to) => {
      if (calls.length && String(to) === chat && faults < 2) { faults++; throw Error('simulated repeated failure'); }
      original(from, to);
    };
    assert.equal((await process()).failed, 1);
    t.mock.timers.tick(121_000);
    assert.equal((await push.processPushQueue()).sent, 1);
    assert.equal(faults, 2);
    assert.equal(push.pushResult(uid, other).status, 'sent');
  } finally { fs.renameSync = original; }
  await push.processPushQueue();
  await db.initDb();
  assert.equal(result().receipt, 'accepted');
  assert.equal(result().acceptedAt, stamp());
  assert.deepEqual(calls, [id, other]);
});

test('a lost claim during local proof repair is reported without leaking the provider receipt', async t => {
  const { id, process, calls } = prepare(t);
  const { allLogs } = await import('./log-service.js');
  const original = fs.renameSync;
  push.setPushSender(async () => { calls.push(id); return 'fixture-private-proof'; });
  try {
    fs.renameSync = (from, to) => {
      if (calls.length && String(to) === chat) throw Error('simulated proof failure');
      original(from, to);
    };
    await process();
  } finally { fs.renameSync = original; }
  conn.run('DELETE FROM android_push_deliveries WHERE id=?', [id]);
  t.mock.timers.tick(6_000);
  await process();
  await process();
  const messages = allLogs().filter(line => (line.data as { event?: string })?.event === 'push_receipt_conflict');
  assert.ok(messages.some(m => JSON.stringify(m).includes(id)));
  assert.ok(!JSON.stringify(messages).includes('fixture-private-proof'));
  assert.deepEqual(calls, [id]);
});

test('inconsistent pre-journal sending records remain blocked and preserve original evidence', async t => {
  const { id, process, result, calls } = prepare(t);
  for (const [attempts, receipt, sentAt] of [[0, null, null], [1, 'earlier', null], [1, null, stamp()]] as const) {
    conn.run(`UPDATE android_push_deliveries SET status='sending',attempts=?,receipt=?,sent_at=?,error=NULL,
              attempt_log=NULL,lease_until=NULL WHERE id=?`, [attempts, receipt, sentAt, id]);
    await db.initDb();
    await process();
    const view = result();
    assert.equal(view.status, 'suppressed');
    assert.equal(view.attempts, attempts);
    assert.equal(view.receipt, receipt);
    assert.equal(view.sentAt, sentAt);
    assert.equal(view.uncertain, true);
    assert.equal(view.needsReview, true);
    assert.equal(view.nextRetryAt, null);
    assert.deepEqual(calls, []);
  }
});

test('legacy values are sealed before publishing an Android migration snapshot', async () => {
  const { default: initSqlJs } = await import('sql.js');
  const SQL = await initSqlJs();
  const marker = 'fixture-plaintext-' + randomUUID();
  const backup = path.join(root, 'migration-backups');
  const copies = () => fs.existsSync(backup) ? fs.readdirSync(backup).filter(k => k.startsWith('android-delivery-')) : [];
  const prior = copies();
  conn.run(`INSERT INTO user_api_keys (id,user_id,api_key,created_at,updated_at) VALUES (?,?,?,?,?)`,
    [randomUUID(), uid, marker, stamp(), stamp()]);
  try {
    conn.run('ALTER TABLE android_push_deliveries DROP COLUMN attempt_log');
    assert.ok(fs.readFileSync(chat).includes(marker));
    await db.initDb();
    const added = copies().filter(k => !prior.includes(k));
    assert.equal(added.length, 1);
    const bytes = fs.readFileSync(path.join(backup, added[0], 'chat.db'));
    assert.equal(bytes.includes(marker), false);
    const snapshot = new SQL.Database(Uint8Array.from(bytes));
    const { readRows } = await import('./database/store-connection.js');
    try {
      assert.deepEqual(readRows(snapshot, 'PRAGMA quick_check', []), [{ quick_check: 'ok' }]);
      const fields = readRows<{ name: string }>(snapshot, 'PRAGMA table_info(android_push_deliveries)', []);
      assert.equal(fields.some(field => field.name === 'attempt_log'), false);
      const { isSealedWorkBuddyKey } = await import('./database/queries/credentials.js');
      const stored = readRows<{ api_key: string }>(snapshot, 'SELECT api_key FROM user_api_keys WHERE user_id=?', [uid]);
      assert.equal(stored.length, 1);
      assert.ok(isSealedWorkBuddyKey(stored[0].api_key));
    } finally { snapshot.close(); }
    assert.ok(conn.queryAll<{ name: string }>('PRAGMA table_info(android_push_deliveries)').some(f => f.name === 'attempt_log'));
    assert.equal(fs.readFileSync(chat).includes(marker), false);
  } finally {
    conn.run('DELETE FROM user_api_keys WHERE user_id=?', [uid]);
  }
});

for (const mode of ['after-repair', 'before-repair', 'after-reopen', 'same-turn']) {
  test('a failed timeout write never repeats the SDK request, proof ' + mode, async t => {
    const { process, calls, id, result } = prepare(t, true);
    let accept!: (proof: string) => void;
    const waiting = new Promise<string>(resolve => { accept = resolve; });
    push.setPushSender(async () => {
      calls.push(id);
      return calls.length === 1 ? waiting : 'unexpected';
    });
    const request = process();
    assert.deepEqual(calls, [id]);
    const original = fs.renameSync;
    let failures = 0;
    try {
      fs.renameSync = (from, to) => {
        if (String(to) === chat && failures++ === 0) throw Error('timeout write failure');
        original(from, to);
      };
      t.mock.timers.tick(120_000);
      if (mode === 'same-turn') accept('original');
      assert.equal((await request).failed, 1);
    } finally { fs.renameSync = original; }
    assert.equal(failures, 1);
    t.mock.timers.tick(1_000);
    if (mode === 'after-reopen') await db.initDb();
    if (mode === 'after-repair' || mode === 'after-reopen') {
      await process();
      assert.equal(result().status, 'suppressed');
      assert.equal(result().needsReview, true);
    }
    if (mode !== 'same-turn') accept('original');
    await new Promise<void>(resolve => setImmediate(resolve));
    await process();
    await db.initDb();
    await process();
    assert.deepEqual(calls, [id]);
    const view = result();
    assert.equal(view.status, 'sent');
    assert.equal(view.receipt, 'original');
    assert.equal(view.attemptHistory[0].outcome, 'unknown');
    assert.equal(view.attemptHistory[0].endedAt, stamp(120_000));
    assert.equal(view.attemptHistory[0].lateAcceptedAt, mode === 'same-turn' ? stamp(120_000) : stamp(121_000));
    const { allLogs } = await import('./log-service.js');
    assert.equal(allLogs().some(log => {
      const data = log.data as { event?: string; notificationId?: string } | undefined;
      return data?.event === 'push_receipt_conflict' && data.notificationId === id;
    }), false);
    assert.equal(view.needsReview, false);
  });
}
