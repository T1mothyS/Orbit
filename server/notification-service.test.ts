import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicalendar-notification-service-'));
process.env.DATA_DIR = tempDir;
process.env.APP_TIMEZONE = 'Asia/Shanghai';
process.env.SMTP_HOST = 'smtp.163.com';
process.env.SMTP_PORT = '465';
delete process.env.SMTP_USER;
process.env.SMTP_PASS = 'synthetic-test-only';

const db = await import('./db.js');
const activity = await import('./activity-store.js');
const notifications = await import('./notification-service.js');
const { setEmailTransportForTests } = await import('./email-service.js');
const sentEmails: unknown[] = [];
setEmailTransportForTests({ async sendMail(options) {
  sentEmails.push(options.to);
  return { accepted: [options.to] };
} });

await db.initDb();
await activity.initActivityDb();
const scheduleStore=await import('./schedule-store.js');await scheduleStore.initScheduleDb();

function priorityKey(userId: string, id: string) {
  const start = new Date(Date.now() + 10 * 60_000).toISOString();
  scheduleStore.createSchedule({ id, user_id: userId, calendar_id: 'personal', type: 'event', title: 'Timed event',
    start_time: start, end_time: start, all_day: false, category: 'life', priority: 'high', is_completed: false,
    is_repeated: false, reminders: [], is_high_risk: false });
  return `high-priority:${id}:${start}`;
}

test('通知队列会记录领取和最终状态，站内消息与已发送状态只提交一次', async (t) => {
  const userId = 'notification-service-user';
  const now = new Date().toISOString();
  db.createUser({
    id: userId,
    email: 'notification-service@example.com',
    password_hash: 'not-a-real-password',
    role: 'user',
    disabled: 0,
    created_at: now,
    updated_at: now,
  });
  db.upsertReminder({
    id: 'notification-service-reminder',
    user_id: userId,
    enabled: 1,
    hour: 8,
    minute: 0,
    reminder_email: 'notification-service@example.com',
    email_enabled: 0,
    in_app_enabled: 1,
    browser_enabled: 0,
    timezone: 'Asia/Shanghai',
    quiet_hours_enabled: 0,
    quiet_start: '22:00',
    quiet_end: '08:00',
    created_at: now,
    updated_at: now,
  });
  scheduleStore.createSchedule({id:'notification-service-schedule',user_id:userId,calendar_id:'personal',type:'event',title:'测试事项',start_time:now,end_time:now,all_day:false,category:'life',priority:'medium',is_completed:false,is_repeated:false,reminders:[],is_high_risk:false});
  notifications.enqueueUserNotification({
    userId,
    sourceType: 'schedule',
    sourceId: 'notification-service-schedule',
    kind: 'test_notification',
    title: '测试通知',
    body: '测试内容',
    scheduledAt: now,
    dedupePrefix: 'notification-service-test',
  });

  const events: Array<{ message: string; error?: unknown; data?: Record<string, unknown> }> = [];
  const rename = fs.renameSync;
  let writesAfterClaim = 0;
  let claimed = false;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (claimed && String(to) === path.join(tempDir, 'activity.db')) writesAfterClaim++;
    rename(from, to);
  });
  const result = await notifications.processNotificationQueue((message, error, data) => {
    if (data?.event === 'notification_claimed') claimed = true;
    events.push({ message, error, data });
  });
  const stored = activity.listNotifications(userId)[0];

  assert.deepEqual(result, { scanned: 1, claimed: 1, claimSkipped: 0, sent: 1, failed: 0 });
  assert.equal(stored?.status, 'sent');
  assert.equal(writesAfterClaim, 1);
  assert.deepEqual(
    events.map(event => event.data?.event),
    ['notification_queue_scan_started', 'notification_claimed', 'notification_sent', 'notification_queue_completed'],
  );
  assert.equal(events[1]?.data?.notificationId, stored?.id);
  assert.equal(events[2]?.data?.sentAt != null, true);
});

