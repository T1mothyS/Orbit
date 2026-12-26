import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { NotificationChannel } from './activity-store.js';

const root = createTemporaryFixture('orbit-notification-delivery-');
Object.assign(process.env, {
  DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false',
  SMTP_HOST: 'smtp.163.com', SMTP_PORT: '465', SMTP_PASS: 'synthetic-only', IMAP_PASS: '',
  BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
delete process.env.SMTP_USER;
const db = await import('./db.js');
const activity = await import('./activity-store.js');
const schedules = await import('./schedule-store.js');
const reminder = await import('./reminder-store.js');
const { queryAll } = await import('./database/connection.js');
const { withPersistenceTransaction } = await import('./persistence.js');
const { setEmailTransportForTests } = await import('./email-service.js');
const { enqueueUserNotification, processNotificationQueue, quietAdjustedDate } = await import('./notification-service.js');
const { availableBrowserPopups } = await import('./notification-policy.js');
const { processCycleReminders } = await import('./reminder-service.js');
const reports = await import('./activity-reports.js');
const { processInAppNotifications } = await import('./notification-chat.js');
await db.initDb();
await activity.initActivityDb();
await schedules.initScheduleDb();
await reminder.initReminderDb();

const start = Date.parse('2035-01-02T12:00:00.000Z');
const at = (delay = 0) => new Date(Date.now() + delay).toISOString();
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected HTTP'); });
  const userId = randomUUID(), other = randomUUID();
  for (const id of [userId, other]) {
    db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user',
      disabled: 0, created_at: at(), updated_at: at() });
  }
  const pref = db.upsertReminder({ id: randomUUID(), user_id: userId, enabled: 1, hour: 12, minute: 0,
    email_enabled: 1, in_app_enabled: 1, browser_enabled: 1, timezone: 'UTC', quiet_hours_enabled: 0,
    quiet_start: '22:00', quiet_end: '08:00', created_at: at(), updated_at: at() });
  const input = (channel: NotificationChannel = 'email', delay = 0) => ({
    userId, channel, scheduledAt: at(delay), sourceId: randomUUID(), dedupeKey: randomUUID(),
    sourceType: 'reminder', kind: 'regular', title: '合成通知', body: '待处理',
  });
  const queue = (channel?: NotificationChannel, delay?: number) => activity.enqueueNotification(input(channel, delay));
  const smtp: unknown[] = [];
  setEmailTransportForTests({ async sendMail(options) {
    smtp.push(options.to);
    return { accepted: [options.to] };
  } });
  t.after(() => { for (const id of [userId, other]) activity.deleteUserActivity(id); });
  return { userId, other, pref, input, queue, smtp };
}

test('a deduplication key can reuse only its own account, channel and business occurrence', t => {
  const { input, other, userId } = setup(t);
  const draft = { ...input(), instanceId: randomUUID() };
  const first = activity.enqueueNotification(draft);
  assert.equal(activity.enqueueNotification({ ...draft, title: 'later', scheduledAt: at(1) }).id, first.id);
  for (const conflict of [{ userId: other }, { channel: 'browser' as const }, { kind: 'other' },
    { sourceType: 'schedule' }, { sourceId: randomUUID() }, { instanceId: null }, { instanceId: randomUUID() }]) {
    assert.throws(() => activity.enqueueNotification({ ...draft, ...conflict }), /通知.*冲突/);
  }
  assert.equal(activity.getNotification(first.id, other), null);
  assert.equal(activity.getNotification(first.id, ''), null);
  assert.deepEqual(activity.listNotifications(userId), [first]);
  assert.deepEqual(activity.listNotifications(other), []);
});

test('a claim must respect the actual schedule and backoff even outside a scan', t => {
  const { queue } = setup(t);
  const item = queue('email', 60_000);
  assert.equal(activity.claimNotification(item.id), false);
  t.mock.timers.tick(60_000);
  assert.equal(activity.claimNotification(item.id), true);
  assert.equal(activity.claimNotification(item.id), false);
  activity.markNotificationFailed(item.id, 'temporary');
  const failed = activity.getNotification(item.id)!;
  assert.ok(failed.nextRetryAt);
  assert.equal(activity.claimNotification(item.id), false);
  assert.deepEqual(activity.getNotification(item.id), failed);
  t.mock.timers.tick(Date.parse(failed.nextRetryAt) - Date.now());
  assert.equal(activity.claimNotification(item.id), true);
  assert.equal(activity.getNotification(item.id)?.attempts, 2);
});

test('an earlier scan cannot overwrite another consumer’s committed browser result', async t => {
  const { queue, pref } = setup(t);
  queue('email', -1);
  const popup = queue('browser');
  const entered = gate(), resume = gate();
  setEmailTransportForTests({ async sendMail(options) {
    entered.resolve(); await resume.promise;
    return { accepted: [options.to] };
  } });
  const work = processNotificationQueue();
  await Promise.race([entered.promise, work.then(() => assert.fail('expected the stubbed transport'))]);
  processInAppNotifications();
  const first = activity.getNotification(popup.id)!;
  db.upsertReminder({ ...pref, browser_enabled: 0 });
  resume.resolve();
  const totals = await work;
  assert.equal(first.status, 'sent');
  assert.ok(first.sentAt);
  assert.deepEqual(activity.getNotification(popup.id), first);
  assert.equal(totals.claimSkipped, 1);
});

test('a second scan can fail while the first one waits, and its new backoff still applies', async t => {
  const { queue } = setup(t);
  queue('email', -1);
  const second = queue();
  let calls = 0;
  const entered = gate(), resume = gate();
  setEmailTransportForTests({ async sendMail(options) {
    if (++calls === 1) { entered.resolve(); await resume.promise; return { accepted: [options.to] }; }
    return { rejected: [options.to], accepted: [] };
  } });
  const work = processNotificationQueue();
  await Promise.race([entered.promise, work.then(() => assert.fail('expected the stubbed transport'))]);
  const totals = await processNotificationQueue();
  const failed = activity.getNotification(second.id)!;
  resume.resolve();
  const first = await work;
  assert.equal(totals.failed, 1);
  assert.ok(failed.nextRetryAt && failed.nextRetryAt > at());
  assert.equal(calls, 2);
  assert.deepEqual(activity.getNotification(second.id), failed);
  assert.equal(first.claimSkipped, 1);
});

