import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-attempts-');
Object.assign(process.env, { NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC', DATA_DIR: root,
  BACKGROUND_JOBS_ENABLED: 'false', SMTP_HOST: 'smtp.163.com', SMTP_PORT: '465', SMTP_PASS: 'synthetic-only', IMAP_PASS: '' });
delete process.env.SMTP_USER;

const db = await import('./db.js');
const activity = await import('./activity-store.js');
const { setEmailTransportForTests } = await import('./email-service.js');
const { processNotificationQueue } = await import('./notification-service.js');
const { withPersistenceTransaction } = await import('./persistence.js');
await db.initDb();
await activity.initActivityDb();

const start = Date.parse('2035-01-01T12:00:00.000Z');
const at = (ms = 0) => new Date(Date.now() + ms).toISOString();
let index = 0;
const tick = (t: TestContext, iso: string) => t.mock.timers.tick(Date.parse(iso) - Date.now());

function fixture(t: TestContext, maxAttempts = 4, channel: 'email' | 'browser' | 'in_app' = 'email') {
  const userId = 'owner-' + ++index;
  t.mock.timers.enable({ apis: ['Date'], now: start - index * 3 * 86_400_000 });
  const email = userId + '@example.invalid';
  db.createUser({ id: userId, email, password_hash: 'synthetic', role: 'user', disabled: 0, created_at: at(), updated_at: at() });
  const target = (address = email) => db.upsertReminder({ id: userId, user_id: userId, enabled: 1, hour: 8,
    minute: 0, timezone: 'UTC', browser_enabled: 1, in_app_enabled: 1, email_enabled: 1, reminder_email: address,
    created_at: at(), updated_at: at() });
  target();
  const input = { userId, sourceType: 'reminder', sourceId: 'key-' + index, channel, kind: 'manual_notice',
    title: 'Synthetic title', body: 'Synthetic body', dedupeKey: 'key-' + index, maxAttempts, scheduledAt: at() };
  const { id } = activity.enqueueNotification(input);
  const get = () => activity.getNotification(id, userId)!;
  const receipt = () => activity.notificationReceipt(id, userId)!;
  const raw = () => (activity.exportUserActivity(userId).notifications as any[]).find(row => row.id === id);
  const claim = () => activity.leaseNotification(id, userId, at())!;
  return { id, email, input, userId, get, receipt, target, raw, claim };
}

test('sender keeps the delivery identity and message id across an explicit rejection', async t => {
  const { id, email, userId, get, receipt, input, raw } = fixture(t);
  const messages: unknown[] = [];
  setEmailTransportForTests({ async sendMail(message) {
    messages.push(message.messageId);
    return messages.length === 1 ? { rejected: [message.to], accepted: [] } : { accepted: [message.to] };
  } });
  const queuedAt = at();
  t.mock.timers.tick(4000);
  const began = at();
  const first = await processNotificationQueue();
  assert.equal(first.failed, 1);
  assert.match(String(messages[0]), /^<[a-z0-9-]+@[^<> ]+>$/i);
  const retryAt = at(300_000);
  assert.equal(get().nextRetryAt, retryAt);
  assert.equal(raw().status, 'suppressed');
  assert.equal(activity.listNotifications(userId, { status: 'failed' }).length, 1);
  assert.equal(activity.listNotifications(userId, { status: 'suppressed' }).length, 0);
  assert.equal(activity.enqueueNotificationDetailed(input).created, false);
  t.mock.timers.tick(299_999);
  assert.equal((await processNotificationQueue()).claimed, 0);
  t.mock.timers.tick(1);
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.equal(messages.length, 2);
  assert.equal(messages[0], messages[1]);
  assert.equal(get().attempts, 2);
  const saved = receipt();
  assert.equal(saved.deliveryId, id);
  assert.equal(saved.createdAt, queuedAt);
  assert.equal(saved.queuedAt, queuedAt);
  assert.equal(saved.acceptedAt, retryAt);
  assert.equal(saved.acceptedBy, 'smtp');
  assert.deepEqual(saved.attempts.map(a => [a.number, a.startedAt, a.submittedAt, a.endedAt, a.outcome, a.nextRetryAt]), [
    [1, began, began, began, 'rejected', retryAt],
    [2, retryAt, retryAt, retryAt, 'accepted', null],
  ]);
  assert.equal(saved.deviceReceiptAt, null);
  assert.equal(saved.displayedAt, null);
  assert.equal(saved.viewedAt, null);
  assert.ok(!JSON.stringify(saved).includes(email));
  assert.ok(!JSON.stringify(saved).includes(input.body));
  assert.equal(activity.notificationReceipt(id, 'other'), null);
  assert.equal(activity.retryNotification(id, userId), null);
});

