import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-old-notification-clock-');
Object.assign(process.env, { NODE_ENV: 'test', DATA_DIR: root, BACKGROUND_JOBS_ENABLED: 'false' });
const SQL = await initSqlJs();
const legacy = new SQL.Database();
legacy.run(`CREATE TABLE notification_deliveries (
  id TEXT PRIMARY KEY, user_id TEXT, source_type TEXT, source_id TEXT, instance_id TEXT, channel TEXT,
  kind TEXT, title TEXT, body TEXT, scheduled_at TEXT, status TEXT, attempts INTEGER, max_attempts INTEGER,
  next_retry_at TEXT, last_error TEXT, sent_at TEXT, read_at TEXT, dedupe_key TEXT UNIQUE,
  created_at TEXT, updated_at TEXT, weekly_insights TEXT)`);
const at = '2035-01-02T12:00:00.000Z';
const before = '2035-01-02T11:59:59.999Z';
function seed(id: string, scheduled: string, status = 'pending', retry: string | null = null) {
  legacy.run(`INSERT INTO notification_deliveries VALUES
     (?, 'one', 'schedule', ?, NULL, 'browser', 'ordinary', 'fixture', 'synthetic', ?, ?, ?, 4, ?, NULL, ?, NULL, ?, ?, ?, NULL)`,
    [id, id, scheduled, status, status === 'pending' ? 0 : 1, retry, status === 'sent' ? at : null, id, at, at]);
}
seed('exact', '2035-01-02T20:00:00+08:00');
seed('later', '2035-01-02T09:00:00-05:00');
seed('earlier', '2035-01-02T20:59:59.999+09:00');
seed('compact-exact', '2035-01-02T20:00:00+0800');
seed('compact-retry', before, 'failed', '2035-01-02T07:00:00.001-0500');
seed('compact-popup', '2035-01-02T19:50:00+0800', 'sent');
seed('invalid', '0000-not-a-time');
seed('retry', before, 'failed', '2035-01-02T07:00:00.001-05:00');
seed('readable', '2035-01-02T19:55:00+08:00', 'sent');
seed('edge', '2035-01-02T06:45:00-05:00', 'sent');
seed('expired', '2035-01-02T06:44:59.999-05:00', 'sent');
seed('not-yet', '2035-01-02T07:00:00.001-05:00', 'sent');
fs.writeFileSync(path.join(root, 'activity.db'), legacy.export());
legacy.close();
const activity = await import('./activity-store.js');
await activity.initActivityDb();

test('legacy popup limits use instants without changing recorded schedule text or read receipts', () => {
  const popups = activity.listBrowserPopups('one', new Date(at));
  assert.deepEqual(popups.map(x => x.id), ['readable', 'compact-popup', 'edge']);
  assert.deepEqual(activity.listBrowserPopups('other', new Date(at)), []);
  assert.ok(activity.listNotifications('one').every(x => x.readAt === null));
  const disk = new SQL.Database(activity.exportActivityDb());
  const stored = disk.prepare("SELECT scheduled_at FROM notification_deliveries WHERE id='readable'");
  try {
    assert.ok(stored.step());
    assert.equal(stored.getAsObject().scheduled_at, '2035-01-02T19:55:00+08:00');
  } finally { stored.free(); disk.close(); }
});

test('legacy offsets respect the exact same scan, backoff and claim boundaries', () => {
  assert.deepEqual(activity.listDueNotifications(at).map(item => item.id), ['earlier', 'exact', 'compact-exact']);
  assert.equal(activity.claimNotification('later', at), false);
  assert.equal(activity.claimNotification('invalid', at), false);
  assert.equal(activity.claimNotification('exact', before), false);
  assert.equal(activity.isCurrentDueNotification(activity.getNotification('exact')!, at), true);
  assert.equal(activity.claimNotification('exact', at), true);
  assert.equal(activity.claimNotification('compact-exact', at), true);
  assert.equal(activity.claimNotification('compact-retry', at), false);
  assert.equal(activity.claimNotification('compact-retry', '2035-01-02T12:00:00.001Z'), true);
  assert.equal(activity.claimNotification('retry', at), false);
  assert.equal(activity.claimNotification('retry', '2035-01-02T12:00:00.001Z'), true);
  assert.equal(activity.claimNotification('later', '2035-01-02T14:00:00.000Z'), true);
});