test('marking a notification read requires a sent row, the owner and a stable first timestamp', t => {
  const { queue, userId, other } = setup(t);
  const item = queue('browser');
  assert.equal(activity.markNotificationRead(item.id, userId), null);
  assert.ok(activity.claimNotification(item.id));
  assert.equal(activity.markNotificationRead(item.id, userId), null);
  activity.markNotificationSent(item.id);
  assert.equal(activity.markNotificationRead(item.id, other), null);
  const once = activity.markNotificationRead(item.id, userId);
  assert.equal(once?.readAt, at());
  t.mock.timers.tick(5000);
  assert.deepEqual(activity.markNotificationRead(item.id, userId), once);
  assert.equal(queryAll('SELECT notification_id FROM orbit_notification_messages WHERE user_id=?', [userId]).length, 0);
});

test('device placeholders cannot consume the first hundred positions of the shared queue', async t => {
  const { queue, smtp } = setup(t);
  withPersistenceTransaction(() => { for (let i = 0; i < 100; i++) queue('push', -1); });
  const mail = queue();
  const totals = await processNotificationQueue();
  assert.equal(totals.sent, 1);
  assert.equal(activity.getNotification(mail.id)?.status, 'sent');
  assert.equal(smtp.length, 1);
  assert.equal(activity.listDueNotifications(at(), 'push').length, 100);
});

function highPriority(userId: string, delay = 600_000) {
  const id = randomUUID();
  return schedules.createSchedule({
    id, user_id: userId, calendar_id: 'personal', title: 'Upcoming', type: 'event',
    start_time: at(delay), end_time: at(delay + 60_000), priority: 'high', category: 'work',
    all_day: false, is_unscheduled: false, is_completed: false, is_repeated: false,
    reminders: ['0'], is_high_risk: false,
  });
}

test('only the same active, timed high-priority occurrence can bypass preferences and quiet hours', async t => {
  const { pref, input, userId, other, smtp } = setup(t);
  db.upsertReminder({ ...pref, enabled: 0, email_enabled: 0, quiet_hours_enabled: 1, quiet_start: '10:00', quiet_end: '18:00' });
  function queue(schedule: ReturnType<typeof highPriority>, key?: string) {
    return activity.enqueueNotification({ ...input(), sourceType: 'schedule', sourceId: schedule.id,
      kind: 'high_priority_schedule', dedupeKey: key ?? 'high-priority:' + schedule.id + ':' + schedule.start_time });
  }
  const eligible = queue(highPriority(userId, 900_000));
  const suppressed = [queue(highPriority(other)), queue(highPriority(userId, 0)),
    queue(highPriority(userId, 900_001)), queue(highPriority(userId), 'unrelated')];
  for (const patch of [{ is_completed: true }, { priority: 'low' as const }, { all_day: true, start_time: '2035-01-02', end_time: '2035-01-03' },
    { start_time: at(30_000), end_time: at(60_000) }]) {
    const event = highPriority(userId);
    suppressed.push(queue(event));
    assert.ok(schedules.updateSchedule(event.id, patch));
  }
  const removed = highPriority(userId);
  suppressed.push(queue(removed));
  assert.ok(schedules.deleteSchedule(removed.id));
  const totals = await processNotificationQueue();
  assert.equal(totals.sent, 1);
  assert.deepEqual(smtp, [userId + '@example.invalid']);
  assert.equal(activity.getNotification(eligible.id)?.status, 'sent');
  for (const entry of suppressed) {
    const item = activity.getNotification(entry.id)!;
    assert.equal(item.status, 'suppressed');
    assert.equal(item.attempts, 0);
    assert.equal(item.sentAt, null);
  }
});

test('a real high-priority retry expires instead of bypassing quiet hours after its start', async t => {
  const { input, userId, pref } = setup(t);
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: '10:00', quiet_end: '18:00' });
  const event = highPriority(userId, 120_000);
  const row = activity.enqueueNotification({ ...input(), sourceType: 'schedule', sourceId: event.id,
    kind: 'high_priority_schedule', dedupeKey: 'high-priority:' + event.id + ':' + event.start_time });
  let attempts = 0;
  setEmailTransportForTests({ async sendMail(options) {
    attempts++;
    return attempts === 1 ? { rejected: [options.to], accepted: [] } : { accepted: [options.to] };
  } });
  assert.equal((await processNotificationQueue()).failed, 1);
  const failed = activity.getNotification(row.id)!;
  assert.ok(failed.nextRetryAt && failed.nextRetryAt > event.start_time);
  t.mock.timers.tick(Date.parse(failed.nextRetryAt) - Date.now());
  assert.equal((await processNotificationQueue()).sent, 0);
  assert.equal(attempts, 1);
  assert.equal(activity.getNotification(row.id)?.attempts, 1);
  assert.equal(activity.getNotification(row.id)?.status, 'suppressed');
});

test('a disabled owner cannot consume a queued email, even if the mailbox remains set', async t => {
  const { userId, queue, smtp } = setup(t);
  const mail = queue();
  assert.ok(db.updateUserDisabled(userId, 1));
  await processNotificationQueue();
  assert.deepEqual(smtp, []);
  assert.equal(activity.getNotification(mail.id)?.status, 'suppressed');
});

test('the queue and the foreground scanner both check the latest daily browser preference', async t => {
  const { input, pref } = setup(t);
  db.upsertReminder({ ...pref, enabled: 0 });
  for (const run of [processInAppNotifications, processNotificationQueue]) {
    const row = activity.enqueueNotification({ ...input('browser'), sourceType: 'digest', kind: 'daily_digest', sourceId: '2035-01-02' });
    await run();
    assert.equal(activity.getNotification(row.id)?.status, 'suppressed');
    assert.equal(activity.getNotification(row.id)?.attempts, 0);
  }
});

test('a reminder cannot deliver a different account’s cycle to mail or browser', async t => {
  const { input, smtp, other } = setup(t);
  const task = cycleTask(other);
  t.after(() => { reminder.deleteReminderTask(task.id, other); });
  const entries = (['email', 'browser'] as const).map(channel =>
    activity.enqueueNotification({ ...input(channel), sourceId: task.id, instanceId: task.currentCycle!.id }));
  await processNotificationQueue();
  assert.deepEqual(smtp, []);
  for (const row of entries) assert.equal(activity.getNotification(row.id)?.status, 'suppressed');
});

function cycleTask(userId: string) {
  const task = reminder.createReminderTask({ userId, type: 'generic', name: 'membership', timezone: 'UTC',
    config: { templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2035-01-02', advancePolicy: 'calendar' },
      reminderOffsets: [0], reminderTime: '12:00', actionGuide: '', priority: 'high' } });
  assert.ok(task.currentCycle);
  return task;
}

