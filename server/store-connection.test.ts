import assert from 'node:assert/strict';
import { readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

let directory: string;
test.beforeEach(() => {
  directory = createTemporaryFixture('orbit-connection-');
  process.env.DATA_DIR = directory;
});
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

test('a prepared statement cannot escape its transaction or expose a raw engine handle', async () => {
  const file = join(directory, 'schedule.db');
  const db = await openStore(file);
  db.run('CREATE TABLE scheduled (id INTEGER PRIMARY KEY)');
  db.persist();
  let child!: Promise<boolean>;
  const escaped = withPersistenceTransaction(() => {
    const statement = db.prepare('INSERT INTO scheduled VALUES (1)');
    child = Promise.resolve().then(() => statement.step());
    return statement;
  });
  try {
    await assert.rejects(child, /异步回调/);
    assert.throws(() => escaped.step(), /异步回调/);
    assert.throws(() => escaped.bind([]), /异步回调/);
    assert.throws(() => escaped.getAsObject(), /异步回调/);
    assert.equal('run' in escaped, false);
    assert.equal('db' in escaped, false);
  } finally { escaped.free(); }
  writeRows(db, 'INSERT INTO scheduled VALUES (?)', [2]);
  const copy = db.openCopy(readFileSync(file));
  try { assert.deepEqual(readRows(copy, 'SELECT * FROM scheduled', []), [{ id: 2 }]); }
  finally { copy.close(); db.close(); }
});

test('reopening a store retires the previous handle without releasing the replacement', async () => {
  const file = join(directory, 'chat.db');
  const first = await openStore(file);
  first.run('CREATE TABLE reopen (id INTEGER PRIMARY KEY)');
  first.persist();
  const second = await openStore(file);
  assert.throws(() => writeRows(first, 'INSERT INTO reopen VALUES (?)', [1]), /已关闭/);
  assert.throws(() => first.persist(), /已关闭/);
  assert.throws(() => first.prepare('SELECT 1'), /已关闭/);
  assert.throws(() => first.export(), /已关闭/);
  assert.throws(() => first.getRowsModified(), /已关闭/);
  assert.throws(() => first.openCopy(second.export()), /已关闭/);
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

test('a failed replacement leaves the prior handle registered and writable', async t => {
  const file = join(directory, 'chat.db');
  const old = await openStore(file);
  old.run('CREATE TABLE safe_reopen (id INTEGER PRIMARY KEY)');
  old.persist();
  const { default: initSqlJs } = await import('sql.js');
  const { Database } = await initSqlJs();
  const run = Database.prototype.run;
  const fault = t.mock.method(Database.prototype, 'run', function(this: typeof old, sql: string, params?: unknown[]) {
    if (/PRAGMA journal_mode/i.test(sql)) throw new Error('injected journal mode failure');
    return run.call(this, sql, params);
  });
  try {
    await assert.rejects(openStore(file), /injected journal mode failure/);
  } finally { fault.mock.restore(); }
  withPersistenceTransaction(() => writeRows(old, 'INSERT INTO safe_reopen VALUES (?)', [1]));
  const copy = old.openCopy(readFileSync(file));
  try {
    assert.deepEqual(readRows(copy, 'SELECT * FROM safe_reopen', []), [{ id: 1 }]);
  } finally {
    copy.close();
    old.close();
  }
});

test('an invalid candidate and a concurrent opener cannot displace a working store', async () => {
  const file = join(directory, 'chat.db');
  const opening = openStore(file);
  await assert.rejects(openStore(file), /正在打开/);
  const current = await opening;
  current.run('CREATE TABLE original (id INTEGER PRIMARY KEY)');
  current.persist();
  const original = readFileSync(file);
  try {
    writeFileSync(file, Buffer.alloc(4096, 47));
    await assert.rejects(openStore(file), /not a database/);
    assert.deepEqual(readRows(current, 'SELECT * FROM original', []), []);
    assert.deepEqual(readFileSync(file), Buffer.alloc(4096, 47));
    writeFileSync(file, original);
    withPersistenceTransaction(() => writeRows(current, 'INSERT INTO original VALUES (?)', [1]));
  } finally { current.close(); }
});

test('directory aliases share a registration and an active transaction cannot initiate replacement', async () => {
  const file = join(directory, 'schedule.db');
  const first = await openStore(file);
  first.run('CREATE TABLE shared (id INTEGER PRIMARY KEY)');
  first.persist();
  const alias = join(createTemporaryFixture('orbit-store-alias-'), 'alias');
  symlinkSync(directory, alias, 'junction');
  const current = await openStore(join(alias, 'schedule.db'));
  assert.throws(() => first.export(), /已关闭/);
  let pending: Promise<unknown> | undefined;
  withPersistenceTransaction(() => {
    pending = assert.rejects(openStore(file), /事务/);
    writeRows(current, 'INSERT INTO shared VALUES (?)', [1]);
  });
  await pending;
  const copy = current.openCopy(readFileSync(file));
  try {
    assert.deepEqual(readRows(copy, 'SELECT * FROM shared', []), [{ id: 1 }]);
  } finally {
    copy.close();
    current.close();
  }
});

test('a closed registration is removed even when the underlying close throws', async t => {
  const { default: initSqlJs } = await import('sql.js');
  const { Database } = await initSqlJs();
  const p = join(directory, 'reminder.db');
  const active = await openStore(join(directory, 'activity.db'));
  active.run('CREATE TABLE remaining (id INTEGER PRIMARY KEY)');
  active.persist();
  const close = Database.prototype.close;
  for (const replacing of [false, true]) {
    const target = await openStore(p);
    const fault = t.mock.method(Database.prototype, 'close', function(this: typeof active) {
      close.call(this);
      throw new Error('injected close failure');
    }, { times: 1 });
    try {
      if (replacing) await assert.rejects(openStore(p), /injected close failure/);
      else assert.throws(() => target.close(), /injected close failure/);
    } finally { fault.mock.restore(); }
    target.close();
    assert.throws(() => target.export(), /已关闭/);
    withPersistenceTransaction(() => writeRows(active, 'INSERT INTO remaining VALUES (?)', [Number(replacing)]));
  }
  assert.deepEqual(readRows(active, 'SELECT id FROM remaining ORDER BY id', []), [{ id: 0 }, { id: 1 }]);
  active.close();
});

test('a failed rollback invalidates the handle and blocks database access until recovery', async t => {
  const { default: initSqlJs } = await import('sql.js');
  const { Database } = await initSqlJs();
  const { assertPersistenceReady, DurabilityUnknown, recoverPersistence } = await import('./persistence.js');
  const file = join(directory, 'chat.db');
  const target = await openStore(file);
  target.run('CREATE TABLE recovered (id INTEGER PRIMARY KEY)');
  target.persist();
  const original = Database.prototype.run;
  assert.throws(() => withPersistenceTransaction(() => {
    writeRows(target, 'INSERT INTO recovered VALUES (?)', [1]);
    t.mock.method(Database.prototype, 'run', function(this: typeof target, sql: string, params?: unknown[]) {
      if (/PRAGMA journal_mode/i.test(sql)) throw new Error('injected restore failure');
      return original.call(this, sql, params);
    });
    throw new Error('force rollback');
  }), DurabilityUnknown);
  t.mock.restoreAll();
  assert.throws(assertPersistenceReady, DurabilityUnknown);
  assert.throws(() => target.export(), /已关闭/);
  target.close();
  recoverPersistence(directory);
  const recovered = await openStore(file);
  assert.deepEqual(readRows(recovered, 'SELECT * FROM recovered', []), []);
  recovered.close();
});

test('a WAL-mode header is normalized without persisting chat on unrelated commits or rollback', async () => {
  const { default: initSqlJs } = await import('sql.js');
  const file = join(directory, 'chat.db');
  const sample = new (await initSqlJs()).Database();
  sample.run('CREATE TABLE sample (id INTEGER PRIMARY KEY); INSERT INTO sample VALUES(1); PRAGMA journal_mode=WAL');
  writeFileSync(file, sample.export());
  sample.close();
  const original = readFileSync(file);
  assert.deepEqual(Array.from(original.subarray(18, 20)), [2, 2]);
  const chat = await openStore(file);
  const activity = await openStore(join(directory, 'activity.db'));
  activity.run('CREATE TABLE other (id INTEGER PRIMARY KEY)');
  activity.persist();
  withPersistenceTransaction(() => writeRows(activity, 'INSERT INTO other VALUES (?)', [1]));
  assert.deepEqual(readFileSync(file), original);
  assert.throws(() => withPersistenceTransaction(() => {
    writeRows(chat, 'INSERT INTO sample VALUES (?)', [2]);
    throw new Error('force rollback');
  }), /force rollback/);
  assert.deepEqual(readFileSync(file), original);
  assert.deepEqual(readRows(chat, 'PRAGMA journal_mode', []), [{ journal_mode: 'delete' }]);
  assert.deepEqual(readRows(chat, 'SELECT * FROM sample', []), [{ id: 1 }]);
  withPersistenceTransaction(() => writeRows(chat, 'INSERT INTO sample VALUES (?)', [3]));
  assert.deepEqual(Array.from(readFileSync(file).subarray(18, 20)), [1, 1]);
  chat.close();
  activity.close();
});

test('an empty or corrupt data page cannot replace an already initialized store', async () => {
  const file = join(directory, 'chat.db');
  const original = await openStore(file);
  original.run('CREATE TABLE guarded (id INTEGER PRIMARY KEY); INSERT INTO guarded VALUES (1)');
  original.persist();
  const valid = readFileSync(file);
  const corrupt = Buffer.from(valid);
  const [{ rootpage }] = readRows<{ rootpage: number }>(original, "SELECT rootpage FROM sqlite_schema WHERE name = 'guarded'", []);
  const [{ page_size }] = readRows<{ page_size: number }>(original, 'PRAGMA page_size', []);
  corrupt[(rootpage - 1) * page_size] = 0;
  for (const bytes of [corrupt, Buffer.alloc(0)]) {
    writeFileSync(file, bytes);
    await assert.rejects(openStore(file), /完整性|malformed|empty/);
    assert.deepEqual(readFileSync(file), bytes);
    assert.deepEqual(readRows(original, 'SELECT * FROM guarded', []), [{ id: 1 }]);
  }
  writeFileSync(file, valid);
  withPersistenceTransaction(() => writeRows(original, 'INSERT INTO guarded VALUES (?)', [2]));
  original.close();
});

for (const [store, setting, transaction] of [
  ['activity', 'foreign_keys', true], ['chat', 'secure_delete', false],
  ['chat', 'journal_mode', true], ['reminder', 'export', false],
] as const) {
  test(`an installed ${store} snapshot failure at ${setting} stops access until recovery`, async t => {
    const { default: initSqlJs } = await import('sql.js');
    const { Database } = await initSqlJs();
    const { assertPersistenceReady, DurabilityUnknown, recoverPersistence } = await import('./persistence.js');
    const file = join(directory, store + '.db');
    const active = await openStore(file);
    active.run('CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (id INTEGER REFERENCES parent(id))');
    active.persist();
    const before = readFileSync(file);
    const run = Database.prototype.run;
    if (setting === 'export') {
      t.mock.method(Database.prototype, 'export', () => { throw new Error('injected export failure'); });
    } else {
      t.mock.method(Database.prototype, 'run', function(this: typeof active, sql: string, params?: unknown[]) {
        if (sql.includes(setting)) throw new Error('injected reset failure');
        return run.call(this, sql, params);
      });
    }
    let invoked = false;
    try {
      const snapshot = () => transaction ? withPersistenceTransaction(() => { invoked = true; }) : active.export();
      assert.throws(snapshot, DurabilityUnknown);
    } finally { t.mock.restoreAll(); }
    assert.equal(invoked, false);
    assert.throws(assertPersistenceReady, DurabilityUnknown);
    assert.throws(() => writeRows(active, 'INSERT INTO child VALUES (?)', [1]), DurabilityUnknown);
    assert.throws(() => active.run('INSERT INTO child VALUES (1)'), /已关闭/);
    assert.deepEqual(readFileSync(file), before);
    active.close();
    recoverPersistence(directory);
    const replacement = await openStore(file);
    assert.deepEqual(readRows(replacement, 'SELECT * FROM child', []), []);
    if (store === 'activity') assert.throws(() => writeRows(replacement, 'INSERT INTO child VALUES (?)', [1]), /FOREIGN KEY/);
    if (store === 'chat') assert.deepEqual(readRows(replacement, 'PRAGMA secure_delete', []), [{ secure_delete: 1 }]);
    replacement.close();
  });
}

test('exclusive startup and maintenance may initialize stores, unadmitted callers cannot', async () => {
  const runtime = await import('./runtime/maintenance.js');
  const file = join(directory, 'chat.db');
  await runtime.startManagedStorage(async () => {
    const store = await openStore(file);
    store.run('CREATE TABLE owned (id INTEGER PRIMARY KEY)');
    store.persist();
    store.close();
  });
  try {
    await runtime.enterMaintenance();
    await assert.rejects(openStore(file), runtime.MaintenanceError);
    await runtime.withExclusiveStorage(async () => {
      const admitted = await openStore(file);
      assert.deepEqual(readRows(admitted, 'SELECT * FROM owned', []), []);
      admitted.close();
    }, 'restore');
    await assert.rejects(openStore(file), runtime.MaintenanceError);
    assert.equal(runtime.maintenanceStatus().restartRequired, true);
  } finally { runtime.releaseRuntimeDirectory(); }
});
