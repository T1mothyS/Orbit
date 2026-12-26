// Two independent connections plus an online backup per native driver, synthetic data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { seed, stores, schema, copy, validate, transaction } from './fixture.mjs';

const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 1 && args[0] === '--reverse'), 'Only --reverse is supported');
const root = mkdtempSync(join(tmpdir(), 'orbit-wave3-wal-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = root;
const file = name => join(root, name + '.db');
const read = db => db.prepare("SELECT updated_at AS stamp FROM users WHERE id='alpha'").get().stamp;
const category = db => db.prepare("SELECT name FROM categories WHERE user_id='alpha'").get().name;
const count = 10000;
const held = 2000;

async function snapshotOf(name, db, destination) {
  if (name === 'builtin') await backup(db, destination);
  else await db.backup(destination);
}

// Negative control for an unguarded sequential backup, not Orbit's production backup path.
// A completed four-store change lands between files. Each file is individually healthy.
async function splitSnapshots(name, Driver) {
  const markers = [
    ["users", "updated_at", "id='alpha'"],
    ["categories", "name", "user_id='alpha'"],
    ["reminder_migrations", "applied_at", "migration_id='alpha'"],
    ["completion_records", "note", "user_id='alpha'"],
  ];
  const dbs = [];
  const stamp = value => {
    markers.forEach(([table, column, where], i) => {
      dbs[i].prepare(`UPDATE ${table} SET ${column}=? WHERE ${where}`).run(value);
    });
  };
  try {
    for (const store of stores) {
      const db = new Driver(file(store));
      dbs.push(db);
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
    }
    for (const mode of ['interleaved', 'paused']) {
      stamp('before');
      const observed = [];
      for (const [i, [table, column, where]] of markers.entries()) {
        const destination = file([name, mode, stores[i]].join('-'));
        await snapshotOf(name, dbs[i], destination);
        if (mode === 'interleaved' && i === 0) stamp('after');
        const saved = new DatabaseSync(destination, { readOnly: true });
        try {
          validate(saved);
          observed.push(saved.prepare(`SELECT ${column} AS value FROM ${table} WHERE ${where}`).get().value);
        } finally { saved.close(); }
      }
      assert.deepEqual(observed, mode === 'paused' ? Array(4).fill('before') : ['before', 'after', 'after', 'after']);
      console.log(JSON.stringify({ name, mode, observed }));
    }
  } finally {
    for (const db of dbs) db.close();
  }
}

async function exercise(name, Driver) {
  const path = file(name);
  const db = new Driver(path);
  let other;
  try {
    db.exec('PRAGMA foreign_keys=OFF');
    copy(db, stores.map(from => {
      db.prepare(`ATTACH DATABASE ? AS ${from}`).run(file(from));
      return { from, objects: schema(db, from) };
    }));
    for (const from of stores) db.exec(`DETACH DATABASE ${from}`);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0');
    other = new Driver(path);
    other.exec('PRAGMA busy_timeout=0');
    db.exec('BEGIN IMMEDIATE');
    assert.throws(() => other.exec('BEGIN IMMEDIATE'), /database is locked/);
    db.exec('ROLLBACK');
    other.exec('BEGIN IMMEDIATE; ROLLBACK');
    other.exec('BEGIN');
    assert.equal(read(other), '2026-01-01');
    const user = db.prepare("UPDATE users SET updated_at=? WHERE id='alpha'");
    const schedule = db.prepare("UPDATE categories SET name=? WHERE user_id='alpha'");
    const times = [];
    const snapshot = file(name + '-backup');
    let walBytes, checkpointMs;
    for (let i = 1; i <= count; i++) {
      const stamp = String(i);
      const start = performance.now();
      transaction(db, () => { user.run(stamp); schedule.run(stamp); });
      times.push(performance.now() - start);
      if (i === held) {
        assert.equal(read(other), '2026-01-01');
        assert.equal(category(other), '出行');
        assert.equal(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 1);
        walBytes = statSync(path + '-wal').size;
        await snapshotOf(name, db, snapshot);
        other.exec('COMMIT');
        assert.equal(read(other), stamp);
        assert.equal(category(other), stamp);
        const startCheckpoint = performance.now();
        assert.equal(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0);
        checkpointMs = performance.now() - startCheckpoint;
        assert.equal(statSync(path + '-wal').size, 0);
      }
    }
    assert.equal(read(other), String(count));
    assert.equal(category(other), String(count));
    validate(db);
    const saved = new DatabaseSync(snapshot, { readOnly: true });
    try {
      validate(saved);
      assert.equal(read(saved), String(held));
      assert.equal(category(saved), String(held));
    } finally { saved.close(); }
    const slowestCommit = times.indexOf(Math.max(...times)) + 1;
    const phase = samples => {
      samples.sort((a, b) => a - b);
      return { count: samples.length, p95: samples[Math.ceil(samples.length * 0.95) - 1], max: samples.at(-1) };
    };
    const readerHeld = phase(times.slice(0, held));
    const readerReleased = phase(times.slice(held));
    times.sort((a, b) => a - b);
    console.log(JSON.stringify({ name, count, held, walBytes, checkpointMs,
      p95: times[9499], p99: times[9899], max: times.at(-1), slowestCommit, readerHeld, readerReleased }));
  } finally {
    other?.close();
    db.close();
  }
}

try {
  await seed(file);
  const Better = createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH);
  const drivers = [['builtin', DatabaseSync], ['better', Better]];
  if (args.length) drivers.reverse();
  for (const [name, Driver] of drivers) await exercise(name, Driver);
  for (const [name, Driver] of drivers) await splitSnapshots(name, Driver);
} finally { rmSync(root, { recursive: true, force: true }); }