test('ordinary reminders still send for a pending cycle, but a removed cycle cannot be replayed', async t => {
  const { userId, input, smtp } = setup(t);
  const task = cycleTask(userId);
  const enqueue = () => activity.enqueueNotification({ ...input(), sourceId: task.id, instanceId: task.currentCycle!.id });
  const first = enqueue();
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.equal(activity.getNotification(first.id)?.status, 'sent');
  const second = enqueue();
  assert.ok(reminder.deleteReminderTask(task.id, userId));
  assert.equal((await processNotificationQueue()).sent, 0);
  assert.equal(activity.getNotification(second.id)?.status, 'suppressed');
  assert.equal(smtp.length, 1);
});

for (const change of ['email', 'daily', 'disabled', 'address', 'quiet', 'in_app'] as const) {
  test('daily preparation rechecks ' + change + ' after the weather request', async t => {
    const { userId, input, smtp, pref } = setup(t);
    const location = { home_latitude: 34 + ['email', 'daily', 'disabled', 'address', 'quiet', 'in_app'].indexOf(change),
      home_longitude: -118, home_timezone: 'America/Los_Angeles', home_location_name: 'fixture' };
    db.upsertReminder({ ...pref, ...location });
    const item = activity.enqueueNotification({ ...input(change === 'in_app' ? 'in_app' : 'email'),
      sourceType: 'digest', kind: 'daily_digest', sourceId: '2035-01-02' });
    let requests = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      requests++;
      if (change === 'disabled') db.updateUserDisabled(userId, 1);
      else db.upsertReminder({ ...pref, ...location, ...(change === 'email' ? { email_enabled: 0 }
        : change === 'daily' ? { enabled: 0 } : change === 'address' ? { reminder_email: 'changed@example.invalid' }
        : { quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '17:00' }) });
      return new Response('unavailable', { status: 503 });
    });
    const result = await processNotificationQueue();
    assert.ok(requests > 0);
    assert.deepEqual(smtp, []);
    assert.equal(result.sent, 0);
    assert.equal(result.failed, 0);
    const row = activity.getNotification(item.id)!;
    assert.equal(row.sentAt, null);
    assert.equal(queryAll('SELECT notification_id FROM orbit_notification_messages WHERE user_id=?', [userId]).length, 0);
    if (change === 'quiet' || change === 'in_app') {
      assert.equal(row.status, 'pending');
      assert.equal(row.nextRetryAt, '2035-01-02T17:00:00.000Z');
      assert.deepEqual(activity.listDueNotifications(at()).filter(entry => entry.id === row.id), []);
    } else {
      assert.equal(row.status, 'suppressed');
    }
  });
}

test('a stale weather read cannot send after a competing worker has claimed the same digest', async t => {
  const { input, pref, smtp } = setup(t);
  db.upsertReminder({ ...pref, home_latitude: 41, home_longitude: 111, home_timezone: 'UTC', home_location_name: 'fixture' });
  const item = activity.enqueueNotification({ ...input(), sourceType: 'digest', kind: 'daily_digest', sourceId: '2035-01-02' });
  const started = gate(), resume = gate();
  t.mock.method(globalThis, 'fetch', async () => {
    started.resolve();
    await resume.promise;
    return new Response('unavailable', { status: 503 });
  });
  const work = processNotificationQueue();
  await Promise.race([started.promise, work.then(() => assert.fail('expected a weather lookup'))]);
  const claimed = activity.claimNotification(item.id);
  if (claimed) activity.markNotificationFailed(item.id, 'temporary');
  const otherResult = activity.getNotification(item.id);
  resume.resolve();
  const result = await work;
  assert.equal(claimed, true);
  assert.equal(result.claimSkipped, 1);
  assert.equal(result.sent, 0);
  assert.deepEqual(smtp, []);
  assert.deepEqual(activity.getNotification(item.id), otherResult);
});

test('a timely digest still reaches the mail transport even when weather is unavailable', async t => {
  const { input, pref, smtp } = setup(t);
  db.upsertReminder({ ...pref, home_latitude: 42, home_longitude: 112, home_timezone: 'UTC', home_location_name: 'fixture' });
  const item = activity.enqueueNotification({ ...input(), sourceType: 'digest', kind: 'daily_digest', sourceId: '2035-01-02' });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('unavailable', { status: 503 }); });
  const result = await processNotificationQueue();
  assert.ok(calls > 0);
  assert.equal(result.sent, 1);
  assert.equal(smtp.length, 1);
  assert.equal(activity.getNotification(item.id)?.status, 'sent');
});

test('ordinary schedule email still observes an opt-out while a notification is queued', async t => {
  const { userId, pref, smtp } = setup(t);
  db.upsertReminder({ ...pref, browser_enabled: 0, in_app_enabled: 0 });
  const event = highPriority(userId);
  const [notice] = enqueueUserNotification({ userId, sourceType: 'schedule', sourceId: event.id,
    kind: 'regular', title: 'schedule', body: 'unchanged', dedupePrefix: 'ordinary:' + event.id });
  assert.equal(notice.channel, 'email');
  db.upsertReminder({ ...pref, email_enabled: 0 });
  await processNotificationQueue();
  assert.deepEqual(smtp, []);
  assert.equal(activity.getNotification(notice.id)?.status, 'suppressed');
});