test('an ambiguous submission consumes a separate retry slot and will not loop', async t => {
  const { id, userId, get, raw, receipt } = fixture(t);
  const calls: unknown[] = [];
  setEmailTransportForTests({ async sendMail(message) {
    calls.push(message.messageId);
    throw Object.assign(new Error('simulated disconnect'), { code: 'ECONNRESET' });
  } });
  await processNotificationQueue();
  assert.equal(calls.length, 1);
  assert.equal(raw().status, 'suppressed');
  assert.equal(get().status, 'failed');
  assert.equal(activity.retryNotification(id, userId), null);
  const next = get().nextRetryAt!;
  assert.ok(next >= at(300_000) && next <= at(330_000));
  tick(t, next);
  await processNotificationQueue();
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
  assert.equal(receipt().state, 'review');
  assert.equal(get().nextRetryAt, null);
  assert.deepEqual(receipt().attempts.map(a => a.outcome), ['unknown', 'unknown']);
  assert.equal(receipt().acceptedAt, null);
  for (let i = 0; i < 5; i++) {
    assert.equal(activity.retryNotification(id, userId, true), null);
    t.mock.timers.tick(60 * 60_000);
    assert.equal((await processNotificationQueue()).claimed, 0);
  }
  assert.equal(calls.length, 2);
});

test('changing the recipient after an unknown outcome blocks automatic replay', async t => {
  const { email, get, receipt, target } = fixture(t);
  const calls: unknown[] = [];
  setEmailTransportForTests({ async sendMail(message) {
    calls.push(message.to);
    return { pending: [message.to], accepted: [], rejected: [] };
  } });
  await processNotificationQueue();
  target('another@example.invalid');
  tick(t, get().nextRetryAt!);
  await processNotificationQueue();
  assert.deepEqual(calls, [email]);
  assert.equal(receipt().state, 'review');
  assert.deepEqual(receipt().attempts.map(a => a.outcome), ['unknown', 'not_submitted']);
  assert.equal(receipt().attempts[1].submittedAt, null);
});

test('a known rejection after an unknown result cannot create a third message', async t => {
  const { id, userId, get, receipt } = fixture(t);
  let calls = 0;
  setEmailTransportForTests({ async sendMail(message) {
    if (++calls === 1) throw new Error('reply lost');
    return { rejected: [message.to] };
  } });
  await processNotificationQueue();
  tick(t, get().nextRetryAt!);
  await processNotificationQueue();
  assert.equal(calls, 2);
  assert.equal(receipt().state, 'review');
  assert.equal(activity.retryNotification(id, userId, true), null);
  t.mock.timers.tick(90 * 60_000);
  assert.equal((await processNotificationQueue()).claimed, 0);
});

test('a verified no-call crash leaves a durable count, and late callbacks cannot finish the next lease', t => {
  const { id, userId, get, claim, raw, receipt } = fixture(t);
  assert.equal(activity.leaseNotification(id, 'other', at()), null);
  const original = claim();
  assert.ok(original);
  assert.equal(get().status, 'sending');
  assert.equal(raw().status, 'suppressed');
  assert.equal(claim(), null);
  assert.equal(activity.retryNotification(id, userId), null);
  t.mock.timers.tick(119_999);
  activity.recoverNotificationLeases(at());
  assert.equal(get().status, 'sending');
  t.mock.timers.tick(1);
  activity.recoverNotificationLeases(at());
  assert.equal(get().status, 'failed');
  assert.equal(get().lastError, 'process_interrupted');
  const current = claim();
  assert.ok(current);
  assert.notEqual(original.attemptId, current.attemptId);
  const before = get();
  assert.equal(activity.finishNotification(original, 'accepted'), false);
  assert.equal(activity.finishNotification(original, 'unknown'), false);
  activity.markNotificationFailed(id, 'stale');
  activity.markNotificationSent(id);
  activity.suppressNotification(id);
  assert.deepEqual(get(), before);
  assert.equal(activity.startNotificationSubmission(original, 'old'), null);
  assert.ok(activity.startNotificationSubmission(current, 'current'));
  assert.equal(activity.startNotificationSubmission(current, 'duplicate'), null);
  assert.equal(activity.finishNotification(current, 'accepted'), true);
  assert.equal(activity.finishNotification(original, 'rejected'), false);
  assert.equal(get().status, 'sent');
  assert.equal(raw().status, 'sent');
  assert.deepEqual(receipt().attempts.map(a => a.outcome), ['not_submitted', 'accepted']);
});

