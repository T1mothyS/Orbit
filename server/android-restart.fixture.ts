import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';
import { assertTemporaryTestPath } from './runtime/test-data-directory.js';
import { PushJournal, type PushDelivery } from './android-push-journal.js';

const root = process.env.DATA_DIR;
assert.ok(root && process.env.NODE_ENV === 'test');
assertTemporaryTestPath(root);
assert.equal(fs.readFileSync(path.join(root, 'owner.marker'), 'utf8'), 'push-recovery');
const phase = process.argv[2];
const times: Record<string, number> = { claim: 0, submit: 1, recover: 2, followup: 10, verify: 11, reopen: 240 };
assert.ok(Object.hasOwn(times, phase));
mock.timers.enable({ apis: ['Date'], now: Date.parse('2032-04-11T12:00:00.000Z') + times[phase] * 1000 });
const db = await import('./db.js');
const store = await import('./database/connection.js');
const push = await import('./android-push.js');
await db.initDb();

const uid = 'push-recovery';
const ids = path.join(root, 'delivery.ids');
const observed = path.join(root, 'provider.ids');
const read = (id: string) => store.queryOne<PushDelivery>('SELECT * FROM android_push_deliveries WHERE id=?', [id])!;
const view = (id: string) => push.pushResult(uid, id);
push.setPushSender(async message => {
  assert.ok(message.data?.notificationId);
  const id = message.data.notificationId;
  fs.appendFileSync(observed, id + '\n');
  if (phase === 'followup') {
    // Even a previous worker recovering all 'sending' rows could not
    // automatically issue another request for this final attempt.
    const prior = read(id);
    assert.equal(prior.status, 'suppressed');
    assert.equal(view(id).status, 'sending');
    assert.equal(view(id).attempts, 2);
    process.exit(73);
  }
  if (phase === 'submit' && id === fs.readFileSync(ids, 'utf8').split('\n')[1]) process.exit(72);
  return 'synthetic-accepted';
});

if (phase === 'claim') {
  const at = new Date().toISOString();
  db.createUser({ id: uid, email: 'cold@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: at, updated_at: at });
  const queued = ['a', 'b'].map(letter => {
    const device = push.registerDevice(uid, { installationId: randomUUID(), installationKey: randomUUID(),
      fid: letter.repeat(22), permission: true, label: 'test', version: '0.77.0' });
    return push.queuePushTest(uid, device.id);
  });
  fs.writeFileSync(ids, queued.map(row => row.id).join('\n'), { flag: 'wx' });
  const journal = new PushJournal(store.queryAll, (sql, params) => store.run(sql, params).changes);
  const row = read(queued[0].id);
  assert.ok(journal.claim(row, 'a'.repeat(64), at, Date.parse(row.expires_at)));
  assert.equal(view(row.id).attemptHistory[0].submittedAt, null);
  assert.equal(fs.existsSync(observed), false);
  process.exit(71);
}
const [first, second] = fs.readFileSync(ids, 'utf8').split('\n');
const calls = () => fs.readFileSync(observed, 'utf8').trim().split('\n');
if (phase === 'submit') {
  assert.equal(view(first).uncertain, false);
  assert.equal(view(first).attemptHistory[0].outcome, 'not_submitted');
  assert.equal((await push.processPushQueue(undefined, first)).sent, 1);
  assert.equal(view(first).attemptHistory[1].outcome, 'accepted');
  await push.processPushQueue(undefined, second);
  assert.fail('expected a stop after the external call');
}
assert.equal(view(first).status, 'sent');
assert.equal(view(first).receipt, 'synthetic-accepted');
assert.equal(view(first).deviceReceiptAt, null);
if (phase === 'recover' || phase === 'followup') {
  assert.deepEqual(calls(), [first, second]);
  assert.equal(view(second).status, 'failed');
  assert.equal(view(second).error, 'process_interrupted');
  assert.equal(view(second).uncertain, true);
  assert.equal(view(second).acceptedAt, null);
  assert.equal(view(second).attemptHistory[0].outcome, 'unknown');
  if (phase === 'followup') {
    await push.processPushQueue();
    assert.fail('expected a stop during the bounded follow-up');
  }
} else {
  assert.equal(view(second).needsReview, true);
  assert.equal(view(second).status, 'suppressed');
  assert.equal(view(second).nextRetryAt, null);
  assert.deepEqual(view(second).attemptHistory.map(a => a.outcome), ['unknown', 'unknown']);
  assert.deepEqual(await push.processPushQueue(), { sent: 0, failed: 0 });
  assert.deepEqual(calls(), [first, second, second]);
}
