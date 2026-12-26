import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';

const root = process.env.DATA_DIR;
assert(root && fs.existsSync(path.join(root, 'operations', 'synthetic-lock-fixture')));
const { enterMaintenance, exitMaintenance, maintenanceStatus, startManagedStorage, releaseRuntimeDirectory } =
  await import('./runtime/maintenance.js');
const activity = await import('./activity-store.js');
const chat = await import('./database/connection.js');
const users = await import('./db.js');
const schedule = await import('./schedule-store.js');
const reminder = await import('./reminder-store.js');
const push = await import('./android-push.js');
const { processNotificationQueue } = await import('./notification-service.js');
const { setEmailTransportForTests } = await import('./email-service.js');
const { DigestResearchStore } = await import('./digest-research-store.js');

const uid = 'fixture-owner';
const past = '2001-01-01T00:00:00.000Z';
const future = '2099-01-01T00:00:00.000Z';
const later = '2098-01-01T00:00:00.000Z';
const chatDevices = () => chat.run(
  `INSERT INTO android_push_devices
   (id,installation_id,user_id,key_hash,fid,generation,auth_version,permission,label,version,created_at,updated_at)
   VALUES ('fixture-device','fixture-installation',?,'synthetic','synthetic-fid','fixture-generation',0,1,'fixture','0.85',?,?)`,
  [uid, past, past],
);

await startManagedStorage(async () => {
  await chat.initDb();
  await schedule.initScheduleDb();
  await reminder.initReminderDb();
  await activity.initActivityDb();
});
const SQL = await initSqlJs();

const send = async (message: unknown) => new Promise<void>(resolve => process.send!(message, () => resolve()));
const waitForCrash = () => { process.on('message', () => {}); };
const enqueue = (key: string, maxAttempts = 3) => {
  const start = new Date(Date.now() + 10 * 60_000).toISOString();
  schedule.createSchedule({ id: key, user_id: uid, calendar_id: 'personal', title: key, start_time: start,
    type: 'event', all_day: false, category: 'other', priority: 'high', reminders: [],
    is_completed: false, is_repeated: false, is_high_risk: false });
  return activity.enqueueNotificationDetailed({
    userId: uid, sourceType: 'schedule', sourceId: key, channel: 'email', kind: 'high_priority_schedule',
    title: key, body: key, scheduledAt: past, dedupeKey: `high-priority:${key}:${start}`, maxAttempts,
  }).notification;
};
const enqueuePush = (id: string, expiresAt = future, attempts = 0, nextRetry: string | null = null) => chat.run(
  `INSERT INTO android_push_deliveries
   (id,user_id,device_id,generation,trigger_at,expires_at,kind,title,body,target_path,created_at,dedupe_key,attempts,next_retry_at)
   VALUES (?,?,'fixture-device','fixture-generation',?,?,'test','fixture','fixture','/today',?,?,?,?)`,
  [id, uid, past, expiresAt, past, 'key:' + id, attempts, nextRetry],
);
const pushRows = () => chat.queryAll(
  'SELECT id,dedupe_key,status,attempts,error,next_retry_at,expires_at FROM android_push_deliveries ORDER BY id',
);
const mailRows = () => activity.listNotifications(uid, { channel: 'email' }).map(item => {
  const scheduleRow = schedule.getSchedule(item.sourceId);
  assert.equal(scheduleRow?.user_id, uid);
  assert.equal(item.dedupeKey, `high-priority:${item.sourceId}:${scheduleRow?.start_time}`);
  return {
    id: item.id, key: item.sourceId, dedupeKey: item.dedupeKey, status: item.status, attempts: item.attempts,
    maxAttempts: item.maxAttempts, error: item.lastError, nextRetry: item.nextRetryAt,
  };
});

function inspectSql(bytes: Uint8Array, sql: string) {
  const db = new SQL.Database(bytes);
  const statement = db.prepare(sql);
  try {
    const values: unknown[] = [];
    while (statement.step()) values.push(Object.values(statement.getAsObject())[0]);
    return values;
  } finally {
    statement.free();
    db.close();
  }
}

