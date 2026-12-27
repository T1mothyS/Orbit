import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { DailyReportSource } from './activity-store.js';

Object.assign(process.env, {
  DATA_DIR: createTemporaryFixture('orbit-report-delivery-'), NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', APP_URL: 'https://example.invalid',
  SMTP_HOST: 'smtp.163.com', SMTP_PORT: '465', SMTP_PASS: 'synthetic-only', IMAP_PASS: '',
  BACKUP_ENCRYPTION_KEY: 'synthetic-only', DIGEST_V2_ENABLED: 'true',
});
delete process.env.SMTP_USER;
delete process.env.DIGEST_PRODUCTION_CONTRACT;
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const activity = await import('./activity-store.js');
const reports = await import('./daily-report-service.js');
const { createDigestSnapshotRun, publishDigestV2 } = await import('./digest-v2-service.js');
const { setDailyReportDeliveryPolicy } = await import('./daily-report-delivery-policy.js');
const { setEmailTransportForTests } = await import('./email-service.js');
const { processNotificationQueue } = await import('./notification-service.js');

const server = api.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = 'http://127.0.0.1:' + address.port;
test.after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

const date = '2035-01-02';
const time = () => new Date().toISOString();
const body = '# Fixture day\n\nSynthetic first edition';
const hash = reports.hashDailyReport;
const autoKey = (userId: string, source: DailyReportSource, text = body) =>
  `daily-report:${userId}:${date}:${source}:content:${hash(text)}:email`;
const v2Key = (userId: string) => `daily-report-v2:${userId}:${date}:email`;

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date + 'T12:00:00.000Z') });
  const request = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => {
    assert.equal(new URL(url).origin, base);
    return request(url, init);
  });
  const account = () => {
    const id = randomUUID();
    return db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic',
      role: 'user', disabled: 0, created_at: time(), updated_at: time() });
  };
  const owner = account(), other = account();
  const userId = owner.id;
  const pref = db.upsertReminder({ id: randomUUID(), user_id: userId, enabled: 0, hour: 9, minute: 0, timezone: 'UTC',
    report_email_enabled: 1, email_enabled: 0, in_app_enabled: 0, browser_enabled: 0, quiet_hours_enabled: 0,
    daily_report_delivery_sources: JSON.stringify(['local', 'cloud']), created_at: time(), updated_at: time() });
  const smtp: { subject: string; html: string; to: string }[] = [];
  setEmailTransportForTests({ async sendMail(options) {
    smtp.push({ subject: String(options.subject), html: String(options.html), to: String(options.to) });
    return { accepted: [options.to] };
  } });
  const send = (path: string, confirm = true, actor = owner) => fetch(base + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + api.signUserToken(actor), 'Content-Type': 'application/json',
      Connection: 'close' }, body: JSON.stringify({ confirm }),
  });
  const get = (id: string) => activity.getNotification(id, userId)!;
  const record = (values: Partial<Parameters<typeof activity.createDailyReport>[0]> = {}) => activity.createDailyReport({
    userId, source: 'cloud' as const, reportDate: date, contentHash: hash(body), markdown: body, ...values,
  });
  const input = () => ({ userId, sourceType: 'daily_report', sourceId: date, channel: 'email' as const,
    title: 'fixture', body, scheduledAt: time(), dedupeKey: autoKey(userId, 'cloud'), kind: 'daily_report', maxAttempts: 1 });
  t.after(() => { for (const id of [userId, other.id]) activity.deleteUserActivity(id); });
  return { owner, userId, other, pref, smtp, send, get, record, input };
}

