// Run with Node 22.23.2 and --import tsx. Only synthetic data enters the workers.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stores, seed, schema, transaction, copy } from './fixture.mjs';

const variants = ['sqljs-4', 'builtin-1', 'better-4', 'builtin-4', 'better-1'];
const root = mkdtempSync(join(tmpdir(), 'orbit-wave3-bench-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = root;
const file = name => join(root, name + '.db');

function grow(start, end) {
  const db = new DatabaseSync(file('chat'));
  try {
    const insert = db.prepare(`INSERT INTO note_items(id,user_id,content,created_at,updated_at)
      VALUES (?,?,?,'2026-01-01','2026-01-01')`);
    transaction(db, () => {
      for (let i = start; i < end; i++) insert.run('n' + i, i % 2 ? 'beta' : 'alpha', '合成记事'.repeat(10) + i);
    });
  } finally { db.close(); }
  const unified = new DatabaseSync(file('unified'));
  try {
    unified.exec('PRAGMA foreign_keys=OFF');
    copy(unified, stores.map(from => {
      unified.prepare(`ATTACH DATABASE ? AS ${from}`).run(file(from));
      return { from, objects: schema(unified, from) };
    }));
  } finally { unified.close(); }
}

function measure(variant, rows, round) {
  const work = join(root, 'trial');
  mkdirSync(work);
  try {
    const names = variant.endsWith('-1') ? ['unified'] : stores;
    for (const name of names) copyFileSync(file(name), join(work, name + '.db'));
    const module = new URL('./trial.mjs', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      `import { trial } from ${JSON.stringify(module)}; await trial(${JSON.stringify({ variant, rows, names })})`],
    { env: { PATH: process.env.PATH, NODE_ENV: 'test', DATA_DIR: work, TMPDIR: tmpdir(),
      ORBIT_BETTER_PATH: process.env.ORBIT_BETTER_PATH }, encoding: 'utf8', timeout: 120000 });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout);
    console.log(JSON.stringify({ variant, rows, round, ...result }));
  } finally { rmSync(work, { recursive: true, force: true }); }
}

try {
  assert.ok(process.env.ORBIT_BETTER_PATH, 'Set ORBIT_BETTER_PATH to the isolated better-sqlite3 package directory');
  await seed(file);
  let start = 0;
  for (const rows of [1000, 10000, 100000]) {
    grow(start, rows);
    for (let round = 1; round <= 3; round++) {
      for (const variant of variants) measure(variant, rows, round);
      variants.push(...variants.splice(0, 2));
    }
    rmSync(file('unified'));
    start = rows;
  }
} finally { rmSync(root, { recursive: true, force: true }); }
