import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Message } from 'firebase-admin/messaging';
import type { PushDelivery } from './android-push.js';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

process.env.DATA_DIR = createTemporaryFixture('orbit-android-delivery-');
const db = await import('./db.js');
const activity = await import('./activity-store.js');
const schedules = await import('./schedule-store.js');
const reminders = await import('./reminder-store.js');
const conn = await import('./database/connection.js');
const push = await import('./android-push.js');
await db.initDb();
await activity.initActivityDb();
await schedules.initScheduleDb();
await reminders.initReminderDb();

const epoch = Date.parse('2030-05-15T05:00:00.000Z');
const at = (offset = 0) => new Date(epoch + offset).toISOString();
const failure = (code = 'messaging/server-unavailable') => Object.assign(new Error('synthetic'), { code });
const fid = () => randomUUID().replaceAll('-', '').slice(0, 22);
const delivery = (id: string) => conn.queryOne<PushDelivery>('SELECT * FROM android_push_deliveries WHERE id=?', [id])!;
function user() {
  const id = randomUUID();
  db.createUser({ id, email: `${id}@example.invalid`, password_hash: 'synthetic', role: 'user', disabled: 0,
    created_at: at(), updated_at: at() });
  return id;
}

function scenario(t: TestContext, minutes = 0) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(epoch) });
  const uid = user(), event = randomUUID();
  schedules.createSchedule({
    id: event, user_id: uid, calendar_id: 'personal', type: 'event', title: '合成事项',
    start_time: at(minutes * 60_000), end_time: at(minutes * 60_000), all_day: false, is_unscheduled: false,
    is_completed: false, is_repeated: false, category: 'work', priority: 'medium', reminders: [String(minutes)], is_high_risk: false,
  });
  const calls: Message[] = [];
  const previous = push.setPushSender(async message => { calls.push(message); return 'accepted'; });
  push.setPushEnabled(uid, true);
  t.after(() => {
    push.setPushSender(previous);
    push.setPushEnabled(uid, false);
    conn.run('DELETE FROM android_push_deliveries WHERE user_id=?', [uid]);
  });
  function bind() {
    const input = { installationId: randomUUID(), installationKey: randomUUID(), fid: fid(),
      label: 'synthetic', version: '0.77.0', permission: true };
    const device = push.registerDevice(uid, input);
    const row = () => conn.queryOne<PushDelivery>(
      'SELECT * FROM android_push_deliveries WHERE user_id=? AND device_id=? AND schedule_id=?',
      [uid, device.id, event])!;
    return { input, device, row };
  }
  return { uid, event, bind, calls };
}

for (const switchAccount of [true, false]) {
  test('late invalid registration cannot revoke a new ' + (switchAccount ? 'account' : 'binding'), async t => {
    const { uid, bind } = scenario(t);
    const target = switchAccount ? user() : uid;
    const { input, device, row } = bind();
    await push.scanPushReminders();
    let queued = '';
    push.setPushSender(async () => {
      push.registerDevice(target, { ...input, fid: fid() });
      queued = push.queuePushTest(target, device.id).id;
      throw failure('messaging/registration-token-not-registered');
    });
    try {
      assert.deepEqual(await push.processPushQueue(), { sent: 0, failed: 1 });
      assert.ok(queued);
      assert.equal(row().attempts, 1);
      assert.deepEqual(push.publicDevices(target).map(item => item.id), [device.id]);
      assert.equal(delivery(queued).status, 'pending');
      push.setPushSender(async () => 'accepted');
      assert.deepEqual(await push.processPushQueue(undefined, queued), { sent: 1, failed: 0 });
      assert.equal(push.pushResult(target, queued).status, 'sent');
    } finally {
      if (queued) conn.run('DELETE FROM android_push_deliveries WHERE id=?', [queued]);
    }
  });
}

test('an earlier send cannot suppress the next device after it refreshes and rescans', async t => {
  const { uid, bind, calls } = scenario(t);
  const pair = [bind(), bind()];
  await push.scanPushReminders();
  const replacement = fid();
  push.setPushSender(async message => {
    calls.push(message);
    if (calls.length === 1) {
      const other = pair.find(item => item.input.fid !== ('fid' in message && message.fid))!;
      push.registerDevice(uid, { ...other.input, fid: replacement });
      await push.scanPushReminders();
    }
    return 'accepted';
  });
  await push.processPushQueue();
  await push.processPushQueue();
  assert.equal(calls.length, 2);
  assert.equal('fid' in calls[1] && calls[1].fid, replacement);
  for (const d of pair) assert.equal(d.row().status, 'sent');
});