for (const source of ['local', 'cloud'] as const) {
  for (const revoked of ['mail', 'source'] as const) {
    test('queued ' + source + ' automatic report respects revoked ' + revoked + ' and shows no live queue', async t => {
      const { userId, pref, smtp, get } = setup(t);
      const first = await reports.publishDailyReport(userId, date, body, { source });
      assert.equal(first.emailStatus, 'QUEUED');
      if (revoked === 'mail') db.upsertReminder({ ...pref, report_email_enabled: 0 });
      else setDailyReportDeliveryPolicy(userId, [source === 'local' ? 'cloud' : 'local']);
      const id = first.report.emailNotificationId!;
      const batch = await processNotificationQueue();
      assert.equal(batch.claimed, 0);
      assert.deepEqual(smtp, []);
      assert.equal(get(id).attempts, 0);
      assert.equal(get(id).status, 'suppressed');
      assert.equal(reports.getDailyReportView(userId, date, source)?.emailStatus, 'DISABLED');
      db.upsertReminder(pref);
      const again = await reports.publishDailyReport(userId, date, body, { source });
      assert.equal(again.emailStatus, 'DISABLED');
      assert.equal((await processNotificationQueue()).claimed, 0);
      assert.equal(activity.listNotifications(userId).length, 1);
    });
  }

  test('both owned ' + source + ' snapshots stay frozen across a revision despite ordinary mail being off', async t => {
    const { userId, owner, smtp, get } = setup(t);
    const original = await reports.publishDailyReport(userId, date, body, { source });
    t.mock.timers.tick(1);
    const revised = await reports.publishDailyReport(userId, date, '# Revised copy', { source });
    assert.notEqual(original.report.id, revised.report.id);
    assert.equal((await processNotificationQueue()).sent, 2);
    assert.equal((await processNotificationQueue()).claimed, 0);
    assert.equal(smtp.length, 2);
    assert.ok(smtp[0].html.includes('Synthetic first edition'));
    assert.ok(!smtp[0].html.includes('Revised copy'));
    assert.ok(smtp[1].html.includes('Revised copy'));
    assert.ok(smtp.every(mail => mail.to === owner.email && mail.subject.endsWith(date)));
    for (const view of [original, revised]) assert.equal(get(view.report.emailNotificationId!).status, 'sent');
  });
}

test('manual requests need the owner and confirmation, survive opt-out, and send the originally approved copy', async t => {
  const { userId, other, pref, send, smtp } = setup(t);
  db.upsertReminder({ ...pref, report_email_enabled: 0 });
  await reports.publishDailyReport(userId, date, body, { source: 'local' });
  const path = '/api/daily-reports/' + date + '/send';
  assert.equal((await send(path, false)).status, 400);
  assert.equal((await send(path, true, other)).status, 404);
  assert.equal((await send(path)).status, 202);
  t.mock.timers.tick(1);
  await reports.publishDailyReport(userId, date, '# Later revision', { source: 'local' });
  setDailyReportDeliveryPolicy(userId, []);
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.equal(smtp.length, 1);
  assert.ok(smtp[0].html.includes('Synthetic first edition'));
  assert.ok(!smtp[0].html.includes('Later revision'));
});

test('an explicit retry of the owned report remains a one-time request after automatic opt-out', async t => {
  const { userId, other, pref, send, smtp, get } = setup(t);
  const report = await reports.publishDailyReport(userId, date, body, { source: 'local' });
  const id = report.report.emailNotificationId!;
  assert.ok(activity.claimNotification(id));
  activity.markNotificationFailed(id, 'definite refusal');
  db.upsertReminder({ ...pref, report_email_enabled: 0, daily_report_delivery_sources: '[]' });
  const path = '/api/notifications/' + id + '/retry';
  assert.equal((await send(path, false)).status, 400);
  assert.equal((await send(path, true, other)).status, 404);
  assert.equal((await processNotificationQueue()).claimed, 0);
  assert.equal((await send(path)).status, 200);
  assert.equal((await send(path)).status, 404);
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.equal((await processNotificationQueue()).sent, 0);
  assert.equal(get(id).status, 'sent');
  assert.equal(smtp.length, 1);
});