function storeRows(disk = false) {
  const source = (name: string, memory: () => Buffer) => disk ? fs.readFileSync(path.join(root!, name)) : memory();
  const activityBytes = source('activity.db', activity.exportActivityDb);
  const scheduleBytes = source('schedule.db', schedule.exportScheduleDb);
  const reminderBytes = source('reminder.db', reminder.exportReminderDb);
  return {
    research: inspectSql(activityBytes, 'SELECT candidate_key FROM digest_research_runs ORDER BY candidate_key'),
    evidence: inspectSql(activityBytes, 'SELECT id FROM digest_v3_evidence ORDER BY id'),
    schedules: inspectSql(scheduleBytes, 'SELECT id FROM schedules ORDER BY id'),
    calendars: inspectSql(scheduleBytes, "SELECT id FROM calendars WHERE user_id = 'write-rejected'"),
    reminders: inspectSql(reminderBytes, 'SELECT id FROM reminder_tasks ORDER BY id'),
  };
}

const researchInput = (key: string) => ({ candidateKey: key, subjectKey: 'test', subjectTitle: 'fixture', question: 'fixture' });
const evidence = (id: string) => activity.digestV3Store.addEvidence({
  id, userId: uid, url: 'https://example.invalid/source', publisherKey: 'fixture', documentType: 'other',
  language: 'en', sourceFact: 'fixture', publishedAt: null, publishedPrecision: 'unknown',
  retrievedAt: past, independenceKey: 'fixture', reviewState: 'needs_review',
});
const addSchedule = (id: string) => schedule.createSchedule({
  id, user_id: uid, calendar_id: 'personal', title: id, start_time: past, all_day: false,
  type: 'todo', category: 'other', priority: 'medium', reminders: [], is_completed: false,
  is_repeated: false, is_high_risk: false,
});
const addReminder = (id: string) => reminder.restoreUserReminderData(uid, { tasks: [{
  id, userId: uid, type: 'generic', name: id, enabled: true, timezone: 'UTC',
  config: { templateKey: 'custom', rule: { frequency: 'monthly', anchorDate: '2001-01-28', dayOfMonth: 28,
    interval: 1, advancePolicy: 'calendar' }, reminderOffsets: [0], reminderTime: '12:00', actionGuide: '', priority: 'high' },
  createdAt: past, updatedAt: past,
}] }, 'merge');

