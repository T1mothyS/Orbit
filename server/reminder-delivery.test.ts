import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { CreditCardConfig, GenericReminderConfig } from './reminder-store.js';

const dir = createTemporaryFixture('orbit-cycle-delivery-');
process.env.DATA_DIR = dir;
process.env.APP_TIMEZONE = 'America/Los_Angeles';
const db = await import('./db.js');
const activity = await import('./activity-store.js');
const store = await import('./reminder-store.js');
const { processCycleReminders } = await import('./reminder-service.js');
await db.initDb();
await activity.initActivityDb();
await store.initReminderDb();

const userId = 'cycle-owner';
const instant = '2031-12-31T16:00:01.000Z';
db.createUser({ id: userId, email: 'cycle@example.invalid', password_hash: 'fake', role: 'user', disabled: 0,
  created_at: instant, updated_at: instant });

function fixture(t: TestContext, date = '2032-01-01') {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(instant) });
  const config = (anchorDate: string): GenericReminderConfig => ({
    templateKey: 'custom', rule: { frequency: 'interval', anchorDate, interval: 7, unit: 'day', advancePolicy: 'completion' },
    priority: 'medium', reminderOffsets: [0], reminderTime: '00:00', actionGuide: '',
  });
  const { id } = store.createReminderTask({ userId, type: 'generic', name: 'Test', config: config(date) });
  t.after(() => { store.updateReminderTask(id, userId, { enabled: false }); });
  return {
    id,
    move: (day: string) => store.updateReminderTask(id, userId, { config: config(day) })!,
    read: () => store.readReminderDeliveries(userId, id),
    due: () => store.getDueReminders().filter(d => d.task.id === id),
    queue: () => activity.listNotifications(userId, { sourceId: id }),
  };
}

test('editing and restoring a date retains the original attempts, retry deadline and limit', async t => {
  const task = fixture(t);
  const [{ id }] = task.due();
  assert.equal(store.claimDelivery(id, 0), true);
  assert.equal(store.markDeliveryFailed(id, 'synthetic', 1), true);
  const first = task.read();
  assert.equal(first[0].next_retry_at, '2031-12-31T16:10:01.000Z');
  assert.equal(task.move('2032-01-02').nextReminderDate, '2032-01-02');
  assert.equal(store.inspectCycleDeliveryRollback().changed, 1);
  assert.equal(store.claimDelivery(id), false);
  await store.initReminderDb();
  assert.equal(task.move('2032-01-01').nextReminderDate, '2032-01-01');
  assert.deepEqual(task.read(), first);
  assert.deepEqual(task.due(), []);
  assert.equal(store.inspectCycleDeliveryRollback().compatible, true);
  for (let attempt = 2; attempt <= 3; attempt++) {
    t.mock.timers.tick(600_000);
    assert.deepEqual(task.due().map(d => d.id), [id]);
    assert.equal(store.claimDelivery(id, attempt - 2), false);
    assert.equal(store.claimDelivery(id, attempt - 1), true);
    assert.equal(store.markDeliverySent(id, attempt - 1), false);
    assert.equal(store.markDeliveryFailed(id, 'synthetic', attempt), true);
  }
  t.mock.timers.tick(600_000);
  assert.equal(task.move('2032-01-01').nextReminderDate, null);
  assert.deepEqual(task.due(), []);
  assert.equal(task.read()[0].attempts, 3);
  assert.equal(store.claimDelivery(id), false);
});

test('credit card rule edits preserve both same-day receipts and never expose them to another account', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(instant) });
  const rules: CreditCardConfig = { statementDay: 1, paymentDay: 2, paymentMonthOffset: 0, reminderOffsets: [0],
    reminderTime: '00:00', priority: 'medium' };
  const { id } = store.createReminderTask({ userId, type: 'credit_card', name: 'Card', config: rules });
  t.after(() => { store.updateReminderTask(id, userId, { enabled: false }); });
  const read = () => store.readReminderDeliveries(userId, id);
  for (const row of read()) {
    assert.equal(store.claimDelivery(row.id), true);
    assert.equal(store.markDeliverySent(row.id), true);
  }
  const receipts = read();
  assert.equal(receipts.length, 2);
  const edit = (delta: Partial<CreditCardConfig> = {}) => store.updateReminderTask(id, userId, { config: { ...rules, ...delta } })!;
  assert.equal(edit({ reminderTime: '12:00' }).sentReminderTypes.length, 2);
  assert.equal(edit({ statementDay: 4, paymentDay: 6 }).sentReminderTypes.length, 0);
  assert.equal(edit().sentReminderTypes.length, 2);
  assert.deepEqual(read(), receipts);
  assert.deepEqual(store.readReminderDeliveries('other', id), []);
});

