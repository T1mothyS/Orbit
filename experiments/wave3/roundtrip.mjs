// Standalone synthetic experiment only. No input paths or application runtime switches.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import initSqlJs from 'sql.js';

const stores = ['chat', 'schedule', 'reminder', 'activity'];
const root = mkdtempSync(join(tmpdir(), 'orbit-wave3-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = root;
const file = name => join(root, name + '.db');
const quote = name => '"' + name.replaceAll('"', '""') + '"';

async function seed() {
  await (await import('../../server/database/connection.ts')).initDb();
  await (await import('../../server/schedule-store.ts')).initScheduleDb();
  await (await import('../../server/reminder-store.ts')).initReminderDb();
  await (await import('../../server/activity-store.ts')).initActivityDb();
  const inserts = {
    chat: "INSERT INTO users(id,email,password_hash,role,created_at,updated_at) VALUES (?,?,'fixture','user','2026-01-01','2026-01-01')",
    schedule: "INSERT INTO categories(id,user_id,name,created_at) VALUES (?,?,'出行','2026-01-01')",
    reminder: "INSERT INTO reminder_migrations(migration_id,applied_at) VALUES (?,?)",
    activity: "INSERT INTO completion_records(id,user_id,source_type,source_id,completed_at,created_at,updated_at) VALUES (?,?,'schedule','s','2026-01-01','2026-01-01','2026-01-01')",
  };
  for (const store of stores) {
    const db = new DatabaseSync(file(store));
    try {
      for (const id of ['alpha', 'beta']) {
        db.prepare(inserts[store]).run(id, store === 'chat' ? id + '@example.invalid' : store === 'reminder' ? '2026-01-01' : id);
      }
    } finally { db.close(); }
  }
}

function schema(db, alias) {
  const objects = db.prepare(`SELECT type, name, sql FROM ${alias}.sqlite_schema
    WHERE name NOT GLOB 'sqlite_autoindex_*' ORDER BY type, name`).all();
  for (const { name, type, sql } of objects) {
    assert.ok(!name.startsWith('sqlite_') && ['table', 'index', 'trigger'].includes(type), name);
    assert.ok(sql && !/WITHOUT\s+ROWID|CREATE\s+VIRTUAL/i.test(sql), name);
  }
  return objects;
}

function transaction(db, action) {
  db.exec('BEGIN');
  try {
    action();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function validate(db) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
}

function copy(db, groups) {
  const names = new Set();
  transaction(db, () => {
    for (const { from, objects } of groups) {
      for (const { type, name, sql } of objects) {
        assert.ok(!names.has(name.toLowerCase()), 'schema collision: ' + name);
        names.add(name.toLowerCase());
        if (type !== 'table') continue;
        const table = quote(name);
        const columns = db.prepare(`PRAGMA ${from}.table_xinfo(${table})`).all();
        assert.ok(columns.every(c => !c.hidden && !/^(rowid|_rowid_|oid)$/i.test(c.name)), name);
        const fields = ['rowid', ...columns.map(c => quote(c.name))].join(',');
        db.exec(sql);
        db.exec(`INSERT INTO main.${table} (${fields}) SELECT ${fields} FROM ${from}.${table}`);
      }
    }
    // Install triggers only after copying rows to avoid replaying application effects.
    for (const { objects } of groups) {
      for (const object of objects) if (object.type !== 'table') db.exec(object.sql);
    }
    validate(db);
  });
}

function compare(db, groups) {
  const byName = (a, b) => a.name.localeCompare(b.name);
  assert.deepEqual(schema(db, 'main').sort(byName), groups.flatMap(g => g.objects).sort(byName));
  for (const { from, objects } of groups) {
    for (const { type, name } of objects) {
      if (type !== 'table') continue;
      const read = alias => {
        const stmt = db.prepare(`SELECT rowid AS __source_rowid, * FROM ${alias}.${quote(name)} ORDER BY rowid`);
        stmt.setReadBigInts(true);
        return stmt.all();
      };
      assert.deepEqual(read('main'), read(from), 'row mismatch: ' + name);
    }
  }
}

const changes = `
  UPDATE categories SET name='改期' WHERE user_id='alpha';
  DELETE FROM completion_records WHERE user_id='beta';
  INSERT INTO reminder_migrations VALUES ('new','2026-02-01');
  UPDATE users SET updated_at='2026-02-01' WHERE id='beta';
`;

// Terminate a dedicated writer without closing SQLite. Reopen from disk in the parent.
function interruptWriter(commit) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync('unified.db');
    db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    db.exec(${JSON.stringify(changes)});
    if (${commit}) db.exec('COMMIT');
    process.kill(process.pid, 'SIGKILL');
  `], { cwd: root, env: {}, timeout: 10000, encoding: 'utf8' });
  assert.ifError(child.error);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
}

function checkRecovery(groups, committed) {
  interruptWriter(committed);
  const db = new DatabaseSync(file('unified'));
  try {
    validate(db);
    if (!committed) {
      for (const { from } of groups) db.prepare(`ATTACH DATABASE ? AS ${from}`).run(file(from));
      compare(db, groups);
      return;
    }
    assert.equal(db.prepare("SELECT name FROM categories WHERE user_id='alpha'").get().name, '改期');
    assert.equal(db.prepare("SELECT name FROM categories WHERE user_id='beta'").get().name, '出行');
    assert.equal(db.prepare("SELECT count(*) n FROM completion_records WHERE user_id='beta'").get().n, 0);
    assert.equal(db.prepare("SELECT updated_at FROM users WHERE id='beta'").get().updated_at, '2026-02-01');
    assert.ok(db.prepare("SELECT 1 FROM reminder_migrations WHERE migration_id='new'").get());
  } finally { db.close(); }
}

async function run() {
  await seed();
  const before = stores.map(store => readFileSync(file(store)));
  const db = new DatabaseSync(file('unified'));
  const groups = [];
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=OFF');
    for (const from of stores) {
      db.prepare(`ATTACH DATABASE ? AS ${from}`).run(file(from));
      groups.push({ from, objects: schema(db, from) });
    }
    assert.throws(() => copy(db, [groups[0], groups[0]]), /schema collision/);
    assert.deepEqual(schema(db, 'main'), []);
    copy(db, groups);
    compare(db, groups);
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  } finally { db.close(); }
  checkRecovery(groups, false);
  checkRecovery(groups, true);

  const checks = {
    chat: ["SELECT updated_at FROM users WHERE id='beta'", [['2026-02-01']]],
    schedule: ["SELECT name FROM categories WHERE user_id='alpha'", [['改期']]],
    reminder: ["SELECT applied_at FROM reminder_migrations WHERE migration_id='new'", [['2026-02-01']]],
    activity: ["SELECT user_id FROM completion_records WHERE id IN ('alpha','beta')", [['alpha']]],
  };
  const SQL = await initSqlJs();
  for (const [i, { from, objects }] of groups.entries()) {
    assert.deepEqual(readFileSync(file(from)), before[i]);
    const target = file('restored-' + from);
    const restored = new DatabaseSync(target);
    try {
      restored.exec('PRAGMA foreign_keys=OFF');
      restored.prepare('ATTACH DATABASE ? AS unified').run(file('unified'));
      const subset = [{ from: 'unified', objects }];
      copy(restored, subset);
      compare(restored, subset);
    } finally { restored.close(); }
    const legacy = new SQL.Database(readFileSync(target));
    try {
      const [query, expected] = checks[from];
      assert.deepEqual(legacy.exec(query)[0].values, expected);
      assert.deepEqual(legacy.exec('PRAGMA integrity_check')[0].values, [['ok']]);
      assert.deepEqual(legacy.exec('PRAGMA foreign_key_check'), []);
    } finally { legacy.close(); }
    console.log(from, 'verified', objects.length, 'schema objects');
  }
}

try { await run(); }
finally { rmSync(root, { recursive: true, force: true }); }
