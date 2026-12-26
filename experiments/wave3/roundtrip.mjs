// Standalone synthetic experiment only. No data paths or application runtime switches.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import initSqlJs from 'sql.js';

import { stores, seed, schema, copy, validate, quote } from './fixture.mjs';

const better = process.env.ORBIT_BETTER_PATH;
const Driver = better ? createRequire(import.meta.url)(better) : DatabaseSync;
console.log('roundtrip', better ? 'better-sqlite3' : 'node:sqlite');
const root = mkdtempSync(join(tmpdir(), 'orbit-wave3-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = root;
const file = name => join(root, name + '.db');

function compare(db, groups) {
  const byName = (a, b) => a.name.localeCompare(b.name);
  assert.deepEqual(schema(db, 'main').sort(byName), groups.flatMap(g => g.objects).sort(byName));
  for (const { from, objects } of groups) {
    for (const { type, name } of objects) {
      if (type !== 'table') continue;
      const read = alias => {
        const stmt = db.prepare(`SELECT rowid AS __source_rowid, * FROM ${alias}.${quote(name)} ORDER BY rowid`);
        if (better) stmt.safeIntegers(true);
        else stmt.setReadBigInts(true);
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
    import { createRequire } from 'node:module';
    const better = process.env.ORBIT_BETTER_PATH;
    const Driver = better ? createRequire(import.meta.url)(better) : DatabaseSync;
    const db = new Driver('unified.db');
    db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    db.exec(${JSON.stringify(changes)});
    if (${commit}) db.exec('COMMIT');
    process.kill(process.pid, 'SIGKILL');
  `], { cwd: root, env: { ORBIT_BETTER_PATH: better }, timeout: 10000, encoding: 'utf8' });
  assert.ifError(child.error);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
}

function checkRecovery(groups, committed) {
  interruptWriter(committed);
  const db = new Driver(file('unified'));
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
  await seed(file);
  const before = stores.map(store => readFileSync(file(store)));
  const db = new Driver(file('unified'));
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
    const restored = new Driver(target);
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