for (const changed of ['none', 'mail', 'source'] as const) {
  test('v2 uses the owned edition date and current cloud consent, ' + changed, async t => {
    const { userId, pref, input, record, get, smtp } = setup(t);
    // V2 hashes its canonical digest, which differs from the serialized publication.
    const edition = record({ contentHash: hash('canonical source') });
    const notice = activity.enqueueNotificationDetailed({ ...input(), sourceId: edition.id, dedupeKey: v2Key(userId) }).notification;
    activity.attachDailyReportNotification(edition.id, userId, notice.id);
    if (changed === 'source') setDailyReportDeliveryPolicy(userId, ['local']);
    if (changed === 'mail') db.upsertReminder({ ...pref, report_email_enabled: 0 });
    await processNotificationQueue();
    if (changed !== 'none') {
      assert.deepEqual(smtp, []);
      assert.equal(get(notice.id).status, 'suppressed');
      assert.equal(get(notice.id).attempts, 0);
      assert.equal(reports.getDailyReportView(userId, date, 'cloud')?.emailStatus, 'DISABLED');
      return;
    }
    assert.equal(smtp.length, 1);
    assert.equal(smtp[0].subject, '个人情报日报 · ' + date);
    assert.ok(smtp[0].html.includes('/reports/' + date));
    assert.ok(!smtp[0].html.includes(edition.id));
    assert.equal(get(notice.id).sourceId, edition.id);
    assert.equal(get(notice.id).status, 'sent');
  });
}

for (const kind of ['foreign owner', 'candidate', 'other source', 'wrong body', 'wrong hash', 'wrong date',
  'unknown key', 'wrong channel', 'wrong kind', 'manual prefix only', 'wrong owner key', 'wrong family'] as const) {
  test('ordinary report requires exact owned received snapshot, ' + kind, async t => {
    const { other, userId, input, record, get, smtp, pref } = setup(t);
    db.upsertReminder({ ...pref, browser_enabled: 1, email_enabled: 1 });
    record({ ...(kind === 'candidate' ? { deliveryStatus: 'candidate' } : {}),
      ...(kind === 'foreign owner' ? { userId: other.id } : {}),
      ...(kind === 'other source' ? { source: 'local' } : {}) });
    const draft = input();
    const item = activity.enqueueNotificationDetailed({ ...draft,
      ...(kind === 'wrong body' ? { body: body + ' (tampered)' } : {}),
      ...(kind === 'wrong hash' ? { dedupeKey: autoKey(userId, 'cloud', 'other') } : {}),
      ...(kind === 'wrong date' ? { sourceId: '2035-01-03' } : {}),
      ...(kind === 'unknown key' ? { dedupeKey: 'invalid-automatic' } : {}),
      ...(kind === 'wrong channel' ? { channel: 'browser' as const } : {}),
      ...(kind === 'wrong kind' ? { kind: 'system' } : {}),
      ...(kind === 'manual prefix only' ? { dedupeKey: `daily-report:${userId}:${date}:cloud:manual::email` } : {}),
      ...(kind === 'wrong owner key' ? { dedupeKey: autoKey(other.id, 'cloud') } : {}),
      ...(kind === 'wrong family' ? { sourceType: 'activity_report' } : {}) }).notification;
    assert.equal((await processNotificationQueue()).claimed, 0);
    assert.deepEqual(smtp, []);
    assert.equal(get(item.id).status, 'suppressed');
    assert.equal(get(item.id).attempts, 0);
  });
}

for (const mismatch of ['candidate', 'owner', 'source', 'date', 'body', 'key'] as const) {
  test('v2 delivery identity rejects mismatched ' + mismatch, async t => {
    const { userId, other, input, record, get, smtp } = setup(t);
    const row = record({
      userId: mismatch === 'owner' ? other.id : userId,
      source: mismatch === 'source' ? 'local' : 'cloud',
      reportDate: mismatch === 'date' ? '2035-01-01' : date,
      deliveryStatus: mismatch === 'candidate' ? 'candidate' : 'received',
    });
    const event = activity.enqueueNotificationDetailed({ ...input(), sourceId: row.id,
      body: mismatch === 'body' ? 'changed' : body, dedupeKey: mismatch === 'key' ? v2Key(other.id) : v2Key(userId) }).notification;
    assert.equal((await processNotificationQueue()).claimed, 0);
    assert.deepEqual(smtp, []);
    assert.equal(get(event.id).status, 'suppressed');
    assert.equal(activity.getDailyReportById(row.id, ''), null);
  });
}

