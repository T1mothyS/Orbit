import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';
import { assertTemporaryTestPath } from './runtime/test-data-directory.js';

const directory = process.env.DATA_DIR;
assert.ok(directory && process.env.NODE_ENV === 'test');
assertTemporaryTestPath(directory);
assert.equal(fs.readFileSync(path.join(directory, 'fixture.marker'), 'utf8'), 'delivery-recovery');
const phase = process.argv[2];
const userId = 'fixture-owner';
const initial = Date.parse('2035-03-10T03:10:00.000Z');
const offsets: Record<string, number> = { claim: 0, accept: 0, recover: 0, early: 299_999, retry: 330_000, verify: 500_000 };
assert.ok(Object.hasOwn(offsets, phase));
mock.timers.enable({ apis: ['Date'], now: initial + offsets[phase] });
const at = new Date().toISOString();
const db = await import('./db.js');
const activity = await import('./activity-store.js');
const { processNotificationQueue } = await import('./notification-service.js');
const { setEmailTransportForTests } = await import('./email-service.js');
await db.initDb();
await activity.initActivityDb();

if (phase === 'claim') {
  db.createUser({ id: userId, email: 'owner@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: at, updated_at: at });
  db.upsertReminder({ id: userId, user_id: userId, enabled: 1, hour: 8, minute: 0, email_enabled: 1,
    timezone: 'UTC', created_at: at, updated_at: at });
  const item = activity.enqueueNotification({ userId, channel: 'email', sourceType: 'reminder',
    sourceId: 'stable', kind: 'manual', title: 'synthetic', body: 'fixture', scheduledAt: at, dedupeKey: 'stable' });
  fs.writeFileSync(path.join(directory, 'row'), item.id, { flag: 'wx' });
}
const id = fs.readFileSync(path.join(directory, 'row'), 'utf8');
const item = () => activity.getNotification(id, userId)!;
const receipt = () => activity.notificationReceipt(id, userId)!;
const pathToTrace = path.join(directory, 'mailbox');
const inbox = () => fs.existsSync(pathToTrace) ? fs.readFileSync(pathToTrace, 'utf8').trim().split('\n') : [];

setEmailTransportForTests({ async sendMail(message) {
  assert.ok(phase === 'accept' || phase === 'retry', 'unexpected submission');
  assert.equal(message.to, 'owner@example.invalid');
  assert.equal(receipt().state, 'submitting');
  assert.equal(typeof message.messageId, 'string');
  fs.appendFileSync(pathToTrace, message.messageId + '\n');
  return { accepted: [message.to] };
} });

if (phase === 'accept') {
  assert.equal(item().lastError, 'process_interrupted');
  assert.equal(item().status, 'failed');
  assert.deepEqual(receipt().attempts.map(a => a.outcome), ['not_submitted']);
  assert.equal(inbox().length, 0);
}
if (phase === 'recover' || phase === 'early' || phase === 'retry') {
  assert.equal(receipt().state, 'uncertain');
  assert.equal(item().attempts, 2);
  assert.equal(inbox().length, 1);
  assert.equal(activity.retryNotification(id, userId, true), null);
  const next = item().nextRetryAt!;
  const checkpoint = path.join(directory, 'retry');
  if (phase === 'recover') {
    assert.ok(Date.parse(next) - initial >= 300_000 && Date.parse(next) - initial <= 330_000);
    fs.writeFileSync(checkpoint, next, { flag: 'wx' });
  } else assert.equal(next, fs.readFileSync(checkpoint, 'utf8'));
}
const result = await processNotificationQueue((_message, _error, event) => {
  // Exit inside the callback. No promise cleanup or later notification write may execute.
  if (phase === 'claim' && event?.event === 'notification_claimed') process.exit(77);
  if (phase === 'accept' && event?.event === 'email_smtp_accepted') process.exit(78);
  if (phase === 'retry' && event?.event === 'notification_sent') process.exit(79);
});
assert.equal(result.claimed, 0);
if (phase === 'verify') {
  assert.equal(item().status, 'sent');
  assert.equal(item().attempts, 3);
  assert.equal(item().nextRetryAt, null);
  assert.deepEqual(receipt().attempts.map(a => a.outcome), ['not_submitted', 'unknown', 'accepted']);
  assert.equal(receipt().acceptedBy, 'smtp');
  assert.equal(inbox().length, 2);
  assert.equal(new Set(inbox()).size, 1);
  assert.equal(activity.retryNotification(id, userId, true), null);
  assert.equal(activity.listNotifications(userId).length, 1);
} else {
  assert.ok(phase === 'recover' || phase === 'early');
  assert.equal(inbox().length, 1);
}
mock.timers.reset();
