import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-activity-expiry-');
process.env.DATA_DIR = root;
const activity = await import('./activity-store.js');
await activity.initActivityDb();

test('idle expiry skips file writes while real expiry survives reopening and failed saves roll back', async t => {
  const past = '2000-01-01T00:00:00.000Z';
  const future = '2099-01-01T00:00:00.000Z';
  for (const [userId, expiresAt] of [['expired', past], ['live', future]]) {
    activity.createAiImport({ userId, expiresAt, sourceType: 'text', inputText: 'fixture', draft: {} });
    activity.createDigestRun({ id: userId, user_id: userId, report_date: '2000-01-01',
      snapshot_json: '{}', manifest_json: '{}', created_at: past, expires_at: expiresAt });
  }
  const fail = t.mock.method(fs, 'renameSync', () => { throw new Error('expiry save failed'); });
  assert.throws(() => activity.expireAiImports(), /expiry save failed/);
  fail.mock.restore();
  const replace = t.mock.method(fs, 'renameSync');
  const sync = t.mock.method(fs, 'fsyncSync');
  assert.equal(activity.expireAiImports(), 1);
  assert.equal(activity.expireDigestSnapshots(), 1);
  assert.equal(replace.mock.callCount(), 2);
  const flushes = sync.mock.callCount();
  for (let minute = 0; minute < 60; minute++) {
    assert.equal(activity.expireAiImports(), 0);
    assert.equal(activity.expireDigestSnapshots(), 0);
  }
  assert.equal(replace.mock.callCount(), 2);
  assert.equal(sync.mock.callCount(), flushes);
  const SQL = await initSqlJs();
  const disk = new SQL.Database(fs.readFileSync(path.join(root, 'activity.db')));
  function rows(sql: string) {
    const statement = disk.prepare(sql);
    const result = [];
    try {
      while (statement.step()) result.push(Object.values(statement.getAsObject()));
      return result;
    } finally { statement.free(); }
  }
  try {
    assert.deepEqual(rows('SELECT user_id, status, input_text FROM ai_imports ORDER BY user_id'),
      [['expired', 'expired', null], ['live', 'draft', 'fixture']]);
    assert.deepEqual(rows('SELECT user_id, snapshot_json FROM digest_v2_runs ORDER BY user_id'),
      [['expired', null], ['live', '{}']]);
  } finally { disk.close(); }
});