test('固定高优先级日程邮件在静默时间仍发送，普通通知按消费时偏好处理', async (t) => {
  const now = new Date('2035-01-02T15:00:00Z'); // 23:00 in Shanghai.
  t.mock.timers.enable({ apis: ['Date'], now });
  const timestamp = now.toISOString();
  const userId = 'quiet-policy-fixture';
  const email = 'quiet-policy@example.invalid';
  db.createUser({ id: userId, email, password_hash: 'synthetic', role: 'user', disabled: 0,
    created_at: timestamp, updated_at: timestamp });
  const preference = db.upsertReminder({ id: userId, user_id: userId, enabled: 1, hour: 8, minute: 0,
    email_enabled: 1, in_app_enabled: 0, browser_enabled: 0, timezone: 'Asia/Shanghai',
    quiet_hours_enabled: 0, quiet_start: '22:00', quiet_end: '08:00', created_at: timestamp, updated_at: timestamp });
  const [ordinary] = notifications.enqueueUserNotification({ userId, sourceType: 'reminder', sourceId: 'cycle',
    kind: 'regular', title: '普通提醒', body: 'Synthetic', scheduledAt: timestamp, dedupePrefix: 'quiet-ordinary' });
  db.upsertReminder({ ...preference, quiet_hours_enabled: 1 });
  const highPriorityInput = { userId, sourceType: 'schedule', sourceId: 'high', kind: 'high_priority_schedule',
    title: '高优先级提醒', body: 'Synthetic', scheduledAt: timestamp, dedupeKey: priorityKey(userId, 'high') };
  const high = notifications.enqueueUserEmailNotification(highPriorityInput);
  assert.equal(high.scheduledAt, timestamp);
  assert.equal(notifications.enqueueUserEmailNotification(highPriorityInput).id, high.id);
  sentEmails.length = 0;
  await notifications.processNotificationQueue();
  assert.equal(activity.getNotification(high.id)?.status, 'sent');
  assert.deepEqual(sentEmails, [email]);
  const deferred = activity.getNotification(ordinary.id);
  assert.equal(deferred?.status, 'pending');
  assert.equal(deferred?.nextRetryAt, '2035-01-03T00:00:00.000Z');
  assert.equal(deferred?.attempts, 0);

  db.upsertReminder({ ...preference, quiet_hours_enabled: 1, email_enabled: 0 });
  t.mock.timers.tick(9 * 60 * 60_000);
  await notifications.processNotificationQueue();
  assert.equal(activity.getNotification(ordinary.id)?.status, 'suppressed');
  assert.deepEqual(sentEmails, [email]);
});

test('邮件配置错误会记录错误码、失败状态和下一次重试时间', async () => {
  const userId = 'notification-service-invalid-email-user';
  const now = new Date().toISOString();
  db.createUser({
    id: userId,
    email: 'notification-service-invalid@example.com',
    password_hash: 'not-a-real-password',
    role: 'user',
    disabled: 0,
    created_at: now,
    updated_at: now,
  });
  db.upsertReminder({
    id: 'notification-service-invalid-email-reminder',
    user_id: userId,
    enabled: 1,
    hour: 8,
    minute: 0,
    reminder_email: 'not-an-email',
    email_enabled: 1,
    in_app_enabled: 0,
    browser_enabled: 0,
    timezone: 'Asia/Shanghai',
    quiet_hours_enabled: 0,
    quiet_start: '22:00',
    quiet_end: '08:00',
    created_at: now,
    updated_at: now,
  });
  notifications.enqueueUserEmailNotification({
    userId,
    sourceType: 'schedule',
    sourceId: 'notification-service-invalid-email-schedule',
    kind: 'high_priority_schedule',
    title: '测试高优先级邮件',
    body: '测试内容',
    scheduledAt: now,
    dedupeKey: priorityKey(userId, 'notification-service-invalid-email-schedule'),
  });

  const events: Array<{ message: string; error?: unknown; data?: Record<string, unknown> }> = [];
  const result = await notifications.processNotificationQueue((message, error, data) => {
    events.push({ message, error, data });
  });
  const stored = activity.listNotifications(userId)[0];
  const failure = events.find(event => event.data?.event === 'notification_failed');

  assert.deepEqual(result, { scanned: 1, claimed: 1, claimSkipped: 0, sent: 0, failed: 1 });
  assert.equal(stored?.status, 'failed');
  assert.equal(stored?.lastError, '收件邮箱格式不正确，请在“设置”中检查提醒邮箱');
  assert.ok(stored?.nextRetryAt);
  assert.equal(failure?.data?.errorCode, 'EMAIL_CONFIG');
  assert.equal(failure?.data?.statusAfterFailure, 'failed');
  assert.equal(failure?.data?.retryScheduled, true);
  assert.ok(failure?.data?.nextRetryAt);
});

