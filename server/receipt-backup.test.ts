import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-archived-receipt-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', BACKGROUND_JOBS_ENABLED: 'false' });
const SQL = await initSqlJs();
const store = await import('./activity-store.js');
await store.initActivityDb();
const at = new Date().toISOString();
const owner = 'synthetic-owner';

function archived() {
  const disk = new SQL.Database(fs.readFileSync(path.join(root, 'activity.db')));
  try {
    const sql = "SELECT id FROM notification_deliveries WHERE user_id=? AND channel='browser' AND status='sent' AND read_at IS NULL";
    const statement = disk.prepare(sql);
    try {
      statement.bind([owner]);
      assert.equal(statement.step(), false, 'no legacy popup candidates even without an age filter');
    } finally { statement.free(); }
    const pending = disk.prepare("SELECT id FROM notification_deliveries WHERE status IN ('pending', 'failed', 'sending')");
    try { assert.equal(pending.step(), false, 'no legacy worker candidates'); }
    finally { pending.free(); }
  } finally { disk.close(); }
}

test('new exports and current restores protect older readers without manufacturing a read time', () => {
  const item = store.enqueueNotification({ userId: owner, sourceType: 'reminder', sourceId: 'a', kind: 'notice',
    title: 'private', body: 'text', channel: 'browser', scheduledAt: at, dedupeKey: 'legacy' });
  const lease = store.leaseNotification(item.id, owner)!;
  assert.ok(lease && store.finishNotification(lease, 'accepted'));
  assert.equal(store.listBrowserPopups(owner).length, 1);
  for (let round = 0; round < 2; round++) {
    const backup = store.exportUserActivity(owner);
    const saved = backup.notifications[0] as any;
    assert.equal(saved.status, 'suppressed');
    assert.equal(saved.archived_status, 'sent');
    assert.equal(saved.read_at, null);
    store.restoreUserActivity(owner, backup, 'replace');
    archived();
    assert.equal(store.getNotification(item.id, owner)?.status, 'sent');
    assert.equal(store.getNotification(item.id, owner)?.readAt, null);
    assert.equal(store.listNotifications(owner, { status: 'sent', unreadOnly: true }).length, 1);
    assert.equal(store.listBrowserPopups(owner).length, 0);
    assert.equal(store.notificationReceipt(item.id, owner)?.acceptedAt, null);
  }
  assert.ok(store.markNotificationRead(item.id, owner)?.readAt);
  archived();
});

test('legacy files also restore as passive history and never mint live claims from unknown fields', () => {
  const history = [{ number: 1, startedAt: at, endedAt: at, outcome: 'unknown', fingerprint: 'private',
    attemptId: 'private', direct: true, lateAcceptedAt: 'not a timestamp', extra: { marker: 'private' } }];
  const incoming = ['sent', 'pending', 'failed', 'sending', 'suppressed'].map((status, i) => ({
    id: 'legacy-' + i, user_id: 'another', source_type: 'reminder', source_id: 'synthetic', channel: 'browser',
    kind: 'notice', title: 'private', body: 'text', scheduled_at: at, status, attempts: 1, max_attempts: 4,
    next_retry_at: at, created_at: at, updated_at: at, sent_at: i ? null : at, dedupe_key: 'legacy-' + i,
    attempt_log: JSON.stringify(history), attempt_gate: 'retry', retry_requested_at: at,
  }));
  assert.equal(store.restoreUserActivity(owner, { notifications: incoming }, 'replace').notifications, 5);
  archived();
  for (const [i, item] of incoming.entries()) {
    const receipt = store.notificationReceipt(item.id, owner)!;
    assert.equal(store.getNotification(item.id, owner)?.status, i ? 'suppressed' : 'sent');
    assert.equal(receipt.state, 'imported');
    assert.equal(receipt.acceptedAt, null);
    assert.deepEqual(receipt.actions, []);
    assert.equal(receipt.importedHistory?.length, 1);
    assert.equal(receipt.importedHistory?.[0].lateAcceptedAt, null);
    assert.ok(!JSON.stringify(receipt).includes('private'));
    assert.equal(store.notificationReceipt(item.id, 'another'), null);
    assert.equal(store.claimNotification(item.id), false);
    assert.equal(store.retryNotification(item.id, owner, true), null);
  }
});