test('an earlier send cannot overwrite a later push-disabled suppression reason', async t => {
  const { uid, bind, calls } = scenario(t);
  const pair = [bind(), bind()];
  await push.scanPushReminders();
  push.setPushSender(async message => { calls.push(message); push.setPushEnabled(uid, false); return 'accepted'; });
  await push.processPushQueue();
  assert.equal(calls.length, 1);
  assert.equal(pair.map(d => d.row()).find(row => row.status === 'suppressed')?.error, 'push_disabled');
});

for (const [minutes, delay] of [[0, 300_000], [1, 60_000]]) {
  test(`the waiting device is checked at dispatch, not at batch start (${minutes} min)`, async t => {
    const { bind, calls } = scenario(t, minutes);
    const pair = [bind(), bind()];
    assert.equal((await push.scanPushReminders()).queued, 2);
    push.setPushSender(async message => { calls.push(message); t.mock.timers.tick(delay); return 'accepted'; });
    assert.deepEqual(await push.processPushQueue(), { sent: 1, failed: 0 });
    assert.equal(calls.length, 1);
    assert.equal(pair.map(d => d.row()).find(row => row.status === 'suppressed')?.attempts, 0);
  });

  test(`the scanner skips the exact end of a ${minutes ? 'lead' : 'five-minute'} window`, async t => {
    const { bind } = scenario(t, minutes);
    bind();
    t.mock.timers.tick(delay);
    assert.equal((await push.scanPushReminders()).queued, 0);
  });
}

test('the wire TTL uses the remaining window when earlier requests take time', async t => {
  const { bind, calls } = scenario(t);
  bind(); bind();
  await push.scanPushReminders();
  push.setPushSender(async message => { calls.push(message); t.mock.timers.tick(299_999); return 'accepted'; });
  assert.deepEqual(await push.processPushQueue(), { sent: 2, failed: 0 });
  assert.deepEqual(calls.map(c => c.android?.ttl), [300_000, 1]);
});

test('retry delay starts with the failure and survives a binding change and a content edit', async t => {
  const { uid, event, bind, calls } = scenario(t);
  const { input, row } = bind();
  await push.scanPushReminders();
  push.setPushSender(async message => { calls.push(message); t.mock.timers.tick(20_000); throw failure(); });
  assert.deepEqual(await push.processPushQueue(), { sent: 0, failed: 1 });
  const first = row();
  assert.equal(first.next_retry_at, at(35_000));
  push.registerDevice(uid, { ...input, fid: fid() });
  await push.scanPushReminders();
  schedules.updateSchedule(event, { title: '事项更名' });
  await push.scanPushReminders();
  assert.equal(row().id, first.id);
  assert.equal(row().attempts, 1);
  assert.equal(row().next_retry_at, at(35_000));
  t.mock.timers.tick(14_999);
  await push.processPushQueue();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  push.setPushSender(async message => { calls.push(message); return 'accepted'; });
  await push.processPushQueue();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].data?.title, '事项更名');
  assert.equal(row().attempts, 2);
});

test('a refreshed binding cannot revive an exhausted occurrence', async t => {
  const { uid, bind, calls } = scenario(t);
  const { input, row } = bind();
  push.setPushSender(async message => { calls.push(message); throw failure(); });
  for (const delay of [0, 15_000, 30_000, 60_000]) {
    t.mock.timers.tick(delay);
    await push.scanPushReminders();
    await push.processPushQueue();
  }
  assert.equal(calls.length, 4);
  assert.equal(row().attempts, 4);
  push.registerDevice(uid, { ...input, fid: fid() });
  assert.equal((await push.scanPushReminders()).queued, 0);
  await push.processPushQueue();
  assert.equal(calls.length, 4);
  assert.equal(row().attempts, 4);
});

test('a disabled and re-enabled reminder is not revived by an unrelated registration refresh', async t => {
  const { uid, bind, calls } = scenario(t);
  const { input, row } = bind();
  await push.scanPushReminders();
  push.setPushEnabled(uid, false);
  push.registerDevice(uid, { ...input, fid: fid() });
  push.setPushEnabled(uid, true);
  assert.equal((await push.scanPushReminders()).queued, 0);
  await push.processPushQueue();
  assert.equal(row().error, 'push_disabled');
  assert.equal(calls.length, 0);
});