test('邮件通知创建和重复入队会通过日志回调留下链路事件', () => {
  const userId = 'notification-service-enqueue-log-user';
  const now = new Date().toISOString();
  db.createUser({
    id: userId,
    email: 'notification-service-enqueue-log@example.com',
    password_hash: 'not-a-real-password',
    role: 'user',
    disabled: 0,
    created_at: now,
    updated_at: now,
  });

  const events: Array<{ message: string; data?: Record<string, unknown> }> = [];
  const log = (message: string, _error?: unknown, data?: Record<string, unknown>) => events.push({ message, data });
  const input = {
    userId,
    sourceType: 'schedule',
    sourceId: 'notification-service-enqueue-log-schedule',
    kind: 'high_priority_schedule',
    title: '测试邮件队列日志',
    body: '测试内容',
    scheduledAt: now,
    dedupeKey: priorityKey(userId, 'notification-service-enqueue-log-schedule'),
    log,
  };

  const first = notifications.enqueueUserEmailNotificationDetailed(input);
  const second = notifications.enqueueUserEmailNotificationDetailed(input);

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.deepEqual(events.map(event => event.data?.event), [
    'notification_created',
    'notification_deduplicated',
  ]);
  assert.equal(events[0]?.data?.channel, 'email');
  assert.equal(events[0]?.data?.notificationId, first.notification.id);
  assert.equal(events[1]?.data?.notificationId, first.notification.id);
});

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('桌面弹窗仅读取当前账号近 15 分钟到期且未读的浏览器提醒，旧提醒留在收件箱', () => {
  const now = new Date('2026-11-05T12:00:00.000Z');
  const userId = 'browser-popup-user';
  const enqueue = (name: string, offsetMs: number, options: { userId?: string; channel?: 'browser' | 'in_app'; pending?: boolean } = {}) => {
    const item = activity.enqueueNotification({
      userId: options.userId ?? userId,
      sourceType: 'schedule',
      sourceId: name,
      channel: options.channel ?? 'browser',
      kind: 'schedule_reminder',
      title: name,
      body: '',
      scheduledAt: new Date(now.getTime() + offsetMs).toISOString(),
      dedupeKey: name,
    });
    if (!options.pending) activity.markNotificationSent(item.id);
    return item.id;
  };

  const fresh = enqueue('popup-fresh', 0);
  const boundary = enqueue('popup-boundary', -15 * 60_000);
  const old = enqueue('popup-old', -15 * 60_000 - 1);
  enqueue('popup-future', 1);
  enqueue('popup-other-account', 0, { userId: 'browser-popup-other-user' });
  enqueue('popup-other-channel', 0, { channel: 'in_app' });
  enqueue('popup-pending', 0, { pending: true });
  const read = enqueue('popup-read', 0);
  activity.markNotificationRead(read, userId);

  assert.deepEqual(activity.listBrowserPopups(userId, now).map(item => item.id), [fresh, boundary]);
  assert.equal(activity.listNotifications(userId, { unreadOnly: true }).some(item => item.id === old), true);
});

test('每日邮件在跨时区重试和天气 API 失败时仍保留提醒并完成替身发送', async () => {
  const { initReminderDb } = await import('./reminder-store.js');
  const { sendDailyReminderEmail, setEmailTransportForTests } = await import('./email-service.js');
  await initReminderDb();
  const userId = 'notification-service-user';
  const preference = db.getReminder(userId)!;
  db.upsertReminder({
    ...preference, hour: 0, minute: 30,
    home_latitude: 34, home_longitude: -118, home_timezone: 'America/Los_Angeles', home_location_name: '测试天气城市',
  });
  const expectedRecipient = 'test@example.invalid';
  let sent: Record<string, unknown> | undefined;
  setEmailTransportForTests({ sendMail: async options => {
    sent = options;
    return { accepted: [expectedRecipient], rejected: [], pending: [] };
  } });
  const originalFetch = globalThis.fetch;
  const oldPassword = process.env.SMTP_PASS;
  process.env.SMTP_PASS = 'synthetic-mail-transport-only';
  let lookups = 0;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'api.open-meteo.com');
    assert.equal(url.searchParams.get('timezone'), 'America/Los_Angeles');
    assert.equal(url.searchParams.get('start_date'), '2026-11-18');
    assert.equal(url.searchParams.get('end_date'), '2026-11-19');
    lookups++;
    return new Response('upstream unavailable', { status: 503 });
  };
  try {
    const result = await sendDailyReminderEmail(expectedRecipient, userId, '2026-11-20', '2026-11-19T16:30:01Z');
    assert.deepEqual(result.accepted, [expectedRecipient]);
    assert.equal(lookups, 2);
    assert.match(String(sent?.html), /2026年11月20日 周五/);
    assert.match(String(sent?.text), /天气暂不可用/);
    assert.doesNotMatch(String(sent?.subject), /较昨日/);
  } finally {
    globalThis.fetch = originalFetch;
    if (oldPassword === undefined) delete process.env.SMTP_PASS;
    else process.env.SMTP_PASS = oldPassword;
  }
});