for (const change of ['date', 'offset', 'time'] as const) {
  test('queued cycle occurrence follows a change to its ' + change + ' even if the cycle id is reused', async t => {
    const { userId, smtp } = setup(t);
    const task = cycleTask(userId);
    t.after(() => { reminder.deleteReminderTask(task.id, userId); });
    await processCycleReminders();
    const before = activity.listNotifications(userId);
    assert.deepEqual(before.map(x => x.channel).sort(), ['browser', 'email', 'in_app']);
    assert.ok('rule' in task.config);
    const config = task.config;
    const updated = reminder.updateReminderTask(task.id, userId, { config: { ...config, ...(change === 'date'
      ? { rule: { ...config.rule, anchorDate: '2035-01-03' } }
      : change === 'time' ? { reminderTime: '13:00' } : { reminderOffsets: [1] }) } });
    assert.equal(updated?.currentCycle?.id, task.currentCycle!.id);
    await processNotificationQueue();
    assert.deepEqual(smtp, []);
    assert.deepEqual(availableBrowserPopups(userId), []);
    for (const { id } of before) {
      const item = activity.getNotification(id)!;
      assert.equal(item.status, change === 'time' ? 'pending' : 'suppressed');
      assert.equal(item.attempts, 0);
      if (change === 'time') {
        assert.equal(item.scheduledAt, '2035-01-02T13:00:00.000Z');
        assert.equal(item.nextRetryAt, null);
        assert.equal(activity.claimNotification(item.id), false);
      }
    }

    // The new date (or an already overdue offset) can still send. A changed hour reuses its original key.
    t.mock.timers.tick(change === 'date' ? 86_400_000 : change === 'time' ? 3_600_000 : 0);
    await processCycleReminders();
    await processNotificationQueue();
    const sent = activity.listNotifications(userId).filter(row => row.status === 'sent');
    assert.deepEqual(sent.map(x => x.channel).sort(), ['browser', 'email', 'in_app']);
    assert.deepEqual(smtp, [userId + '@example.invalid']);
    const browser = sent.find(row => row.channel === 'browser')!;
    if (change === 'offset') {
      // A one-day-late occurrence belongs in the inbox, outside the 15-minute popup window.
      assert.equal(browser.scheduledAt, '2035-01-01T12:00:00.000Z');
      assert.deepEqual(availableBrowserPopups(userId), []);
      assert.ok(activity.listNotifications(userId, { unreadOnly: true }).some(row => row.id === browser.id));
    } else {
      assert.equal(browser.scheduledAt, at());
      assert.deepEqual(availableBrowserPopups(userId), [browser]);
    }
    if (change === 'date') assert.ok(sent.every(row => row.body.includes('2035-01-03')));
    if (change === 'offset') assert.ok(sent.every(row => row.kind === 'due_minus_1'));
    await processCycleReminders();
    await processNotificationQueue();
    assert.equal(smtp.length, 1);
  });
}

test('weekly report work crossing into quiet hours cannot release the foreground queue at its old time', async t => {
  const { userId, other, pref } = setup(t);
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: '12:01', quiet_end: '15:00', email_enabled: 0 });
  const task = cycleTask(userId);
  t.after(() => { reminder.deleteReminderTask(task.id, userId); });
  await processCycleReminders();
  const rows = activity.listNotifications(userId);
  assert.equal(rows.length, 2);
  db.upsertReminder({ ...pref, id: randomUUID(), user_id: other, email_enabled: 0, browser_enabled: 0 });
  reports.setWeeklyPreferences(other, { enabled: true, weekday: new Date().getUTCDay(), hour: 12, minute: 0 },
    new Date(Date.now() - 8 * 86_400_000));
  const old = reports.setReportInsightGenerator(async () => { throw new Error('offline'); });
  t.after(() => { reports.setReportInsightGenerator(old); });
  const work = reports.runWeeklyReports();
  assert.deepEqual(activity.listNotifications(userId), rows);
  t.mock.timers.tick(61_000);
  await work;
  for (const { id } of rows) {
    const current = activity.getNotification(id)!;
    assert.equal(current.status, 'pending');
    assert.equal(current.nextRetryAt, '2035-01-02T15:00:00.000Z');
    assert.equal(current.attempts, 0);
  }
  t.mock.timers.tick(3 * 3_600_000 - 61_000);
  processInAppNotifications();
  assert.ok(rows.every(({ id }) => activity.getNotification(id)?.status === 'sent'));
});

test('quiet windows end on the local clock, including skipped and repeated minutes', t => {
  const { userId, pref } = setup(t);
  for (const [input, end, expected] of [
    ['2035-03-11T04:00:00Z', '08:00', '2035-03-11T12:00:00Z'],
    ['2035-03-11T06:59:59Z', '02:30', '2035-03-11T07:00:00Z'],
    ['2035-11-04T04:00:45Z', '08:00', '2035-11-04T13:00:00Z'],
    ['2035-11-04T05:02:00Z', '01:30', '2035-11-04T05:30:00Z'],
    ['2035-11-04T06:02:00Z', '01:30', '2035-11-04T06:30:00Z'],
  ]) {
    db.upsertReminder({ ...pref, timezone: 'America/New_York', quiet_hours_enabled: 1, quiet_end: end });
    const until = quietAdjustedDate(userId, input);
    assert.equal(until, new Date(expected).toISOString(), input);
    assert.equal(quietAdjustedDate(userId, until), until);
    assert.equal(quietAdjustedDate(userId, new Date(Date.parse(until) - 1).toISOString()), until);
  }
});

test('ordinary schedule delivery skips deleted, completed or foreign events on every channel', async t => {
  const { userId, other, smtp } = setup(t);
  const removed = highPriority(userId);
  const done = highPriority(userId);
  const items = [removed, done, highPriority(other)].flatMap(event =>
    enqueueUserNotification({ userId, sourceType: 'schedule', sourceId: event.id, kind: 'regular',
      title: 'schedule', body: 'unchanged', dedupePrefix: 'ordinary:' + event.id }));
  assert.equal(items.length, 9);
  assert.ok(schedules.deleteSchedule(removed.id));
  assert.ok(schedules.updateSchedule(done.id, { is_completed: true }));
  await processNotificationQueue();
  assert.deepEqual(smtp, []);
  assert.deepEqual(availableBrowserPopups(userId), []);
  assert.ok(items.every(item => activity.getNotification(item.id)?.status === 'suppressed'));
});

async function editableCycle(t: TestContext) {
  const state = setup(t);
  const task = cycleTask(state.userId);
  t.after(() => { reminder.deleteReminderTask(task.id, state.userId); });
  assert.ok('rule' in task.config);
  const config = task.config;
  await processCycleReminders();
  const rows = () => activity.listNotifications(state.userId).sort((a, b) => a.channel.localeCompare(b.channel));
  const original = rows();
  assert.equal(original.length, 3);
  const edit = (time = '12:00', day = '2035-01-02', name = task.name) => {
    const saved = reminder.updateReminderTask(task.id, state.userId, { name,
      config: { ...config, reminderTime: time, rule: { ...config.rule, anchorDate: day } } });
    assert.equal(saved?.currentCycle?.id, task.currentCycle!.id);
  };
  const scan = async () => {
    await processCycleReminders();
    await processNotificationQueue();
    assert.deepEqual(rows().map(row => row.id), original.map(row => row.id));
  };
  return { ...state, task, rows, original, edit, scan };
}