test('local report keys from before source selection still require the exact received text', async t => {
  const { userId, input, record, get, smtp } = setup(t);
  record({ source: 'local' });
  const prefix = `daily-report:${userId}:${date}:`;
  const good = ['email', 'content:' + hash(body) + ':email', 'manual:' + randomUUID() + ':email'].map(tail =>
    activity.enqueueNotificationDetailed({ ...input(), dedupeKey: prefix + tail }).notification);
  const bad = activity.enqueueNotificationDetailed({ ...input(), body: 'different',
    dedupeKey: prefix + 'manual:' + randomUUID() + ':email' }).notification;
  const totals = await processNotificationQueue();
  assert.equal(totals.sent, 3);
  assert.equal(get(bad.id).status, 'suppressed');
  assert.ok(good.every(n => get(n.id).status === 'sent'));
  assert.ok(smtp.every(mail => mail.html.includes('Synthetic first edition')));
});

test('after the first asynchronous transport, the next report rechecks its own permission', async t => {
  const { userId, pref, get } = setup(t);
  const first = await reports.publishDailyReport(userId, date, body, { source: 'local' });
  t.mock.timers.tick(1);
  const later = await reports.publishDailyReport(userId, date, '# Revised', { source: 'cloud' });
  let submissions = 0;
  setEmailTransportForTests({ async sendMail(options) {
    submissions++;
    await Promise.resolve();
    db.upsertReminder({ ...pref, report_email_enabled: 0 });
    return { accepted: [options.to] };
  } });
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.equal(submissions, 1);
  assert.equal(get(first.report.emailNotificationId!).status, 'sent');
  assert.equal(get(later.report.emailNotificationId!).status, 'suppressed');
});

test('confirmed manual report still obeys quiet hours and account revocation', async t => {
  const { userId, pref, send, smtp, get } = setup(t);
  db.upsertReminder({ ...pref, report_email_enabled: 0, quiet_hours_enabled: 1, quiet_start: '11:00', quiet_end: '13:00' });
  await reports.publishDailyReport(userId, date, body, { source: 'local' });
  const response = await send('/api/daily-reports/' + date + '/send');
  assert.equal(response.status, 202);
  const { notificationId } = await response.json();
  assert.equal((await processNotificationQueue()).claimed, 0);
  assert.equal(get(notificationId).status, 'pending');
  db.updateUserDisabled(userId, 1);
  t.mock.timers.tick(3_600_000);
  assert.equal((await processNotificationQueue()).claimed, 0);
  assert.equal(get(notificationId).status, 'suppressed');
  assert.deepEqual(smtp, []);
});