test('diagnostic failures cannot turn an accepted handoff into a retry or leak a partial scan', async t => {
  const task = fixture(t);
  const events: unknown[] = [];
  const warnings = t.mock.method(console, 'warn', () => {});
  await processCycleReminders((_message, _error, data) => {
    events.push(data?.event);
    if (data?.event === 'notification_created') throw Error('synthetic');
    return Promise.reject(Error('synthetic async'));
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.filter(event => event === 'notification_created').length, 3);
  assert.equal(events.at(-1), 'cycle_reminder_enqueue');
  assert.equal(warnings.mock.callCount(), 4);
  const [sent] = task.read();
  assert.equal(sent.status, 'sent');
  assert.equal(store.markDeliveryFailed(sent.id, 'late error'), false);
  assert.equal(task.move('2032-01-03').sentReminderTypes.length, 0);
  assert.equal(task.move('2032-01-01').sentReminderTypes.length, 1);
  await processCycleReminders();
  assert.deepEqual(task.read(), [sent]);
  assert.equal(task.queue().length, 3);
});

for (const target of ['activity', 'reminder']) {
  test(`failure publishing ${target} rolls back every channel and retries exactly once after reopen`, async t => {
    const task = fixture(t);
    const rename = fs.renameSync;
    const events: unknown[] = [];
    let writes = 0;
    const probe = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      // reminder.db persists the claim before committing the handoff.
      if (String(to) === path.join(dir, target + '.db') && ++writes === (target === 'activity' ? 1 : 2)) {
        throw Error('synthetic publish failure');
      }
      return rename(from, to);
    });
    try { await processCycleReminders((_message, _error, data) => { events.push(data?.event); }); }
    finally { probe.mock.restore(); }
    assert.deepEqual(events, ['cycle_reminder_enqueue_failed']);
    assert.deepEqual(task.queue(), []);
    await store.initReminderDb();
    await activity.initActivityDb();
    assert.deepEqual(task.queue(), []);
    assert.equal(task.read()[0].status, 'failed');
    assert.deepEqual(task.due(), []);
    t.mock.timers.tick(600_000);
    await processCycleReminders();
    await processCycleReminders();
    assert.equal(task.queue().length, 3);
    const [sent] = task.read();
    assert.deepEqual([sent.status, sent.attempts], ['sent', 2]);
  });
}

test('reopening an edited one-off cycle restores only the current offsets in the same transaction', async t => {
  const calendar = await import('./schedule-store.js');
  const { registerReminderCompletion, reopenReminderCompletion } = await import('./reminder-completion-service.js');
  await calendar.initScheduleDb();
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(instant) });
  const config: GenericReminderConfig = {
    templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2032-01-02', advancePolicy: 'calendar' },
    priority: 'medium', reminderOffsets: [0], reminderTime: '00:00', actionGuide: '',
  };
  const task = store.createReminderTask({ userId, type: 'generic', name: 'Once', config });
  const cycleId = task.currentCycle!.id;
  t.after(() => { store.updateReminderTask(task.id, userId, { enabled: false }); });
  const finish = () => {
    const saved = registerReminderCompletion(userId, task.id, cycleId, 'day', { completedDate: '2032-01-01' });
    assert.equal(saved.status, 200);
    return saved.completion;
  };
  const read = () => store.readReminderDeliveries(userId, task.id);
  const projection = () => calendar.getSchedule('reminder-cycle:' + cycleId);
  const receipt = finish();
  store.updateReminderTask(task.id, userId, { config: { ...config, reminderOffsets: [1] } });
  assert.deepEqual(store.getDueReminders().filter(d => d.task.id === task.id), []);
  assert.equal(projection()!.is_completed, true);
  const rename = fs.renameSync;
  let failed = false;
  const probe = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (!failed && String(to) === path.join(dir, 'schedule.db')) {
      failed = true;
      throw Error('synthetic reopen failure');
    }
    return rename(from, to);
  });
  try { assert.throws(() => reopenReminderCompletion(receipt)); }
  finally { probe.mock.restore(); }
  assert.equal(failed, true);
  await store.initReminderDb();
  await calendar.initScheduleDb();
  await activity.initActivityDb();
  assert.equal(activity.getCompletion(receipt.id, userId)!.reopenedAt, null);
  assert.equal(projection()!.is_completed, true);
  assert.equal(store.readCurrentReminderSource(userId, task.id)!.cycle.status, 'completed');
  assert.deepEqual(read().map(d => d.scheduled_date), ['2032-01-02']);
  assert.equal(reopenReminderCompletion(receipt).status, 200);
  assert.equal(projection()!.is_completed, false);
  assert.deepEqual(read().map(d => d.scheduled_date), ['2032-01-01']);
  await processCycleReminders();
  const [handoff] = read();
  assert.equal(handoff.status, 'sent');
  const second = finish();
  store.updateReminderTask(task.id, userId, { config: { ...config, reminderOffsets: [1], reminderTime: '02:00' } });
  assert.equal(reopenReminderCompletion(second).status, 200);
  await processCycleReminders();
  assert.deepEqual(read(), [handoff]);
  const pending = activity.listNotifications(userId, { sourceId: task.id });
  assert.deepEqual(pending.map(n => n.scheduledAt), Array(3).fill('2031-12-31T18:00:00.000Z'));
});

