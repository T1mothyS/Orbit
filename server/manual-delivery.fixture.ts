import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';
import { assertTemporaryTestPath } from './runtime/test-data-directory.js';

const directory = process.env.DATA_DIR;
assert.ok(directory && process.env.NODE_ENV === 'test');
assertTemporaryTestPath(directory);
assert.equal(fs.readFileSync(path.join(directory, 'fixture.marker'), 'utf8'), 'manual-recovery');
const phase = process.argv[2];
assert.ok(['weather', 'smtp', 'verify', 'reopen'].includes(phase));
const clock = Date.parse('2035-09-09T08:00:00Z');
mock.timers.enable({ apis: ['Date'], now: clock + (phase === 'reopen' ? 86_400_000 : 0) });
const now = new Date().toISOString();
const db = await import('./db.js');
const store = await import('./activity-store.js');
const { sendManualDigest } = await import('./manual-digest.js');
const { processNotificationQueue } = await import('./notification-service.js');
const { setEmailTransportForTests } = await import('./email-service.js');
await db.initDb();
await (await import('./schedule-store.js')).initScheduleDb();
await (await import('./reminder-store.js')).initReminderDb();
await store.initActivityDb();
const userId = 'manual-owner';
const recipient = 'fixture@example.invalid';
const first = '00000000-0000-4000-8000-111111111111';
const second = '00000000-0000-4000-8000-222222222222';
const trace = path.join(directory, 'submitted');
if (phase === 'weather') {
  db.createUser({ id: userId, email: recipient, password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: now, updated_at: now });
  db.upsertReminder({ id: userId, user_id: userId, enabled: 0, hour: 9, minute: 0, email_enabled: 0,
    timezone: 'UTC', home_latitude: 32, home_longitude: 112, home_timezone: 'UTC', home_location_name: 'fixture',
    created_at: now, updated_at: now });
}
const actor = { userId, authVersion: db.getUserById(userId)!.auth_version ?? 0 };
const receipt = (op: string) => store.notificationReceipt(store.manualDigestByOperation(userId, op)!.id, userId)!;
const send = (op: string) => sendManualDigest(actor, op, () => true);
mock.method(globalThis, 'fetch', async () => {
  if (phase === 'weather') {
    assert.equal(receipt(first).state, 'claimed');
    process.exit(77);
  }
  return new Response('offline', { status: 503 });
});
let calls = 0;
setEmailTransportForTests({ async sendMail(message) {
  calls++;
  assert.equal(phase, 'smtp');
  assert.equal(message.to, recipient);
  assert.equal(receipt(second).state, 'submitting');
  fs.writeFileSync(trace, 'one handoff', { flag: 'wx' });
  process.exit(78);
} });
if (phase === 'weather') {
  await send(first);
  assert.fail('weather callback never ran');
}
assert.equal(receipt(first).attempts[0].outcome, 'not_submitted');
assert.equal(receipt(first).nextRetryAt, null);
assert.deepEqual(receipt(first).actions, []);
assert.equal((await send(first)).state, 'not_submitted');
if (phase === 'smtp') {
  await send(second);
  assert.fail('submission callback never ran');
}
assert.equal(receipt(second).attempts[0].outcome, 'unknown');
assert.deepEqual(receipt(second).actions, ['review']);
assert.equal((await send(second)).state, 'unknown');
assert.equal((await processNotificationQueue()).claimed, 0);
assert.equal(store.listNotifications(userId).length, 2);
assert.equal(fs.readFileSync(trace, 'utf8'), 'one handoff');
assert.equal(calls, 0);
mock.timers.reset();