test('an early reminder and its data message end exactly at the start, while retention still works', async t => {
  const access = await import('./android-reminders.js');
  const { uid, bind, calls } = scenario(t, 1);
  bind();
  const item = access.androidReminderSnapshot(uid).reminders[0];
  assert.equal(item.expiresAt, at(60_000));
  await push.scanPushReminders();
  t.mock.timers.tick(59_999);
  assert.equal(access.checkAndroidReminder(uid, item.occurrenceKey, item.revision), true);
  await push.processPushQueue();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].android?.ttl, 1);
  assert.equal(calls[0].data?.expiresAt, at(60_000));
  t.mock.timers.tick(1);
  assert.equal(access.checkAndroidReminder(uid, item.occurrenceKey, item.revision), false);
  const snapshot = access.androidReminderSnapshot(uid, Date.now(), [item.occurrenceKey]);
  assert.equal(snapshot.recent.length, 0);
  assert.deepEqual(snapshot.retained, [{ occurrenceKey: item.occurrenceKey, revision: item.revision }]);
});

test('zero-offset local reminders retain their own grace independently of wire expiration', async t => {
  const access = await import('./android-reminders.js');
  const { uid, bind, calls } = scenario(t);
  bind();
  const item = access.androidReminderSnapshot(uid).reminders[0];
  assert.equal(item.expiresAt, at(1_800_000));
  await push.scanPushReminders();
  await push.processPushQueue();
  assert.equal(calls[0].data?.expiresAt, at(300_000));
  t.mock.timers.tick(1_799_999);
  assert.equal(access.checkAndroidReminder(uid, item.occurrenceKey, item.revision), true);
  t.mock.timers.tick(1);
  assert.equal(access.checkAndroidReminder(uid, item.occurrenceKey, item.revision), false);
  assert.equal(access.androidReminderSnapshot(uid).recent.length, 0);
});

test('turning push off also cancels a registration refresh waiting for a rescan', async t => {
  const { uid, bind, calls } = scenario(t);
  const { input, row } = bind();
  await push.scanPushReminders();
  push.registerDevice(uid, { ...input, fid: fid() });
  assert.equal(row().error, 'binding_changed');
  push.setPushEnabled(uid, false);
  push.setPushEnabled(uid, true);
  assert.equal((await push.scanPushReminders()).queued, 0);
  await push.processPushQueue();
  assert.equal(calls.length, 0);
});

test('a renamed reminder keeps the failed attempt and its retry floor without a binding change', async t => {
  const { event, bind, calls } = scenario(t);
  const { row } = bind();
  await push.scanPushReminders();
  push.setPushSender(async message => { calls.push(message); throw failure(); });
  await push.processPushQueue();
  schedules.updateSchedule(event, { title: '新的日程标题' });
  assert.equal((await push.scanPushReminders()).queued, 1);
  await push.processPushQueue();
  assert.equal(calls.length, 1);
  assert.equal(row().next_retry_at, at(15_000));
  assert.equal(row().attempts, 1);
});

test('an accepted in-flight item keeps its original identity after its device rotates', async t => {
  const { uid, bind, calls } = scenario(t);
  const { input, row, device } = bind();
  await push.scanPushReminders();
  const original = row();
  let inflight: PushDelivery | undefined;
  push.setPushSender(async message => {
    calls.push(message);
    push.registerDevice(uid, { ...input, fid: fid() });
    await push.scanPushReminders();
    inflight = row();
    return 'first-receipt';
  });
  assert.deepEqual(await push.processPushQueue(), { sent: 1, failed: 0 });
  assert.equal(inflight?.id, original.id);
  assert.equal(inflight?.generation, device.generation);
  assert.equal((await push.scanPushReminders()).queued, 0);
  assert.deepEqual(await push.processPushQueue(), { sent: 0, failed: 0 });
  assert.equal(row().id, original.id);
  assert.equal(row().generation, device.generation);
  assert.equal(row().receipt, 'first-receipt');
  assert.equal(calls.length, 1);
});