switch (process.argv[2]) {
  case 'claim': {
    users.createUser({ id: uid, email: 'fixture@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0,
      created_at: past, updated_at: past });
    chatDevices();
    const first = enqueue('mail-retry');
    const exhausted = enqueue('mail-exhausted', 1);
    const deferred = enqueue('mail-deferred');
    for (const item of [first, exhausted]) assert(activity.claimNotification(item.id));
    // Claim exactly at the retry boundary, then reboot with an earlier wall clock.
    const retryAt = new Date(Date.now() + 5 * 60_000).toISOString();
    activity.deferNotification(deferred.id, retryAt);
    assert.equal(activity.claimNotification(deferred.id), false);
    assert(activity.claimNotification(deferred.id, retryAt));
    activity.deferNotification(deferred.id, later);
    assert.equal(activity.getNotification(deferred.id)?.nextRetryAt, retryAt);
    assert.ok(retryAt > new Date().toISOString());
    addReminder('reminder-retry');
    const { id: reminderId } = reminder.readReminderDeliveries(uid, 'reminder-retry')[0];
    assert(reminder.claimDelivery(reminderId));
    reminder.markDeliveryFailed(reminderId, 'synthetic previous attempt');
    assert(reminder.claimDelivery(reminderId));
    enqueuePush('push-retry');
    enqueuePush('push-exhausted', future, 4);
    enqueuePush('push-expired', past, 1);
    enqueuePush('push-deferred', future, 1, later);
    chat.run("UPDATE android_push_deliveries SET status='sending' WHERE id <> 'push-retry'");
    // Pause at the transport boundary after the real Push processor persists its claim.
    push.setPushSender(async () => {
      waitForCrash();
      await send({ emails: mailRows(), pushes: pushRows(), reminders: reminder.readReminderDeliveries(uid, 'reminder-retry') });
      return new Promise<string>(() => {});
    });
    await push.processPushQueue(new Date(), 'push-retry');
    break;
  }
  case 'deliver': {
    const before = { emails: mailRows(), pushes: pushRows(), reminders: reminder.readReminderDeliveries(uid, 'reminder-retry') };
    const mail: unknown[] = [];
    const pushes: string[] = [];
    setEmailTransportForTests({ async sendMail(options) { mail.push(options.subject); return { accepted: [options.to] }; } });
    push.setPushSender(async message => { pushes.push(message.data!.notificationId); return 'synthetic-accepted'; });
    await processNotificationQueue();
    await push.processPushQueue();
    await processNotificationQueue();
    await push.processPushQueue();
    await send({ before, after: { emails: mailRows(), pushes: pushRows() }, mail, pushes });
    break;
  }
  case 'unconfirmed': {
    enqueuePush('push-accepted-receipt-failed');
    const calls: string[] = [];
    push.setPushSender(async message => { calls.push(message.data!.notificationId); return 'synthetic-accepted'; });
    const rename = fs.renameSync;
    const first = await (async () => {
      fs.renameSync = (from, to) => {
        if (calls.length && String(to) === path.join(root, 'chat.db')) throw new Error('synthetic push receipt write failure');
        rename(from, to);
      };
      try { return await push.processPushQueue(new Date(), 'push-accepted-receipt-failed'); }
      finally { fs.renameSync = rename; }
    })();
    const second = await push.processPushQueue(new Date(), 'push-accepted-receipt-failed');
    await send({ first, second, calls, status: push.pushResult(uid, 'push-accepted-receipt-failed') });
    break;
  }
  case 'store': {
    activity.digestResearchStore.createRun(uid, researchInput('existing'));
    activity.digestResearchStore.createRun('activity-delete-owner', researchInput('delete-owner-existing'));
    evidence('existing');
    addSchedule('existing');
    addReminder('existing');
    await enterMaintenance();
    const snapshots: Array<{ memory: ReturnType<typeof storeRows>; disk: ReturnType<typeof storeRows> }> = [];
    const rejected = [
      () => activity.digestResearchStore.createRun(uid, researchInput('rejected')),
      () => evidence('rejected'),
      () => schedule.restoreUserScheduleData(uid, {}, 'replace'),
      () => schedule.getAllCalendars('write-rejected'),
      () => addReminder('rejected'),
      () => activity.deleteUserActivity('activity-delete-owner'),
    ].map(write => {
      try { write(); return 'unexpected success'; }
      catch (error) { return (error as { code?: string }).code; }
      finally { snapshots.push({ memory: storeRows(), disk: storeRows(true) }); }
    });
    await exitMaintenance();
    activity.digestResearchStore.createRun(uid, researchInput('normal'));
    evidence('normal');
    addSchedule('normal');
    addReminder('normal');
    await send({ rejected, snapshots, resumed: { memory: storeRows(), disk: storeRows(true) } });
    break;
  }
  case 'store-restart':
    await send({ memory: storeRows(), disk: storeRows(true) });
    break;
  case 'writer-race': {
    const db = new SQL.Database(activity.exportActivityDb());
    let entering: Promise<void> | undefined;
    let activeAtAdmission: number | undefined;
    let stateAtPersist: string | undefined;
    let persistenceError: string | undefined;
    const store = new DigestResearchStore(() => {
      entering = enterMaintenance();
      activeAtAdmission = maintenanceStatus().activeWriters;
      return db;
    }, () => {
      stateAtPersist = maintenanceStatus().state;
      activity.digestResearchStore.createRun(uid, researchInput('admitted'));
    });
    try { store.createRun(uid, researchInput('admitted')); }
    catch (error) { persistenceError = (error as { code?: string }).code; }
    await entering;
    await send({ stateAtPersist, activeAtAdmission, persistenceError, final: maintenanceStatus(),
      rows: storeRows(true).research });
    db.close();
    break;
  }
  default: throw new Error('Unknown synthetic test phase');
}
releaseRuntimeDirectory();
process.disconnect?.();