test('an expired submission is never treated as a known no-call, even after another sweep', t => {
  const { id, userId, get, receipt, claim, raw } = fixture(t);
  const current = claim();
  const trace = activity.startNotificationSubmission(current, 'fixed');
  assert.ok(trace);
  assert.equal(receipt().state, 'submitting');
  assert.equal(raw().status, 'suppressed');
  t.mock.timers.tick(120_000);
  activity.recoverNotificationLeases(at());
  assert.equal(receipt().state, 'uncertain');
  assert.equal(receipt().attempts[0].outcome, 'unknown');
  const first = get();
  activity.recoverNotificationLeases(at());
  assert.deepEqual(get(), first);
  assert.equal(activity.retryNotification(id, userId), null);
  assert.equal(claim(), null);
  tick(t, first.nextRetryAt!);
  const current2 = claim();
  assert.equal(activity.finishNotification(current, 'accepted'), false);
  assert.equal(activity.startNotificationSubmission(current2, 'fixed'), trace);
  t.mock.timers.tick(120_000);
  activity.recoverNotificationLeases(at());
  assert.equal(receipt().state, 'review');
  assert.equal(get().attempts, 2);
  assert.equal(get().nextRetryAt, null);
});

test('a confirmed retry preserves history and adds just one when exhausted', t => {
  const { id, userId, get, receipt, claim } = fixture(t, 1);
  const first = claim();
  assert.equal(activity.finishNotification(first, 'not_submitted'), true);
  assert.equal(get().attempts, 1);
  assert.equal(activity.retryNotification(id, 'other'), null);
  assert.equal(activity.retryNotification(id, userId)?.status, 'pending');
  assert.equal(activity.retryNotification(id, userId), null);
  assert.equal(get().attempts, 1);
  assert.equal(get().maxAttempts, 2);
  const second = claim();
  assert.ok(activity.startNotificationSubmission(second, 'same'));
  assert.equal(activity.finishNotification(second, 'rejected'), true);
  assert.equal(get().attempts, 2);
  assert.equal(get().nextRetryAt, null);
  assert.deepEqual(receipt().attempts.map(a => a.outcome), ['not_submitted', 'rejected']);
  t.mock.timers.tick(86_400_000);
  assert.equal(activity.retryNotification(id, userId), null);
  activity.recoverNotificationLeases(at());
  assert.equal(receipt().state, 'expired');
  assert.equal(claim(), null);
});

test('a receipt and the local message decision roll back together', t => {
  const { get, claim, receipt } = fixture(t, 4, 'in_app');
  const token = claim();
  const before = get();
  assert.throws(() => withPersistenceTransaction(() => {
    assert.equal(activity.finishNotification(token, 'accepted'), true);
    assert.equal(get().status, 'sent');
    throw new Error('rollback');
  }), /rollback/);
  assert.deepEqual(get(), before);
  assert.equal(receipt().attempts[0].outcome, 'active');
  assert.equal(activity.finishNotification(token, 'accepted'), true);
  assert.equal(receipt().acceptedBy, 'in_app');
  assert.equal(receipt().attempts[0].submittedAt, null);
});

for (const remaining of [31, 30, 1]) {
  test('a rejection with ' + remaining + ' minutes left cannot collapse the next backoff', async t => {
    const { get, receipt, claim } = fixture(t);
    let calls = 0;
    setEmailTransportForTests({ async sendMail(message) {
      calls++;
      return { rejected: [message.to] };
    } });
    await processNotificationQueue();
    t.mock.timers.tick((24 * 60 - remaining) * 60_000);
    await processNotificationQueue();
    assert.equal(calls, 2);
    for (let i = 0; i < 3; i++) {
      await processNotificationQueue();
      assert.equal(claim(), null);
    }
    assert.equal(calls, 2);
    if (remaining > 30) {
      assert.equal(get().nextRetryAt, at(1_800_000));
      tick(t, get().nextRetryAt!);
      await processNotificationQueue();
      assert.equal(calls, 3);
    }
    assert.equal(receipt().state, 'expired');
    assert.equal(get().nextRetryAt, null);
    assert.equal(claim(), null);
  });
}