test('overlapping worker ticks and a device test stay independent and refresh due items', async t => {
  const { uid, bind, calls } = scenario(t);
  const { device, row } = bind();
  await push.scanPushReminders();
  const testId = push.queuePushTest(uid, device.id).id;
  let overlap;
  push.setPushSender(async message => {
    calls.push(message);
    overlap = await push.processPushQueue();
    return 'test-only';
  });
  assert.equal((await push.processPushQueue(undefined, testId)).sent, 1);
  assert.deepEqual(overlap, { sent: 0, failed: 0 });
  assert.equal(calls[0].data?.notificationId, testId);
  assert.equal(row().attempts, 0);
  push.setPushSender(async message => { calls.push(message); return 'item'; });
  await push.processPushQueue();
  assert.equal(calls[1].data?.notificationId, row().id);
  assert.equal(row().receipt, 'item');
  assert.equal(delivery(testId).receipt, 'test-only');
});

test('a device opted out by an earlier send is not reached after it becomes due', async t => {
  const { uid, bind, calls } = scenario(t);
  const pair = [bind(), bind()];
  await push.scanPushReminders();
  push.setPushSender(async message => {
    calls.push(message);
    const other = pair.find(item => item.input.fid !== ('fid' in message && message.fid))!;
    push.registerDevice(uid, { ...other.input, permission: false });
    return 'accepted';
  });
  assert.deepEqual(await push.processPushQueue(), { sent: 1, failed: 0 });
  assert.equal(calls.length, 1);
  assert.equal(pair.map(d => d.row()).find(row => row.status === 'suppressed')?.error, 'binding_invalid');
});

test('a same-trigger edit during another send keeps the waiting device eligible with the new title', async t => {
  const { event, bind, calls } = scenario(t);
  const targets = [bind(), bind()];
  await push.scanPushReminders();
  push.setPushSender(async message => {
    calls.push(message);
    if (calls.length === 1) schedules.updateSchedule(event, { title: '新的事项标题' });
    return 'accepted';
  });
  await push.processPushQueue();
  t.mock.timers.tick(15_000);
  await push.scanPushReminders();
  await push.processPushQueue();
  assert.deepEqual(calls.map(item => item.data?.title), ['合成事项', '新的事项标题']);
  assert.deepEqual(targets.map(item => item.row().attempts), [1, 1]);
});

for (const result of ['accepted', 'rejected', 'reenabled-before-rejection'] as const) {
  test('an opt-out while awaiting ' + result + ' prevents further attempts without losing acceptance', async t => {
    const { uid, bind, calls } = scenario(t);
    const { row, input } = bind();
    await push.scanPushReminders();
    push.setPushSender(async message => {
      calls.push(message);
      if (calls.length > 1) return 'unexpected';
      push.setPushEnabled(uid, false);
      if (result === 'reenabled-before-rejection') push.setPushEnabled(uid, true);
      if (result !== 'accepted') throw failure();
      return 'first';
    });
    await push.processPushQueue();
    push.setPushEnabled(uid, true);
    push.registerDevice(uid, { ...input, fid: fid() });
    t.mock.timers.tick(15_000);
    await push.scanPushReminders();
    await push.processPushQueue();
    assert.equal(calls.length, 1);
    assert.equal(row().attempts, 1);
    assert.equal(row().receipt, result === 'accepted' ? 'first' : null);
    assert.equal(row().status, result === 'accepted' ? 'sent' : 'suppressed');
  });
}

test('a legacy notification uses the same rechecked local time as its data payload', async t => {
  const { uid, bind, calls } = scenario(t);
  for (const item of [bind(), bind()]) push.registerDevice(uid, { ...item.input, version: '0.76.0' });
  await push.scanPushReminders();
  push.setPushSender(async message => {
    calls.push(message);
    if (calls.length === 1) conn.run(`INSERT INTO reminders
      (id,user_id,enabled,hour,minute,timezone,created_at,updated_at) VALUES (?,?,0,8,0,'UTC',?,?)`,
      [randomUUID(), uid, at(), at()]);
    return 'accepted';
  });
  assert.deepEqual(await push.processPushQueue(), { sent: 2, failed: 0 });
  assert.notEqual(calls[0].data?.body, calls[1].data?.body);
  for (const message of calls) assert.equal(message.notification?.body, message.data?.body);
});

test('a changed item awaiting its next scan cannot remain eligible past the cutoff', async t => {
  const { event, bind, calls } = scenario(t);
  const { row } = bind();
  await push.scanPushReminders();
  schedules.updateSchedule(event, { title: '等待同步' });
  await push.processPushQueue();
  assert.equal(row().attempts, 0);
  t.mock.timers.tick(300_000);
  await push.processPushQueue();
  assert.equal(row().status, 'suppressed');
  assert.equal(row().error, 'expired');
  assert.equal(calls.length, 0);
});
