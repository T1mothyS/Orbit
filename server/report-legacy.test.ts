import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-report-legacy-');
Object.assign(process.env, { NODE_ENV: 'test', APP_ENV: 'development', DATA_DIR: root, BACKGROUND_JOBS_ENABLED: 'false',
  SMTP_HOST: 'smtp.163.com', SMTP_PORT: '465', SMTP_PASS: 'synthetic-only', IMAP_PASS: '' });
delete process.env.SMTP_USER;
const SQL = await initSqlJs();
const old = new SQL.Database();
const at = '2035-01-02T12:00:00.000Z';
const date = '2035-01-02';
const body = '# Legacy report';
const states = ['received', 'candidate', 'unobserved', null, 'RECEIVED'];
old.run(`CREATE TABLE daily_reports (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, report_date TEXT NOT NULL,
  DELIVERY_STATUS TEXT COLLATE NOCASE, markdown TEXT, content_hash TEXT, published_at TEXT, updated_at TEXT,
  email_notification_id TEXT, MEDIA_RECEIPT_JSON TEXT)`);
for (const [i, state] of states.entries()) {
  old.run(`INSERT INTO daily_reports VALUES (?, ?, ?, ?, ?, 'canonical', ?, ?, NULL, ?)`,
    ['edition-' + i, 'account-' + i, date, state, body, at, at, '{"fixture":' + i + '}']);
}
fs.writeFileSync(path.join(root, 'activity.db'), old.export());
old.close();
const db = await import('./db.js');
const activity = await import('./activity-store.js');
const { setEmailTransportForTests } = await import('./email-service.js');
const { processNotificationQueue } = await import('./notification-service.js');
await db.initDb();
await activity.initActivityDb();

test('migrating a legacy table without source never grants an unknown state email eligibility', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(at) });
  const recipients: unknown[] = [];
  setEmailTransportForTests({ async sendMail(message) {
    recipients.push(message.to);
    return { accepted: [message.to] };
  } });
  for (const i of states.keys()) {
    const userId = 'account-' + i;
    db.createUser({ id: userId, email: userId + '@example.invalid', password_hash: 'synthetic', role: 'user',
      disabled: 0, created_at: at, updated_at: at });
    db.upsertReminder({ id: userId, user_id: userId, enabled: 0, hour: 9, minute: 0,
      report_email_enabled: 1, daily_report_delivery_sources: '["local"]', created_at: at, updated_at: at });
    activity.enqueueNotificationDetailed({ userId, sourceType: 'daily_report', sourceId: date,
      kind: 'daily_report', title: 'fixture', body, channel: 'email', scheduledAt: at,
      dedupeKey: 'daily-report:' + userId + ':' + date + ':email', maxAttempts: 1 });
  }
  await processNotificationQueue();
  assert.deepEqual(recipients, ['account-0@example.invalid']);
  for (const i of states.keys()) {
    const userId = 'account-' + i;
    assert.equal(activity.getDailyReportById('edition-' + i, userId)?.deliveryStatus, i === 0 ? 'received' : 'candidate');
    assert.equal(activity.listNotifications(userId)[0].status, i === 0 ? 'sent' : 'suppressed');
  }
});

test('rebuilding the table preserves any existing media audit bytes', () => {
  for (const i of states.keys()) {
    const row = activity.exportUserActivity('account-' + i).dailyReports[0] as { media_receipt_json: string };
    assert.equal(row.media_receipt_json, '{"fixture":' + i + '}');
  }
});