for (const shift of ['10:00', '13:00', '12:30'] as const) {
  test('cycle edits use the actual due time at the first scan, including consecutive changes to ' + shift, async t => {
    const { rows, edit, scan, smtp, userId } = await editableCycle(t);
    if (shift === '12:30') {
      edit('13:00');
      await scan();
      assert.equal(smtp.length, 0);
    }
    edit(shift, undefined, 'revised');
    const updatedAt = '2035-01-02T' + shift + ':00.000Z';
    t.mock.timers.tick(Math.max(0, Date.parse(updatedAt) - Date.now()));
    await scan();
    assert.equal(smtp.length, 1);
    for (const row of rows()) {
      assert.equal(row.scheduledAt, updatedAt);
      assert.equal(row.status, 'sent');
      assert.equal(row.attempts, 1);
      assert.ok(row.title.includes('revised'));
    }
    assert.equal(availableBrowserPopups(userId).length, shift === '10:00' ? 0 : 1);
    t.mock.timers.tick(3_600_000);
    await scan();
    assert.equal(smtp.length, 1);
    assert.equal(availableBrowserPopups(userId).length, 0);
  });
}

test('cycle edits and the matching pending rows roll back together', async t => {
  const { task, rows, edit, original, userId } = await editableCycle(t);
  assert.throws(() => withPersistenceTransaction(() => {
    edit('14:00');
    assert.ok(rows().every(row => row.scheduledAt === '2035-01-02T14:00:00.000Z'));
    throw new Error('cancel calendar write');
  }), /cancel calendar write/);
  assert.deepEqual(rows(), original);
  assert.equal(reminder.readCurrentReminderSource(userId, task.id)?.task.config.reminderTime, '12:00');
  assert.equal(reminder.readCurrentReminderSource(randomUUID(), task.id), null);
});

for (const state of ['never submitted', 'already sent', 'opted out', 'account restore', 'unknown claim'] as const) {
  test('cycle edits can resume only their own unattempted rows after a date revert, ' + state, async t => {
    const { rows, edit, scan, smtp, userId, pref } = await editableCycle(t);
    if (state === 'already sent') await scan();
    if (state === 'opted out') {
      db.upsertReminder({ ...pref, email_enabled: 0, browser_enabled: 0, in_app_enabled: 0 });
      await scan();
      assert.ok(rows().every(row => row.status === 'suppressed'));
      db.upsertReminder(pref);
    }
    if (state === 'unknown claim') for (const row of rows()) assert.ok(activity.claimNotification(row.id));
    edit('12:00', '2035-01-03');
    await scan();
    const paused = rows();
    if (state === 'account restore') {
      const snapshot = activity.exportUserActivity(userId);
      assert.equal(activity.restoreUserActivity(userId, snapshot, 'replace').notifications, 3);
    }
    edit();
    await scan();
    await scan();
    if (state === 'never submitted') {
      assert.ok(paused.every(row => row.status === 'suppressed' && row.attempts === 0));
      assert.ok(rows().every(row => row.status === 'sent' && row.attempts === 1));
      assert.equal(smtp.length, 1);
    } else {
      assert.deepEqual(rows(), paused);
      assert.equal(smtp.length, state === 'already sent' ? 1 : 0);
    }
  });
}

for (const shift of ['12:03', '12:10'] as const) {
  test('cycle edits preserve real transport backoff and attempts at ' + shift, async t => {
    const { rows, edit, scan, original } = await editableCycle(t);
    const calls: string[] = [];
    setEmailTransportForTests({ async sendMail(options) {
      calls.push(at());
      return calls.length === 1 ? { accepted: [], rejected: [options.to] } : { accepted: [options.to] };
    } });
    const email = () => rows().find(row => row.channel === 'email')!;
    await scan();
    const failure = email();
    assert.equal(failure.status, 'failed');
    assert.equal(failure.nextRetryAt, at(300_000));
    edit(shift);
    const revised = '2035-01-02T' + shift + ':00.000Z';
    assert.equal(email().scheduledAt, revised);
    assert.equal(email().nextRetryAt, failure.nextRetryAt);
    assert.equal(email().attempts, 1);
    assert.equal(email().lastError, failure.lastError);
    assert.equal(activity.isCurrentDueNotification(original.find(row => row.channel === 'email')!), false);
    const due = Math.max(Date.parse(revised), Date.parse(failure.nextRetryAt!));
    t.mock.timers.tick(due - Date.now() - 1);
    await scan();
    assert.equal(calls.length, 1);
    t.mock.timers.tick(1);
    await scan();
    assert.equal(email().attempts, 2);
    assert.equal(email().status, 'sent');
    assert.deepEqual(calls, [new Date(start).toISOString(), new Date(due).toISOString()]);
  });
}

test('a time edit during a rejected send cannot replace the real retry floor with a later business time', async t => {
  const { edit, rows, scan } = await editableCycle(t);
  const entered = gate(), resume = gate();
  const calls: string[] = [];
  setEmailTransportForTests({ async sendMail(options) {
    calls.push(at());
    if (calls.length === 1) {
      entered.resolve();
      await resume.promise;
      return { accepted: [], rejected: [options.to] };
    }
    return { accepted: [options.to] };
  } });
  const email = () => rows().find(row => row.channel === 'email')!;
  const work = processNotificationQueue();
  await Promise.race([entered.promise, work.then(() => assert.fail('missing submission'))]);
  try { edit('13:00'); } finally { resume.resolve(); }
  await work;
  assert.equal(email().status, 'failed');
  assert.equal(email().nextRetryAt, at(300_000));
  t.mock.timers.tick(300_000);
  await scan();
  assert.equal(email().scheduledAt, '2035-01-02T13:00:00.000Z');
  assert.equal(calls.length, 1);
  t.mock.timers.tick(60_000);
  edit('12:06');
  await scan();
  assert.deepEqual(calls, [new Date(start).toISOString(), at()]);
  assert.equal(email().attempts, 2);
});

test('a quiet hold can end early while a real SMTP failure still waits for its own deadline', async t => {
  const { pref, queue, userId, smtp } = setup(t);
  const failed = queue();
  assert.equal(activity.claimNotification(failed.id), true);
  activity.markNotificationFailed(failed.id, 'temporary');
  const app = queue('in_app');
  const popup = queue('browser');
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '18:00' });
  await processNotificationQueue();
  assert.equal(activity.getNotification(app.id)?.nextRetryAt, '2035-01-02T18:00:00.000Z');
  assert.equal(activity.claimNotification(popup.id), false);
  const [early] = enqueueUserNotification({ userId, sourceType: 'reminder', sourceId: 'early',
    title: 'queued', body: 'synthetic', kind: 'ordinary', dedupePrefix: 'during-quiet' });
  assert.equal(early.channel, 'email');
  t.mock.timers.tick(60_000);
  db.upsertReminder(pref);
  processInAppNotifications();
  assert.equal(activity.getNotification(popup.id)?.status, 'sent');
  assert.equal(activity.getNotification(app.id)?.nextRetryAt, null);
  await processNotificationQueue();
  assert.equal(activity.getNotification(early.id)?.status, 'sent');
  assert.equal(activity.getNotification(failed.id)?.status, 'failed');
  assert.equal(smtp.length, 1);
  t.mock.timers.tick(240_000);
  await processNotificationQueue();
  assert.equal(activity.getNotification(failed.id)?.status, 'sent');
  assert.equal(smtp.length, 2);
});

