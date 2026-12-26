import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import { applyControl, controlView } from './notification-controls.js';
import type { NotificationAttemptRow } from './notification-attempts.js';

const root = createTemporaryFixture('orbit-control-');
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
const { availableBrowserPopups } = await import('./notification-policy.js');
const { withPersistenceTransaction } = await import('./persistence.js');
const server = api.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}/api/notifications/`;
test.after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});
const at = () => new Date().toISOString();
function createAccount() {
  const id = randomUUID();
  const account = db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: at(), updated_at: at() });
  db.upsertReminder({ id, user_id: id, enabled: 1, hour: 9, minute: 0, timezone: 'UTC',
    email_enabled: 1, browser_enabled: 1, created_at: at(), updated_at: at() });
  return account;
}
type Actor = ReturnType<typeof createAccount> | null;
let number = 0;
function scenario(t: TestContext, channel: 'email' | 'browser' = 'email') {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2035-01-01T12:00:00Z') - ++number * 3 * 86_400_000 });
  const owner = createAccount(), other = createAccount();
  const { id } = store.enqueueNotification({ userId: owner.id, sourceType: 'reminder', sourceId: 'fixture',
    kind: 'regular', channel, title: 'private title', body: 'private data', scheduledAt: at(), dedupeKey: randomUUID() });
  const get = () => store.getNotification(id, owner.id)!;
  const request = async (actor: Actor, operation?: object) => {
    const suffix = operation ? '/control' : '/receipt';
    const response = await fetch(base + id + suffix + '?userId=' + owner.id, {
      method: operation ? 'POST' : 'GET',
      headers: { ...(actor && { Authorization: 'Bearer ' + api.signUserToken(actor) }),
        'Content-Type': 'application/json', Connection: 'close' },
      body: operation && JSON.stringify({ ...operation, userId: owner.id }),
    });
    if (response.status === 200) {
      assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
      return { status: response.status, receipt: (await response.json() as any).receipt };
    }
    await response.text();
    return { status: response.status, receipt: null };
  };
  const read = async () => {
    const response = await request(owner);
    assert.equal(response.status, 200);
    assert.equal(response.receipt.deliveryId, id);
    return response.receipt;
  };
  const control = (revision: string, action: string, extra: object = {}) =>
    request(owner, { revision, action, confirm: true, ...extra });
  const claim = () => store.leaseNotification(id, owner.id)!;
  return { owner, other, id, get, request, read, control, claim };
}

test('only the signed-in owner sees a sanitized receipt and may pause or resume its exact revision', async t => {
  const x = scenario(t);
  const initial = await x.read();
  assert.deepEqual(initial.actions, ['pause']);
  assert.equal(initial.state, 'pending');
  const proposed = { action: 'pause', confirm: true, revision: initial.revision };
  for (const actor of [null, x.other]) {
    const expected = actor ? 404 : 401;
    assert.equal((await x.request(actor)).status, expected);
    assert.equal((await x.request(actor, proposed)).status, expected);
  }
  for (const invalid of [{ ...proposed, action: 'send' }, { ...proposed, confirm: 'true' }, { action: 'pause' }]) {
    assert.equal((await x.request(x.owner, invalid)).status, 400);
  }
  assert.deepEqual(await x.read(), initial);
  const results = await Promise.all([x.request(x.owner, proposed), x.request(x.owner, proposed)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const paused = await x.read();
  assert.equal(paused.state, 'paused');
  assert.equal(x.get().status, 'suppressed');
  assert.equal(x.claim(), null);
  assert.equal(store.retryNotification(x.id, x.owner.id), null);
  let count = 0;
  setEmailTransportForTests({ async sendMail(m) { count++; return { accepted: [m.to] }; } });
  assert.equal((await processNotificationQueue()).claimed, 0);
  const resumed = await x.control(paused.revision, 'resume');
  assert.equal(resumed.status, 200);
  assert.equal(resumed.receipt.state, 'pending');
  assert.notEqual(resumed.receipt.revision, initial.revision);
  assert.equal((await x.request(x.owner, proposed)).status, 409);
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.equal(count, 1);
  const done = await x.read();
  assert.equal(done.acceptedBy, 'smtp');
  assert.equal(done.attempts.length, 1);
  assert.deepEqual(done.actions, []);
  for (const denied of ['private title', 'private data', 'fingerprint', 'attemptId', x.owner.email, x.owner.id]) {
    assert.ok(!JSON.stringify(done).includes(denied));
  }
  assert.equal((await x.control(done.revision, 'pause')).status, 409);
});

test('pause keeps the original backoff, attempt count and deadline across a transaction rollback', async t => {
  const x = scenario(t);
  const submission = x.claim();
  assert.ok(store.startNotificationSubmission(submission, 'frozen'));
  assert.equal((await x.control((await x.read()).revision, 'pause')).status, 409);
  assert.equal(store.finishNotification(submission, 'rejected'), true);
  const retry = await x.read();
  assert.equal(retry.nextRetryAt, x.get().nextRetryAt);
  assert.throws(() => withPersistenceTransaction(() => {
    assert.ok(store.controlNotification(x.id, x.owner.id, { action: 'pause', revision: retry.revision, confirm: true }));
    throw new Error('rollback');
  }), /rollback/);
  assert.deepEqual(await x.read(), retry);
  const paused = (await x.control(retry.revision, 'pause')).receipt;
  assert.equal(paused.deadline, retry.deadline);
  const resumed = (await x.control(paused.revision, 'resume')).receipt;
  assert.equal(resumed.nextRetryAt, retry.nextRetryAt);
  assert.deepEqual(resumed.attempts, retry.attempts);
  assert.equal(x.claim(), null);
  const held = (await x.control(resumed.revision, 'pause')).receipt;
  t.mock.timers.tick(86_400_000);
  assert.equal((await x.control(held.revision, 'resume')).status, 409);
  store.recoverNotificationLeases();
  assert.equal((await x.read()).state, 'expired');
  assert.equal(x.claim(), null);
});

for (const outcome of ['observed', 'stop']) {
  test('manual review ' + outcome + ' ends automatic replay without inventing acceptance or viewing', async t => {
    const x = scenario(t);
    let calls = 0;
    setEmailTransportForTests({ async sendMail() { calls++; throw new Error('ambiguous response'); } });
    await processNotificationQueue();
    const open = await x.read();
    assert.equal(open.state, 'uncertain');
    assert.equal((await x.control(open.revision, 'review', { result: 'accepted' })).status, 400);
    const paused = (await x.control(open.revision, 'pause')).receipt;
    assert.deepEqual(paused.actions, ['resume', 'review']);
    assert.equal((await x.control(paused.revision, 'resume')).status, 409);
    assert.equal((await x.control(paused.revision, 'resume', { acceptDuplicate: 'true' })).status, 409);
    const result = await x.control(paused.revision, 'review', { result: outcome });
    assert.equal(result.status, 200);
    const closed = await x.read();
    assert.equal(closed.review?.result, outcome);
    assert.equal(closed.state, 'reviewed');
    assert.equal(closed.nextRetryAt, null);
    assert.equal(closed.acceptedAt, null);
    assert.equal(closed.viewedAt, null);
    assert.deepEqual(closed.actions, []);
    assert.deepEqual(closed.attempts, open.attempts);
    assert.equal(store.retryNotification(x.id, x.owner.id, true), null);
    assert.equal((await x.control(closed.revision, 'resume', { acceptDuplicate: true })).status, 409);
    t.mock.timers.tick(3600_000);
    assert.equal((await processNotificationQueue()).claimed, 0);
    assert.equal(calls, 1);
  });
}

test('explicit resume of an uncertain delivery cannot bypass the retry floor or the duplicate budget', async t => {
  const x = scenario(t);
  const ids: unknown[] = [];
  setEmailTransportForTests({ async sendMail(message) { ids.push(message.messageId); throw new Error('lost reply'); } });
  await processNotificationQueue();
  const open = await x.read();
  const paused = (await x.control(open.revision, 'pause')).receipt;
  const resume = (await x.control(paused.revision, 'resume', { acceptDuplicate: true })).receipt;
  assert.equal(resume.state, 'uncertain');
  assert.equal(resume.nextRetryAt, open.nextRetryAt);
  assert.equal(x.claim(), null);
  t.mock.timers.tick(330_000);
  await processNotificationQueue();
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  const next = await x.read();
  assert.equal(next.state, 'review');
  assert.deepEqual(next.actions, ['review']);
  assert.equal((await x.control(next.revision, 'resume', { acceptDuplicate: true })).status, 409);
  assert.equal((await x.control(next.revision, 'review', { result: 'stop' })).status, 200);
});

test('a late provider receipt may supersede a pending pause, never authorize a resend', async t => {
  const x = scenario(t);
  const lease = x.claim();
  assert.ok(store.startNotificationSubmission(lease, 'same'));
  t.mock.timers.tick(120_000);
  store.recoverNotificationLeases();
  const paused = (await x.control((await x.read()).revision, 'pause')).receipt;
  assert.equal(store.recordSmtpAcceptance(lease), true);
  assert.equal((await x.control(paused.revision, 'resume', { acceptDuplicate: true })).status, 409);
  assert.equal((await x.read()).acceptedAt, at());
  assert.equal(x.get().status, 'sent');
});

test('account restore keeps only untrusted history, never a claim, grant, private fingerprint or SMTP proof', async t => {
  const x = scenario(t);
  const lease = x.claim();
  assert.ok(store.startNotificationSubmission(lease, 'frozen'));
  assert.equal(store.recordSmtpAcceptance(lease), true);
  const before = await x.read();
  const backup = store.exportUserActivity(x.owner.id);
  const row = backup.notifications[0] as any;
  assert.ok(!JSON.stringify(row).includes(lease.attemptId));
  assert.ok(!JSON.stringify(row).includes('fingerprint'));
  assert.equal(row.retry_requested_at, undefined);
  Object.assign(row, { attempt_gate: 'requested', retry_requested_at: at(), status: 'failed',
    attempt_control: '{"prior":"requested"}', lease_until: at() });
  assert.equal(store.restoreUserActivity(x.owner.id, backup, 'replace').notifications, 1);
  const saved = await x.read();
  assert.equal(saved.state, 'imported');
  assert.deepEqual(saved.importedHistory, before.attempts);
  assert.equal(saved.acceptedBy, null);
  assert.equal(saved.acceptedAt, null);
  assert.equal(saved.queuedAt, null);
  assert.deepEqual(saved.actions, []);
  assert.equal(store.retryNotification(x.id, x.owner.id, true), null);
  assert.equal(x.claim(), null);
  const again = store.exportUserActivity(x.owner.id);
  store.restoreUserActivity(x.owner.id, again, 'replace');
  assert.deepEqual((await x.read()).importedHistory, before.attempts);
  assert.equal((await processNotificationQueue()).claimed, 0);
});

test('a restored sent browser row remains archival and cannot trigger another popup', async t => {
  const x = scenario(t, 'browser');
  await processNotificationQueue();
  assert.equal(availableBrowserPopups(x.owner.id).length, 1);
  const backup = store.exportUserActivity(x.owner.id);
  store.restoreUserActivity(x.owner.id, backup, 'replace');
  assert.equal(x.get().status, 'sent');
  assert.equal(availableBrowserPopups(x.owner.id).length, 0);
  assert.equal((await x.read()).state, 'imported');
});

for (const [attempts, limit] of [[1, 1], [2, 1], [12, 15]]) {
  for (const paused of [false, true]) {
    test(`exhausted uncertain delivery is review-only (${attempts}/${limit}, paused=${paused})`, () => {
      const now = at();
      const row: NotificationAttemptRow = {
        user_id: randomUUID(), id: randomUUID(), channel: 'email', kind: 'regular', source_type: 'reminder',
        status: 'suppressed', attempts, max_attempts: limit, sent_at: null, updated_at: now, created_at: now,
        scheduled_at: now, next_retry_at: new Date(Date.now() + 300_000).toISOString(), lease_until: null,
        attempt_gate: paused ? 'paused_uncertain' : 'uncertain',
        attempt_control: paused ? JSON.stringify({ change: 'fixture', prior: 'uncertain', pausedAt: now }) : null,
        receipt_archive: null, retry_requested_at: null, quiet_until: null, attempt_log: null,
        attempt_deadline: new Date(Date.now() + 86_400_000).toISOString(),
      };
      const view = controlView(row, now);
      const command = { revision: view.revision, confirm: true, acceptDuplicate: true };
      assert.equal(applyControl(row, { ...command, action: paused ? 'resume' : 'pause' }, now,
        () => assert.fail('must not write when budget is exhausted')), false);
      assert.deepEqual(view.actions, ['review']);
      assert.equal(view.requiresDuplicateConsent, false);
      assert.equal(applyControl(row, { ...command, action: 'review', result: 'stop' }, now, () => 1), true);
    });
  }
}
