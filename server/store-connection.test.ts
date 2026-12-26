import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const directory = createTemporaryFixture('orbit-connection-');
process.env.DATA_DIR = directory;
const { openStore, readRows, writeRows } = await import('./database/store-connection.js');
const { withPersistenceTransaction } = await import('./persistence.js');

test('a store handle follows rollback, keeps connection settings and isolates backup copies', async () => {
  const chat = await openStore(join(directory, 'chat.db'));
  const activity = await openStore(join(directory, 'activity.db'));
  chat.run('CREATE TABLE records (id TEXT PRIMARY KEY, body BLOB, label TEXT)');
  activity.run('CREATE TABLE parent (id TEXT PRIMARY KEY); CREATE TABLE child (id TEXT REFERENCES parent(id))');
  chat.persist();
  activity.persist();

  const bytes = new Uint8Array([0, 127, 255]);
  const insert = 'INSERT INTO records VALUES (?, ?, ?)';
  assert.equal(writeRows(chat, insert, ['first', bytes, undefined]), 1);
  assert.equal(writeRows(chat, 'UPDATE records SET label=? WHERE id=?', ['', 'absent']), 0);
  assert.throws(() => withPersistenceTransaction(() => {
    writeRows(chat, insert, ['undo', bytes, '']);
    writeRows(activity, 'INSERT INTO parent VALUES (?)', ['undo']);
    writeRows(chat, insert, ['first', bytes, null]);
  }), /UNIQUE/);
  assert.deepEqual(readRows(chat, 'SELECT * FROM records ORDER BY rowid', []), [{ id: 'first', body: bytes, label: null }]);
  assert.deepEqual(readRows(activity, 'SELECT * FROM parent', []), []);
  assert.throws(() => writeRows(activity, 'INSERT INTO child VALUES (?)', ['undo']), /FOREIGN KEY/);

  const copy = chat.openCopy(chat.export());
  try {
    copy.run('DELETE FROM records');
    assert.deepEqual(readRows(copy, 'SELECT * FROM records', []), []);
  } finally { copy.close(); }
  assert.deepEqual(readRows(chat, 'PRAGMA secure_delete', []), [{ secure_delete: 1 }]);
  assert.deepEqual(readRows(chat, 'PRAGMA journal_mode', []), [{ journal_mode: 'delete' }]);
  assert.deepEqual(readRows(activity, 'PRAGMA foreign_keys', []), [{ foreign_keys: 1 }]);
  writeRows(chat, insert, ['next', bytes, '']);
  const reopened = chat.openCopy(readFileSync(join(directory, 'chat.db')));
  try {
    assert.deepEqual(readRows(reopened, 'SELECT id,label FROM records ORDER BY rowid', []),
      [{ id: 'first', label: null }, { id: 'next', label: '' }]);
  } finally { reopened.close(); }
  chat.close();
  activity.close();
});

test('only an explicit trigger-free no-op may skip persistence', async t => {
  const db = await openStore(join(directory, 'reminder.db'));
  db.run('CREATE TABLE runs (id TEXT PRIMARY KEY)');
  db.persist();
  const save = t.mock.method(db, 'persist');
  assert.equal(writeRows(db, 'DELETE FROM runs WHERE id=?', ['absent'], 'ifChanged'), 0);
  assert.equal(save.mock.callCount(), 0);
  assert.equal(writeRows(db, 'DELETE FROM runs WHERE id=?', ['absent']), 0);
  assert.equal(save.mock.callCount(), 1);
  assert.equal(writeRows(db, 'INSERT INTO runs VALUES (?)', ['first'], 'ifChanged'), 1);
  assert.equal(save.mock.callCount(), 2);
  db.close();
});

test('read errors release the prepared statement', async t => {
  const db = await openStore(join(directory, 'schedule.db'));
  const statement = db.prepare('SELECT ?');
  const free = t.mock.method(statement, 'free');
  t.mock.method(db, 'prepare', () => statement);
  t.mock.method(statement, 'bind', () => { throw new Error('injected bind failure'); });
  assert.throws(() => readRows(db, 'SELECT ?', [1]), /injected bind failure/);
  assert.equal(free.mock.callCount(), 1);
  db.close();
});

test('reopening a store retires the previous handle without releasing the replacement', async () => {
  const file = join(directory, 'chat.db');
  const first = await openStore(file);
  first.run('CREATE TABLE reopen (id INTEGER PRIMARY KEY)');
  first.persist();
  const second = await openStore(file);
  assert.throws(() => writeRows(first, 'INSERT INTO reopen VALUES (?)', [1]), /已关闭/);
  assert.throws(() => first.persist(), /已关闭/);
  first.close();
  assert.equal(writeRows(second, 'INSERT INTO reopen VALUES (?)', [2]), 1);
  const copy = second.openCopy(readFileSync(file));
  try {
    assert.deepEqual(readRows(copy, 'SELECT * FROM reopen', []), [{ id: 2 }]);
  } finally {
    copy.close();
    second.close();
  }
});

test('a closed store is not snapshotted and an active transaction keeps its registrations', async () => {
  const retired = await openStore(join(directory, 'chat.db'));
  const active = await openStore(join(directory, 'activity.db'));
  retired.close();
  active.run('CREATE TABLE active (id INTEGER PRIMARY KEY)');
  active.persist();
  withPersistenceTransaction(() => {
    assert.throws(() => active.close(), /事务/);
    writeRows(active, 'INSERT INTO active VALUES (?)', [1]);
    assert.throws(() => withPersistenceTransaction(() => {
      writeRows(active, 'INSERT INTO active VALUES (?)', [2]);
      throw new Error('injected');
    }), /injected/);
  });
  assert.deepEqual(readRows(active, 'SELECT * FROM active', []), [{ id: 1 }]);
  active.close();
});

test('the connection boundary also rejects nonempty legacy chat WAL sidecars', async () => {
  const file = join(directory, 'chat.db');
  const initial = await openStore(file);
  initial.run('CREATE TABLE wal_guard (id INTEGER PRIMARY KEY)');
  initial.persist();
  initial.close();
  const bytes = readFileSync(file);
  writeFileSync(file + '-wal', 'unmerged', { flag: 'wx' });
  try {
    await assert.rejects(openStore(file), /未合并的 SQLite WAL/);
    assert.deepEqual(readFileSync(file), bytes);
  } finally { unlinkSync(file + '-wal'); }
});