test('quiet settings shortened after a failed transport do not pin the next attempt past the new end', async t => {
  const { pref, queue, smtp } = setup(t);
  const mail = queue();
  assert.ok(activity.claimNotification(mail.id));
  activity.markNotificationFailed(mail.id, 'temporary');
  const quiet = { ...pref, quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '18:00' };
  db.upsertReminder(quiet);
  t.mock.timers.tick(300_000);
  await processNotificationQueue();
  assert.equal(activity.getNotification(mail.id)?.nextRetryAt, '2035-01-02T18:00:00.000Z');
  db.upsertReminder({ ...quiet, quiet_end: '12:08' });
  t.mock.timers.tick(179_999);
  await processNotificationQueue();
  assert.equal(smtp.length, 0);
  t.mock.timers.tick(1);
  await processNotificationQueue();
  assert.equal(smtp.length, 1);
  assert.equal(activity.getNotification(mail.id)?.attempts, 2);
});

test('transport eligibility uses real instants for offsets and refuses malformed times', t => {
  const { input } = setup(t);
  const future = activity.enqueueNotification({ ...input(), scheduledAt: '2035-01-02T09:00:00-05:00' });
  assert.equal(activity.claimNotification(future.id), false);
  assert.equal(future.scheduledAt, '2035-01-02T14:00:00.000Z');
  const exact = activity.enqueueNotification({ ...input(), scheduledAt: '2035-01-02T12:00:00Z' });
  assert.equal(activity.claimNotification(exact.id), true);
  assert.throws(() => activity.enqueueNotification({ ...input(), scheduledAt: 'invalid' }), /时间/);
});

test('a broken time zone in a quiet policy blocks that row without stopping other accounts', async t => {
  const { queue, pref, other, input, smtp } = setup(t);
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, timezone: 'Invalid/Clock' });
  const broken = queue('email', -1);
  const normal = activity.enqueueNotification({ ...input(), userId: other });
  await processNotificationQueue();
  assert.deepEqual(smtp, [other + '@example.invalid']);
  assert.equal(activity.getNotification(normal.id)?.status, 'sent');
  assert.equal(activity.getNotification(broken.id)?.status, 'suppressed');
  assert.match(activity.getNotification(broken.id)?.lastError || '', /时区/);
});

for (const outcome of ['early edit', 'late scan', 'on time', 'accepted'] as const) {
  test('an edit made during SMTP updates the next rejected-cycle attempt only, ' + outcome, async t => {
    const { task, rows, scan, userId } = await editableCycle(t);
    const timeline = outcome === 'early edit' ? '12:03' : '12:10';
    const revisedAt = '2035-01-02T' + timeline + ':00.000Z';
    const sent: { subject: string; html: string }[] = [];
    const entered = gate(), resume = gate();
    setEmailTransportForTests({ async sendMail(options) {
      sent.push({ subject: String(options.subject), html: String(options.html) });
      if (sent.length === 1) {
        entered.resolve();
        await resume.promise;
        if (outcome !== 'accepted') return { accepted: [], rejected: [options.to] };
      }
      return { accepted: [options.to] };
    } });
    const mail = () => rows().find(item => item.channel === 'email')!;
    const id = mail().id;
    const work = processNotificationQueue();
    await Promise.race([entered.promise, work.then(() => assert.fail('missing submission'))]);
    try {
      assert.equal(mail().status, 'sending');
      assert.ok(reminder.updateReminderTask(task.id, userId, { name: 'revised title',
        config: { ...task.config, reminderTime: timeline, actionGuide: 'revised guide' } }));
      assert.ok(!mail().title.includes('revised'));
    } finally { resume.resolve(); }
    await work;
    assert.ok(sent[0].subject.includes('membership'));
    if (outcome === 'on time') {
      t.mock.timers.tick(300_000);
      await scan();
      assert.equal(sent.length, 1);
    }
    const minutes = outcome === 'early edit' ? 5 : outcome === 'on time' ? 10 : 12;
    t.mock.timers.tick(start + minutes * 60_000 - Date.now());
    await scan();
    assert.equal(mail().id, id);
    assert.equal(mail().status, 'sent');
    if (outcome === 'accepted') {
      assert.equal(sent.length, 1);
      assert.equal(mail().scheduledAt, new Date(start).toISOString());
      assert.ok(mail().title.includes('membership'));
      assert.ok(!mail().body.includes('revised'));
    } else {
      assert.equal(sent.length, 2);
      assert.ok(sent[1].subject.includes('revised title'));
      assert.ok(sent[1].html.includes('revised guide'));
      assert.equal(mail().scheduledAt, revisedAt);
      assert.ok(mail().body.includes('revised guide'));
      assert.equal(mail().attempts, 2);
    }
  });
}

for (const release of ['clock', 'early', 'shorter', 'extended'] as const) {
  test('a quiet browser delivery keeps one fresh popup window at release, ' + release, async t => {
    const { userId, pref, queue, other } = setup(t);
    const late = queue('browser', -900_001);
    const waiting = queue('browser');
    const quiet = { ...pref, email_enabled: 0, in_app_enabled: 0, quiet_hours_enabled: 1,
      quiet_start: '11:00', quiet_end: '18:00' };
    db.upsertReminder(quiet);
    const [scheduled] = enqueueUserNotification({ userId, sourceType: 'reminder', sourceId: 'fresh',
      title: 'scheduled', body: 'synthetic', kind: 'ordinary', dedupePrefix: 'scheduled-quiet' });
    assert.equal(scheduled.channel, 'browser');
    processInAppNotifications();
    t.mock.timers.tick(16 * 60_000);
    assert.deepEqual(availableBrowserPopups(userId), []);
    const hours = release === 'shorter' ? 1 : release === 'extended' ? 7 : 6;
    if (release === 'early') db.upsertReminder(pref);
    else {
      db.upsertReminder({ ...quiet, quiet_end: String(12 + hours) + ':00' });
      processInAppNotifications();
      t.mock.timers.tick(start + hours * 3_600_000 - 1 - Date.now());
      await processNotificationQueue();
      assert.ok([late, waiting, scheduled].every(item => activity.getNotification(item.id)?.attempts === 0));
      t.mock.timers.tick(1);
    }
    if (release === 'shorter') await processNotificationQueue();
    else processInAppNotifications();
    const ids = () => availableBrowserPopups(userId).map(item => item.id);
    assert.deepEqual(ids(), [scheduled.id, waiting.id]);
    assert.deepEqual(availableBrowserPopups(other), []);
    for (const item of [late, waiting, scheduled]) {
      const sent = activity.getNotification(item.id)!;
      assert.equal(sent.status, 'sent');
      assert.equal(sent.scheduledAt, item.scheduledAt);
      assert.equal(sent.sentAt, at());
      assert.equal(sent.nextRetryAt, null);
      assert.equal(sent.attempts, 1);
    }
    t.mock.timers.tick(900_000);
    assert.deepEqual(ids(), [scheduled.id, waiting.id]);
    activity.markNotificationRead(waiting.id, userId);
    assert.deepEqual(ids(), [scheduled.id]);
    t.mock.timers.tick(1);
    assert.deepEqual(ids(), []);
    assert.deepEqual(activity.listNotifications(userId, { unreadOnly: true }).map(item => item.id).sort(),
      [late.id, scheduled.id].sort());
  });
}

