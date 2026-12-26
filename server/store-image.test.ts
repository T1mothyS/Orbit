import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const { openStore, readRows, writeRows } = await import('./database/store-connection.js');
const { withPersistenceTransaction } = await import('./persistence.js');

async function fixture(t: TestContext, name = 'chat.db') {
  const root = createTemporaryFixture('orbit-store-image-');
  process.env.DATA_DIR = root;
  const file = path.join(root, name);
  const db = await openStore(file);
  t.after(() => db.close());
  db.run('CREATE TABLE records (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
  writeRows(db, 'INSERT INTO records VALUES (1, ?)', ['original']);
  return { db, file };
}

const values = (db: Parameters<typeof readRows>[0]) =>
  readRows<{ body: string }>(db, 'SELECT body FROM records ORDER BY id', []).map(row => row.body);
const same = (left: Uint8Array, right: Uint8Array) => Buffer.from(left).equals(right);

for (const input of ['buffer', 'typed', 'offset'] as const) {
  test('a writable copy owns its input pages: ' + input, async t => {
    const { db, file } = await fixture(t);
    const original = fs.readFileSync(file);
    const backing = Buffer.concat([Buffer.alloc(8, 0x41), original, Buffer.alloc(8, 0x42)]);
    const prior = Buffer.from(backing);
    const bytes = input === 'offset' ? backing.subarray(8, -8) :
      input === 'typed' ? Uint8Array.from(original) : Buffer.from(original);
    const copy = db.openCopy(bytes);
    const sibling = db.openCopy(bytes);
    try {
      copy.run("UPDATE records SET body='modified'");
      assert.deepEqual(values(copy), ['modified']);
      assert.ok(same(bytes, original), 'UPDATE must not change any input byte');
      copy.run('PRAGMA secure_delete=ON; DELETE FROM records; VACUUM');
      assert.deepEqual(values(copy), []);
      assert.deepEqual(values(sibling), ['original']);
      assert.ok(same(bytes, original), 'sanitizing a copy must not edit its input image');
      assert.ok(same(backing, prior));
      assert.deepEqual(values(db), ['original']);
      assert.ok(same(fs.readFileSync(file), original));
    } finally { sibling.close(); copy.close(); }
  });
}

test('later edits to input memory cannot alter the copy already opened from it', async t => {
  const { db, file } = await fixture(t);
  const bytes = fs.readFileSync(file);
  const offset = bytes.indexOf(Buffer.from('original'));
  assert.ok(offset > 0);
  const copy = db.openCopy(bytes);
  try {
    bytes.write('overlaid', offset);
    assert.deepEqual(values(copy), ['original']);
    assert.deepEqual(values(db), ['original']);
  } finally { copy.close(); }
});

for (const name of ['chat.db', 'activity.db', 'schedule.db', 'reminder.db']) {
  test('successive failed single writes reuse the last durable ' + name + ' image', async t => {
    const { db, file } = await fixture(t, name);
    const before = fs.readFileSync(file);
    const rename = fs.renameSync;
    let failures = 0;
    try {
      fs.renameSync = (from, to) => {
        if (String(to) === file) { failures++; throw new Error('fixture storage failure'); }
        rename(from, to);
      };
      for (let i = 1; i <= 3; i++) {
        assert.throws(() => writeRows(db, 'UPDATE records SET body=? WHERE id=1', ['changed' + i]), /fixture storage failure/);
        assert.equal(failures, i);
        assert.ok(same(before, fs.readFileSync(file)));
        assert.deepEqual(values(db), ['original'], 'rolled-back memory after failure ' + i);
      }
    } finally { fs.renameSync = rename; }
    withPersistenceTransaction(() => writeRows(db, 'INSERT INTO records VALUES (2, ?)', ['next']));
    const reopened = db.openCopy(fs.readFileSync(file));
    try { assert.deepEqual(values(reopened), ['original', 'next']); } finally { reopened.close(); }
  });
}

test('backup transforms can share an input image without editing each other or their source', async t => {
  const root = createTemporaryFixture('orbit-image-transform-');
  process.env.DATA_DIR = root;
  const conn = await import('./database/connection.js');
  const SQL = await initSqlJs();
  await conn.initDb();
  conn.run("INSERT INTO android_push_preferences (user_id, enabled) VALUES ('fixture-mobile', 1)");
  conn.run(`INSERT INTO operation_results (user_id,scope,operation_id,result,created_at,input_digest)
            VALUES ('fixture', 'restore', 'operation', '{}', '2026-01-01', 'before')`);
  const original = conn.exportChatDb();
  const file = path.join(root, 'chat.db');
  const durable = fs.readFileSync(file);

  function inspect(image: Buffer) {
    const db = new SQL.Database(Uint8Array.from(image));
    try {
      assert.deepEqual(readRows(db, 'PRAGMA quick_check', []), [{ quick_check: 'ok' }]);
      const mobile = readRows(db, 'SELECT user_id FROM android_push_preferences', []);
      const receipts = readRows(db, 'SELECT input_digest FROM operation_results', []);
      return { mobile, receipts };
    } finally { db.close(); }
  }
  const mobile = [{ user_id: 'fixture-mobile' }];
  const receipts = [{ input_digest: 'before' }];
  assert.deepEqual(inspect(original), { mobile, receipts });

  await t.test('sanitizing push state strips only the returned backup', () => {
    const bytes = Buffer.from(original);
    const sanitized = conn.sanitizeAndroidPushBackup(bytes);
    assert.deepEqual(inspect(sanitized), { mobile: [], receipts });
    assert.ok(!sanitized.includes('fixture-mobile'));
    assert.ok(same(bytes, original), 'sanitization changed caller bytes');
  });
  await t.test('writing a restore receipt changes only the returned image', () => {
    const bytes = Buffer.from(original);
    const stamped = conn.writeRestoredOperationReceipt(bytes, 'fixture', 'restore', 'operation', 'after');
    assert.deepEqual(inspect(stamped), { mobile, receipts: [{ input_digest: 'after' }] });
    assert.ok(same(bytes, original), 'receipt changed caller bytes');
  });
  assert.deepEqual(inspect(conn.exportChatDb()), { mobile, receipts });
  assert.ok(same(fs.readFileSync(file), durable));
});