for (const disabled of [false, true]) {
  test('a published V2 edition reports the actual queue state on replay, opted out=' + disabled, async t => {
    const { userId, pref, smtp } = setup(t);
    process.env.DIGEST_PRODUCTION_CONTRACT = 'daily-digest.v2';
    t.after(() => { delete process.env.DIGEST_PRODUCTION_CONTRACT; });
    const digest = { schema_version: 'daily-digest.v2', date, title: '本期合成日报', executive_signals: [],
      calendar: [{ input_id: 'c1', text: '合成预约' }], mail: [], market: [], macro: [],
      stories: [], watchlist: [], what_matters_next: [], evidence: [], media: [] };
    const run = createDigestSnapshotRun(userId, { date, timezone: 'UTC', cutoff: time(), contextVersion: 1,
      calendar: { status: 'complete', items: [{ id: 'c1', title: '合成预约', detail: '' }] },
      mail: { status: 'failed', items: [] }, watchlist: { status: 'complete', items: [] } });
    const publish = () => publishDigestV2(userId, run.runId, digest, 'production');
    const first = await publish();
    assert.equal(first.emailStatus, 'QUEUED');
    const row = activity.getDailyReport(userId, date, 'cloud')!;
    const notice = activity.getNotification(row.emailNotificationId!, userId)!;
    assert.equal(notice.sourceId, row.id);
    assert.notEqual(row.contentHash, hash(notice.body));
    if (disabled) db.upsertReminder({ ...pref, report_email_enabled: 0 });
    await processNotificationQueue();
    assert.equal(smtp.length, disabled ? 0 : 1);
    if (!disabled) {
      assert.equal(smtp[0].subject, '个人情报日报 · ' + date);
      assert.ok(smtp[0].html.includes('合成预约'));
    }
    db.upsertReminder(pref);
    const repeated = await publish();
    assert.equal(repeated.emailStatus, disabled ? 'DISABLED' : 'SMTP_ACCEPTED');
    assert.equal(activity.listNotifications(userId).length, 1);
    assert.equal((await processNotificationQueue()).claimed, 0);
  });
}

test('old no-source manual keys require an owned Local copy even when automatic mail is off', async t => {
  const { userId, pref, record, input, smtp } = setup(t);
  db.upsertReminder({ ...pref, report_email_enabled: 0, daily_report_delivery_sources: '[]' });
  record({ source: 'local' });
  const prefix = `daily-report:${userId}:${date}:`;
  const add = (key: string) => activity.enqueueNotificationDetailed({ ...input(), dedupeKey: prefix + key }).notification;
  const automatic = add('content:' + hash(body) + ':email');
  const manual = add('manual:' + randomUUID() + ':email');
  const cloud = add('cloud:manual:' + randomUUID() + ':email');
  const batch = await processNotificationQueue();
  assert.equal(batch.sent, 1);
  assert.equal(smtp.length, 1);
  assert.equal(activity.getNotification(automatic.id)?.status, 'suppressed');
  assert.equal(activity.getNotification(manual.id)?.status, 'sent');
  assert.equal(activity.getNotification(cloud.id)?.status, 'suppressed');
});

for (const family of ['manual', 'automatic', 'dot_daily']) {
  const name = family === 'dot_daily' ? 'Dot reservations cannot be retried even with confirmation'
    : 'the store also requires explicit confirmation to retry ' + family + ' report mail';
  test(name, async t => {
    const { userId, other, input, record, get, send, smtp } = setup(t);
    record();
    const entry = activity.enqueueNotificationDetailed({ ...input(),
      ...(family === 'manual' ? { dedupeKey: `daily-report:${userId}:${date}:cloud:manual:${randomUUID()}:email` } : {}),
      ...(family === 'dot_daily' ? { sourceType: 'dot_daily', dedupeKey: v2Key(userId) } : {}) }).notification;
    assert.ok(activity.claimNotification(entry.id));
    activity.markNotificationFailed(entry.id, 'definite refusal');
    const failed = get(entry.id);
    assert.equal(activity.retryNotification(entry.id, userId), null);
    assert.equal(activity.retryNotification(entry.id, other.id, true), null);
    assert.deepEqual(get(entry.id), failed);
    if (family === 'dot_daily') {
      assert.equal(activity.retryNotification(entry.id, userId, true), null);
      const path = '/api/notifications/' + entry.id + '/retry';
      assert.equal((await send(path, true, other)).status, 404);
      assert.equal((await send(path, false)).status, 409);
      assert.equal((await send(path, true)).status, 409);
      assert.deepEqual(get(entry.id), failed);
      assert.equal((await processNotificationQueue()).claimed, 0);
      assert.equal(smtp.length, 0);
    } else {
      assert.equal(activity.retryNotification(entry.id, userId, true)?.status, 'pending');
    }
    assert.equal(activity.isConfirmedReportRetry(entry.id, userId), family !== 'dot_daily');
  });
}