test('only interrupted claims can retry without a deadline after reopening the store', async t => {
  const task = fixture(t);
  const [{ id }] = task.due();
  assert.equal(store.claimDelivery(id), true);
  await store.initReminderDb();
  assert.equal(task.read()[0].last_error, 'process_interrupted');
  assert.equal(task.due()[0]?.id, id);
  assert.equal(store.claimDelivery(id, 1), true);
  assert.equal(store.markDeliveryFailed(id, 'ordinary failure', 2), true);
  const file = path.join(dir, 'reminder.db');
  const clean = fs.readFileSync(file);
  const ini = (await import('sql.js')).default;
  const sql = await ini();
  // sql.js can write through its input buffer. Keep the recovery image separate.
  const damaged = new sql.Database(Buffer.from(clean));
  try {
    damaged.run('UPDATE reminder_deliveries SET next_retry_at=NULL WHERE id=?', [id]);
    fs.writeFileSync(file, damaged.export());
    assert.equal(clean.equals(fs.readFileSync(file)), false);
    await store.initReminderDb();
    assert.equal(store.inspectCycleDeliveryRollback().compatible, false);
    assert.deepEqual(task.due(), []);
    assert.equal(store.claimDelivery(id), false);
  } finally {
    damaged.close();
    fs.writeFileSync(file, clean);
    await store.initReminderDb();
  }
  assert.equal(store.inspectCycleDeliveryRollback().compatible, true);
  assert.deepEqual(task.due(), []);
  t.mock.timers.tick(600_000);
  assert.equal(task.due()[0]?.id, id);
});

for (const uncertain of [false, true]) {
  test(`reopening the same occurrence preserves a pause and restores only the allowed actions (unknown=${uncertain})`, async t => {
    const calendar = await import('./schedule-store.js');
    const { registerReminderCompletion, reopenReminderCompletion } = await import('./reminder-completion-service.js');
    await calendar.initScheduleDb();
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(instant) });
    const config: GenericReminderConfig = {
      templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2032-01-02', advancePolicy: 'calendar' },
      priority: 'medium', reminderOffsets: [1], reminderTime: '00:00', actionGuide: '',
    };
    const task = store.createReminderTask({ userId, type: 'generic', name: 'Held', config });
    t.after(() => { store.updateReminderTask(task.id, userId, { enabled: false }); });
    await processCycleReminders();
    const { id } = activity.listNotifications(userId, { sourceId: task.id }).find(row => row.channel === 'email')!;
    const receipt = () => activity.notificationReceipt(id, userId)!;
    const control = (action: string, revision = receipt().revision, acceptDuplicate = false) =>
      activity.controlNotification(id, userId, { action, revision, confirm: true, acceptDuplicate });
    if (uncertain) {
      const lease = activity.leaseNotification(id, userId)!;
      assert.ok(activity.startNotificationSubmission(lease, 'synthetic'));
      assert.equal(activity.finishNotification(lease, 'unknown'), true);
    }
    assert.equal(control('pause')?.state, 'paused');
    store.updateReminderTask(task.id, userId, { config: { ...config, reminderOffsets: [0] } });
    const removed = receipt();
    assert.equal(removed.missingOccurrence, true);
    assert.equal(removed.actions.includes('resume'), false);
    const saved = registerReminderCompletion(userId, task.id, task.currentCycle!.id, 'day', { completedDate: '2032-01-01' });
    assert.equal(saved.status, 200);
    store.updateReminderTask(task.id, userId, { config });
    assert.equal(reopenReminderCompletion(saved.completion).status, 200);
    await activity.initActivityDb();
    const restored = receipt();
    assert.equal(restored.state, 'paused');
    assert.equal(restored.missingOccurrence, false);
    assert.equal(restored.actions.includes('resume'), true);
    assert.equal(restored.requiresDuplicateConsent, uncertain);
    assert.equal(control('resume', removed.revision, true), null);
    if (uncertain) assert.equal(control('resume'), null);
    assert.equal(control('resume', restored.revision, uncertain)?.state, uncertain ? 'uncertain' : 'pending');
    assert.equal(activity.getNotification(id, userId)!.attempts, Number(uncertain));
  });
}
