import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-notification-visibility-');
Object.assign(process.env, {
  DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false',
  SMTP_HOST: 'smtp.163.com', SMTP_PORT: '465', SMTP_PASS: 'synthetic-only', IMAP_PASS: '',
  BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
delete process.env.SMTP_USER;
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const activity = await import('./activity-store.js');
const { setEmailTransportForTests } = await import('./email-service.js');
const { processInAppNotifications } = await import('./notification-chat.js');
const server = api.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;
test.after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});
const at = (delay = 0) => new Date(Date.now() + delay).toISOString();
const account = () => {
  const id = randomUUID();
  return db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: at(), updated_at: at() });
};
const reminder = (id: string) => db.upsertReminder({
  id: randomUUID(), user_id: id, enabled: 1, hour: 12, minute: 0, email_enabled: 1,
  in_app_enabled: 1, browser_enabled: 1, timezone: 'UTC', quiet_hours_enabled: 0,
  quiet_start: '22:00', quiet_end: '08:00', created_at: at(), updated_at: at(),
});
const local = globalThis.fetch;
function request(account: ReturnType<typeof db.createUser> | null, path: string, method = 'GET') {
  return local(base + path, {
    method, headers: { ...(account ? { Authorization: 'Bearer ' + api.signUserToken(account) } : {}), Connection: 'close' },
  });
}

test('popup retrieval rechecks current preferences before limiting results, without rewriting receipt history', async () => {
  const owner = account(), other = account();
  const pref = reminder(owner.id);
  const enqueue = (daily: boolean, delay: number) => activity.enqueueNotification({
    userId: owner.id, sourceType: daily ? 'digest' : 'reminder', sourceId: daily ? at().slice(0, 10) : randomUUID(),
    kind: daily ? 'daily_digest' : 'regular', channel: 'browser', title: 'fixture', body: 'fixture',
    scheduledAt: at(delay), dedupeKey: randomUUID(),
  });
  const ordinary = enqueue(false, -90_000);
  const digests = Array.from({ length: 18 }, (_, i) => enqueue(true, -60_000 + i * 1000));
  processInAppNotifications();
  const before = activity.listNotifications(owner.id);
  assert.equal(before.length, 19);
  assert.ok(before.every(item => item.status === 'sent' && item.sentAt && !item.readAt));
  const path = '/api/notifications?popup=1';
  const popups = async (user = owner) => {
    const response = await request(user, path);
    assert.equal(response.status, 200);
    const data = await response.json();
    return data.popups.map((item: { id: string }) => item.id);
  };
  assert.equal((await request(null, path)).status, 401);
  assert.deepEqual(await popups(other), []);
  assert.deepEqual(await popups(), digests.slice(-3).reverse().map(item => item.id));
  db.upsertReminder({ ...pref, enabled: 0 });
  assert.deepEqual(await popups(), [ordinary.id]);
  db.upsertReminder({ ...pref, browser_enabled: 0 });
  assert.deepEqual(await popups(), []);
  const timeOnly = (minutes: number) => at(minutes * 60_000).slice(11, 16);
  db.upsertReminder({ ...pref, quiet_hours_enabled: 1, quiet_start: timeOnly(-30), quiet_end: timeOnly(30) });
  assert.deepEqual(await popups(), []);
  assert.deepEqual(activity.listNotifications(owner.id), before);
  assert.equal((await request(other, '/api/notifications/' + ordinary.id + '/read', 'POST')).status, 404);
  assert.equal((await request(owner, '/api/notifications/' + ordinary.id + '/read', 'POST')).status, 200);
  db.upsertReminder({ ...pref, enabled: 0 });
  assert.deepEqual(await popups(), []);
});

test('a manual daily email cannot use a stale mailbox after asynchronous weather preparation', async t => {
  const owner = account();
  const pref = reminder(owner.id);
  db.upsertReminder({ ...pref, home_latitude: 31, home_longitude: 121,
    home_timezone: 'Asia/Shanghai', home_location_name: 'fixture' });
  let calls = 0, lookups = 0;
  setEmailTransportForTests({ async sendMail(options) {
    calls++;
    return { accepted: [options.to] };
  } });
  t.mock.method(globalThis, 'fetch', async () => {
    lookups++;
    db.upsertReminder({ ...pref, reminder_email: 'new-address@example.invalid' });
    return new Response('unavailable', { status: 503 });
  });
  const response = await request(owner, '/api/action-center/send-email', 'POST');
  assert.ok(lookups > 0);
  assert.equal(calls, 0);
  assert.equal(response.status, 409);
  assert.equal(JSON.stringify(await response.json()).includes('@'), false);
});