test('a late positive SMTP acknowledgement cancels unsent replay without erasing the uncertainty', async t => {
  const { get, receipt } = fixture(t);
  let calls = 0;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  setEmailTransportForTests({ async sendMail(message) {
    calls++;
    await wait;
    return { accepted: [message.to] };
  } });
  const submitting = processNotificationQueue();
  assert.equal(calls, 1);
  t.mock.timers.tick(120_000);
  assert.equal((await processNotificationQueue()).claimed, 0);
  assert.equal(receipt().state, 'uncertain');
  const unknownAt = at();
  const next = get().nextRetryAt!;
  t.mock.timers.tick(1);
  release();
  const result = await submitting;
  assert.equal(result.sent, 1);
  assert.equal(receipt().attempts[0].endedAt, unknownAt);
  assert.equal(receipt().attempts[0].outcome, 'unknown');
  assert.equal(receipt().attempts[0].lateAcceptedAt, at());
  assert.equal(receipt().acceptedAt, at());
  assert.equal(get().status, 'sent');
  tick(t, next);
  assert.equal((await processNotificationQueue()).claimed, 0);
  assert.equal(calls, 1);
});

test('a synchronous compatibility call cannot manufacture SMTP acceptance', t => {
  const { id, get, receipt } = fixture(t);
  activity.markNotificationSent(id);
  assert.equal(get().status, 'pending');
  assert.ok(activity.claimNotification(id));
  activity.markNotificationSent(id);
  assert.equal(receipt().acceptedAt, null);
  assert.equal(receipt().acceptedBy, null);
  assert.equal(get().status, 'sending');
  activity.markNotificationFailed(id, 'not handed off');
  assert.equal(get().status, 'failed');
});

test('a forged lease cannot resolve an unknown or overwrite the completed delivery', t => {
  const { claim, get, receipt } = fixture(t);
  const token = claim();
  assert.ok(activity.startNotificationSubmission(token, 'same'));
  t.mock.timers.tick(120_000);
  activity.recoverNotificationLeases();
  const snapshot = receipt();
  assert.equal(activity.finishNotification({ ...token, userId: 'another' }, 'accepted'), false);
  assert.equal(activity.finishNotification({ ...token, attemptId: 'another' }, 'accepted'), false);
  assert.deepEqual(receipt(), snapshot);
  tick(t, get().nextRetryAt!);
  const next = claim();
  assert.ok(activity.startNotificationSubmission(next, 'same'));
  assert.equal(activity.finishNotification(next, 'accepted'), true);
  const completed = get();
  assert.equal(activity.finishNotification(token, 'accepted'), false);
  assert.deepEqual(get(), completed);
});

for (const outages of [1, 2]) {
  test('local commit failure after an observed acceptance retries only the write, outages=' + outages, async t => {
    const { receipt, get } = fixture(t);
    const accepted = at();
    let calls = 0;
    let failed = 0;
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (calls && failed < outages && String(to) === path.join(root, 'activity.db')) {
        failed++;
        throw Object.assign(new Error('synthetic activity write failure'), { code: 'EIO' });
      }
      rename(from, to);
    });
    setEmailTransportForTests({ async sendMail(message) {
      calls++;
      return { accepted: [message.to] };
    } });
    const result = await processNotificationQueue();
    assert.equal(failed, outages);
    if (outages === 1) {
      assert.equal(result.sent, 1);
      assert.equal(get().status, 'sent');
    } else {
      assert.equal(result.failed, 1);
      assert.equal(get().status, 'sending');
    }
    t.mock.timers.tick(120_000);
    await processNotificationQueue();
    assert.equal(receipt().acceptedAt, accepted);
    assert.deepEqual(receipt().attempts.map(a => a.outcome), ['accepted']);
    assert.equal(get().status, 'sent');
    t.mock.timers.tick(330_000);
    assert.equal((await processNotificationQueue()).claimed, 0);
    assert.equal(calls, 1);
  });
}