test('a long-expired quiet browser release stays in the inbox when a worker wakes late', t => {
  const { userId, pref, queue } = setup(t);
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '13:00' });
  const item = queue('browser');
  processInAppNotifications();
  t.mock.timers.tick(4_500_001);
  processInAppNotifications();
  assert.equal(activity.getNotification(item.id)?.status, 'sent');
  assert.equal(activity.listNotifications(userId, { unreadOnly: true }).length, 1);
  assert.deepEqual(availableBrowserPopups(userId), []);
});

for (const broken of [{ timezone: 'Invalid/Clock' }, { quiet_end: '25:00' }, { quiet_start: '1:00' }, { quiet_start: '18:66' }]) {
  test('invalid quiet timing at enqueue cannot abort or leak into other accounts, ' + JSON.stringify(broken), async t => {
    const { userId, other, pref, input, smtp } = setup(t);
    db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '18:00', ...broken });
    const items = enqueueUserNotification({ userId, sourceType: 'reminder', sourceId: 'clock',
      title: 'clock', body: 'synthetic', kind: 'ordinary', dedupePrefix: 'invalid-quiet' });
    assert.equal(items.length, 3);
    const good = activity.enqueueNotification({ ...input(), userId: other });
    await processNotificationQueue();
    for (const item of items) {
      const blocked = activity.getNotification(item.id)!;
      assert.equal(blocked.status, 'suppressed');
      assert.equal(blocked.attempts, 0);
      assert.match(blocked.lastError!, /时区或静默时间无效/);
    }
    assert.equal(activity.getNotification(good.id)?.status, 'sent');
    assert.deepEqual(smtp, [other + '@example.invalid']);
  });
}

test('logging failure cannot roll back an accepted browser receipt or start another attempt', async t => {
  const { userId, queue } = setup(t);
  const item = queue('browser');
  let closed = 0;
  const batch = await processNotificationQueue((_message, _error, data) => {
    if (data?.event === 'notification_sent') { closed++; throw new Error('synthetic logger'); }
  });
  assert.equal(closed, 1);
  assert.equal(batch.sent, 1);
  assert.equal(batch.failed, 0);
  const sent = activity.getNotification(item.id)!;
  assert.equal(sent.status, 'sent');
  assert.equal(sent.attempts, 1);
  activity.markNotificationFailed(sent.id, 'late callback');
  t.mock.timers.tick(300_000);
  assert.equal((await processNotificationQueue()).claimed, 0);
  assert.deepEqual(activity.getNotification(item.id), sent);
  assert.deepEqual(activity.listNotifications(userId, { unreadOnly: true }), [sent]);
});

test('a failure without a current claim cannot create a retry or replace the transport floor', t => {
  const { queue } = setup(t);
  const item = queue();
  activity.markNotificationFailed(item.id, 'unclaimed');
  assert.deepEqual(activity.getNotification(item.id), item);
  assert.equal(activity.claimNotification(item.id), true);
  activity.markNotificationFailed(item.id, 'temporary');
  const failed = activity.getNotification(item.id);
  t.mock.timers.tick(60_000);
  activity.markNotificationFailed(item.id, 'stale');
  assert.deepEqual(activity.getNotification(item.id), failed);
  activity.suppressNotification(item.id);
  const suppressed = activity.getNotification(item.id);
  activity.markNotificationFailed(item.id, 'stale');
  assert.deepEqual(activity.getNotification(item.id), suppressed);
});

test('a second quiet window cannot renew a popup whose first release already expired', t => {
  const { userId, queue, pref } = setup(t);
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '13:00' });
  const old = queue('browser');
  processInAppNotifications();
  t.mock.timers.tick(86_400_000);
  const today = queue('browser');
  processInAppNotifications();
  t.mock.timers.tick(25 * 60_000);
  db.upsertReminder(pref);
  processInAppNotifications();
  assert.deepEqual(availableBrowserPopups(userId).map(x => x.id), [today.id]);
  assert.equal(activity.getNotification(old.id)?.status, 'sent');
  assert.equal(activity.listNotifications(userId, { unreadOnly: true }).length, 2);
});

for (const release of ['normal', 'early'] as const) {
  test('a popup already too old when enqueued during quiet hours stays unread only, ' + release, t => {
    const { userId, pref } = setup(t);
    db.upsertReminder({ ...pref, email_enabled: 0, in_app_enabled: 0, quiet_hours_enabled: 1,
      quiet_start: '11:00', quiet_end: '13:00' });
    const add = (delay: number) => enqueueUserNotification({ userId, sourceType: 'reminder', sourceId: String(delay),
      scheduledAt: at(delay), title: 'scheduled', body: 'synthetic', kind: 'ordinary', dedupePrefix: String(delay) })[0];
    const stale = add(-900_001), edge = add(-900_000), pending = add(60_000);
    assert.ok([stale, edge, pending].every(row => row.nextRetryAt === at(3_600_000)));
    t.mock.timers.tick(release === 'early' ? 1_200_000 : 3_600_000);
    if (release === 'early') db.upsertReminder({ ...pref, updated_at: at() });
    processInAppNotifications();
    assert.deepEqual(availableBrowserPopups(userId).map(x => x.id), [pending.id, edge.id]);
    assert.equal(activity.getNotification(stale.id)?.scheduledAt, stale.scheduledAt);
    assert.equal(activity.getNotification(stale.id)?.status, 'sent');
    assert.equal(activity.listNotifications(userId, { unreadOnly: true }).length, 3);
  });
}

