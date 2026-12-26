import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-report-state-');
Object.assign(process.env, { NODE_ENV: 'test', DATA_DIR: root, BACKGROUND_JOBS_ENABLED: 'false' });
const SQL = await initSqlJs();
const old = new SQL.Database();
// A source-aware table without modern CHECK constraints can contain an
// unfamiliar state. Neither the view mapper nor the sender may assume receipt.
old.run(`CREATE TABLE daily_reports (id TEXT PRIMARY KEY, user_id TEXT NOT NULL COLLATE NOCASE, report_date TEXT NOT NULL,
  source TEXT COLLATE NOCASE, delivery_status TEXT COLLATE NOCASE, markdown TEXT COLLATE NOCASE, content_hash TEXT, published_at TEXT, updated_at TEXT,
  email_notification_id TEXT, UNIQUE(user_id, report_date, source, content_hash))`);
const at = '2035-01-02T12:00:00.000Z';
const date = '2035-01-02';
const body = '# Bad state';
old.run(`INSERT INTO daily_reports VALUES ('edition', 'one', ?, 'cloud', 'unobserved', ?, 'canonical', ?, ?, NULL)`,
  [date, body, at, at]);
for (const [id, source, status] of [['two', 'cloud', 'RECEIVED'], ['three', 'CLOUD', 'received'], ['four', 'cloud', 'received'], ['five', 'other', 'received']]) {
  old.run(`INSERT INTO daily_reports VALUES (?, ?, ?, ?, ?, ?, 'canonical', ?, ?, NULL)`,
    [id, id, date, source, status, body, at, at]);
}
fs.writeFileSync(path.join(root, 'activity.db'), old.export());
old.close();
const activity = await import('./activity-store.js');
const db = await import('./db.js');
const { reportEmailDate } = await import('./report-delivery.js');
await db.initDb();
await activity.initActivityDb();

test('an unknown status from a legacy table never grants V2 mail eligibility', () => {
  db.createUser({ id: 'one', email: 'one@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: at, updated_at: at });
  db.upsertReminder({ id: 'pref', user_id: 'one', enabled: 0, hour: 8, minute: 0, report_email_enabled: 1,
    daily_report_delivery_sources: '["cloud"]', created_at: at, updated_at: at });
  const entry = activity.enqueueNotificationDetailed({ userId: 'one', sourceId: 'edition',
    sourceType: 'daily_report', kind: 'daily_report', channel: 'email', body, title: 'fixture',
    dedupeKey: 'daily-report-v2:one:' + date + ':email', maxAttempts: 1, scheduledAt: at }).notification;
  assert.equal(reportEmailDate(entry), null);
  assert.equal(activity.getDailyReportById('edition', 'one')!.deliveryStatus, 'candidate');
  assert.equal(activity.getDailyReport('one', date), null);
  assert.equal(activity.hasReceivedReportSnapshot('one', date, 'cloud', body), false);
});

test('replacing an account never turns an unfamiliar imported report state into receipt', () => {
  const saved = activity.exportUserActivity('one');
  assert.equal((saved.dailyReports[0] as { delivery_status: string }).delivery_status, 'unobserved');
  activity.restoreUserActivity('one', saved, 'replace');
  assert.equal(activity.getDailyReportById('edition', 'one')?.deliveryStatus, 'candidate');
  assert.equal(activity.getDailyReport('one', date), null);
  assert.ok(activity.listNotifications('one').every(row => row.status === 'suppressed'));
});

test('only fully absent fields receive the historic default during account import', () => {
  for (const [i, fields] of [{}, { delivery_status: 'received' }, { delivery_status: 'candidate' },
    { delivery_status: null }, { delivery_status: 'future-state' }, { source: 'unsupported', delivery_status: 'received' },
    { source: null }, { source: 'cloud', delivery_status: 'received' }].entries()) {
    const person = 'import-' + i;
    const restored = activity.restoreUserActivity(person, { dailyReports: [{
      id: person, report_date: date, markdown: body, content_hash: 'fixture', ...fields,
    }] }, 'merge');
    assert.equal(restored.dailyReports, 1);
    const row = activity.getDailyReportById(person, person)!;
    const received = [0, 1, 7].includes(i);
    assert.equal(row.deliveryStatus, received ? 'received' : 'candidate', person);
    assert.equal(Boolean(activity.getDailyReport(person, date)), received);
    assert.equal(row.source, i === 7 ? 'cloud' : 'local');
    assert.equal(activity.listNotifications(person).length, 0);
  }
});

test('receipt, source and immutable content remain exact even on an older insensitive column', () => {
  for (const user of ['two', 'three']) {
    assert.equal(activity.getDailyReport(user, date), null, user);
    assert.equal(activity.hasReceivedReportSnapshot(user, date, 'cloud', body), false, user);
  }
  assert.equal(activity.hasReceivedReportSnapshot('five', date, 'other' as 'cloud', body), false);
  assert.equal(activity.hasReceivedReportSnapshot('FOUR', date, 'cloud', body), false);
  assert.equal(activity.getDailyReportById('four', 'FOUR'), null);
  assert.equal(activity.getDailyReportCandidate('FOUR', date, 'cloud', 'canonical'), null);
  assert.equal(activity.hasReceivedReportSnapshot('four', date, 'cloud', body), true);
  assert.equal(activity.hasReceivedReportSnapshot('four', date, 'cloud', body.toUpperCase()), false);
});