test('authorized manual delivery still uses the current mailbox once with automated digest disabled', async t => {
  const owner = account(), other = account();
  const pref = reminder(owner.id);
  const mailbox = 'manual@example.invalid';
  db.upsertReminder({ ...pref, enabled: 0, reminder_email: mailbox });
  const sent: unknown[] = [];
  setEmailTransportForTests({ async sendMail(options) {
    sent.push(options.to);
    return { accepted: [options.to] };
  } });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
  assert.equal((await request(null, '/api/action-center/send-email', 'POST')).status, 401);
  const response = await request(owner, '/api/action-center/send-email?userId=' + other.id, 'POST');
  assert.equal(response.status, 200);
  assert.deepEqual(sent, [mailbox]);
});

test('a manual daily email stops when the signed-in account is revoked during preparation', async t => {
  const owner = account(), pref = reminder(owner.id);
  db.upsertReminder({ ...pref, home_latitude: 38, home_longitude: 121,
    home_timezone: 'Asia/Shanghai', home_location_name: 'fixture' });
  let calls = 0, lookups = 0;
  setEmailTransportForTests({ async sendMail(options) {
    calls++;
    return { accepted: [options.to] };
  } });
  t.mock.method(globalThis, 'fetch', async () => {
    lookups++;
    db.updateUserDisabled(owner.id, 1);
    db.updateUserDisabled(owner.id, 0);
    return new Response('unavailable', { status: 503 });
  });
  const response = await request(owner, '/api/action-center/send-email', 'POST');
  assert.ok(lookups > 0);
  assert.equal(calls, 0);
  assert.equal(response.status, 409);
  assert.equal(JSON.stringify(await response.json()).includes('@'), false);
});

test('authenticated cycle edits and a temporary pause keep the same delivery aligned with its new hour', async t => {
  const cycle = await import('./reminder-store.js');
  const { processCycleReminders } = await import('./reminder-service.js');
  const { processNotificationQueue } = await import('./notification-service.js');
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2035-01-02T12:00:00.000Z') });
  const owner = account(), other = account();
  const pref = reminder(owner.id);
  db.upsertReminder({ ...pref, email_enabled: 0, in_app_enabled: 0 });
  const task = cycle.createReminderTask({ userId: owner.id, type: 'generic', name: 'fixture', timezone: 'UTC',
    config: { templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2035-01-02', advancePolicy: 'calendar' },
      reminderOffsets: [0], reminderTime: '12:00', actionGuide: '', priority: 'high' } });
  await processCycleReminders();
  const [notice] = activity.listNotifications(owner.id);
  assert.equal(notice.channel, 'browser');
  const patch = async (user: typeof owner, body: unknown) => {
    const response = await local(base + '/api/cycle-reminders/' + task.id, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + api.signUserToken(user),
        'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(body),
    });
    await response.arrayBuffer();
    return response.status;
  };
  const revision = { config: { ...task.config, reminderTime: '11:20' } };
  assert.equal(await patch(other, revision), 404);
  assert.deepEqual(activity.getNotification(notice.id), notice);
  assert.equal(await patch(owner, { enabled: false }), 200);
  assert.equal(await patch(owner, revision), 200);
  assert.equal(await patch(owner, { enabled: true }), 200);
  assert.equal(activity.getNotification(notice.id)?.scheduledAt, '2035-01-02T11:20:00.000Z');
  await processNotificationQueue();
  const after = activity.getNotification(notice.id)!;
  assert.equal(after.status, 'sent');
  assert.equal(after.attempts, 1);
  const result = await request(owner, '/api/notifications?popup=1');
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).popups, []);
  assert.equal(activity.listNotifications(other.id).length, 0);
});