for (const release of ['early', 'shorter', 'extended'] as const) {
  test('a worker asleep during a quiet edit honors the actual popup release, ' + release, t => {
    const { userId, pref } = setup(t);
    const quiet = { ...pref, email_enabled: 0, in_app_enabled: 0, quiet_hours_enabled: 1,
      quiet_start: '11:00', quiet_end: '18:00' };
    db.upsertReminder(quiet);
    const [item] = enqueueUserNotification({ userId, sourceType: 'reminder', sourceId: 'test',
      title: 'scheduled', body: 'synthetic', kind: 'ordinary', dedupePrefix: 'asleep' });
    t.mock.timers.tick(31 * 60_000);
    const revised = { ...quiet, quiet_hours_enabled: release === 'early' ? 0 : 1,
      quiet_end: release === 'extended' ? '19:00' : '13:00', updated_at: at() };
    db.upsertReminder(revised);
    // An unrelated change just before wakeup must not move the popup deadline.
    t.mock.timers.tick((release === 'extended' ? 7 * 60 - 31 : 60) * 60_000);
    db.upsertReminder({ ...revised, hour: 8, updated_at: at() });
    processInAppNotifications();
    assert.equal(activity.getNotification(item.id)?.status, 'sent');
    assert.deepEqual(availableBrowserPopups(userId).map(x => x.id), release === 'extended' ? [item.id] : []);
    assert.equal(activity.listNotifications(userId, { unreadOnly: true }).length, 1);
  });
}

test('an early quiet release before the business time never advances the popup', t => {
  const { userId, pref } = setup(t);
  db.upsertReminder({ ...pref, email_enabled: 0, in_app_enabled: 0, quiet_hours_enabled: 1,
    quiet_start: '11:00', quiet_end: '18:00' });
  const [item] = enqueueUserNotification({ userId, sourceType: 'reminder', sourceId: 'future',
    scheduledAt: at(3_600_000), title: 'scheduled', body: 'synthetic', kind: 'ordinary', dedupePrefix: 'future' });
  t.mock.timers.tick(1_800_000);
  db.upsertReminder({ ...pref, updated_at: at() });
  t.mock.timers.tick(1_799_999);
  processInAppNotifications();
  assert.equal(activity.getNotification(item.id)?.status, 'pending');
  t.mock.timers.tick(900_002);
  processInAppNotifications();
  assert.equal(activity.getNotification(item.id)?.status, 'sent');
  assert.deepEqual(availableBrowserPopups(userId), []);
});

test('a rolled-back quiet edit leaves the old pending popup deadline intact', t => {
  const { userId, pref, queue } = setup(t);
  const popup = queue('browser');
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '18:00' });
  processInAppNotifications();
  const held = activity.getNotification(popup.id);
  assert.equal(held?.nextRetryAt, at(6 * 3_600_000));
  t.mock.timers.tick(60_000);
  assert.throws(() => withPersistenceTransaction(() => {
    db.upsertReminder({ ...pref, updated_at: at() });
    assert.equal(activity.getNotification(popup.id)?.nextRetryAt, null);
    throw new Error('aborted edit');
  }), /aborted edit/);
  assert.equal(db.getReminder(userId)?.quiet_hours_enabled, 1);
  assert.deepEqual(activity.getNotification(popup.id), held);
  processInAppNotifications();
  assert.deepEqual(availableBrowserPopups(userId), []);
});

test('a paused cycle tracks an earlier occurrence and same-tick edits without resuming it', async t => {
  const { edit, scan, rows, smtp, userId } = await editableCycle(t);
  const item = () => rows().find(row => row.channel === 'email')!;
  const id = item().id;
  const read = () => activity.notificationReceipt(id, userId)!;
  const action = (name: string, revision = read().revision) =>
    activity.controlNotification(id, userId, { action: name, revision, confirm: true });
  edit('14:00');
  const pause = action('pause')!;
  edit('13:00');
  assert.equal(item().scheduledAt, at(60 * 60_000));
  assert.equal(item().attempts, 0);
  assert.equal(read().state, 'paused');
  assert.equal(action('resume', pause.revision), null);
  const moved = read();
  edit('13:00', '2035-01-02', 'renamed occurrence');
  assert.ok(item().title.includes('renamed occurrence'));
  assert.equal(action('resume', moved.revision), null);
  await scan();
  assert.equal(smtp.length, 0);
  assert.equal(read().state, 'paused');
  assert.equal(action('resume')!.state, 'pending');
  t.mock.timers.tick(3_599_999);
  await scan();
  assert.equal(smtp.length, 0);
  t.mock.timers.tick(1);
  await scan();
  assert.equal(smtp.length, 1);
  assert.equal(item().id, id);
  assert.equal(read().state, 'sent');
});

test('removing a paused occurrence blocks resume and re-adding it preserves the user hold', async t => {
  const { edit, rows, smtp, userId } = await editableCycle(t);
  const { id } = rows().find(row => row.channel === 'email')!;
  const read = () => activity.notificationReceipt(id, userId)!;
  const action = (name: string) =>
    activity.controlNotification(id, userId, { action: name, revision: read().revision, confirm: true });
  assert.equal(action('pause')!.state, 'paused');
  edit('13:00', '2035-01-03');
  assert.deepEqual(read().actions, []);
  assert.equal(action('resume'), null);
  edit('12:00');
  await processNotificationQueue();
  assert.deepEqual(smtp, []);
  assert.equal(read().state, 'paused');
  assert.deepEqual(read().actions, ['resume']);
  assert.equal(action('resume')!.state, 'pending');
  await processNotificationQueue();
  assert.equal(smtp.length, 1);
});

test('a manual browser hold does not lose the revised quiet deadline during a sleeping worker', async t => {
  const { queue, userId, pref } = setup(t);
  const { id } = queue('browser');
  const control = (action: string) =>
    activity.controlNotification(id, userId, { action, confirm: true, revision: activity.notificationReceipt(id, userId)!.revision });
  assert.equal(control('pause')!.state, 'paused');
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '12:30' });
  assert.equal(activity.getNotification(id)?.nextRetryAt, at(1_800_000));
  t.mock.timers.tick(1_800_000);
  assert.equal(control('resume')!.state, 'pending');
  await processNotificationQueue();
  assert.deepEqual(availableBrowserPopups(userId).map(row => row.id), [id]);
});
