import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertTestDataDirectory } from '../../server/runtime/test-data-directory.ts';
import { registerPersistence, persistDatabase } from '../../server/persistence.ts';
import { stores, validate } from './fixture.mjs';

const require = createRequire(import.meta.url);
const lookup = 'SELECT content_revision FROM note_items WHERE id=? AND user_id=?';
const update = 'UPDATE note_items SET content_revision=content_revision+1 WHERE id=? AND user_id=?';
const key = i => ['n' + i, i % 2 ? 'beta' : 'alpha'];
const ms = () => performance.now();

export async function trial({ variant, rows, names }) {
  assert.equal(process.env.NODE_ENV, 'test');
  assertTestDataDirectory(process.env.DATA_DIR);
  assert.deepEqual(names, variant.endsWith('-1') ? ['unified'] : stores);
  const files = names.map(name => join(process.env.DATA_DIR, name + '.db'));
  const legacy = variant.startsWith('sqljs');
  const better = variant.startsWith('better');
  const open = ms();
  const SQL = legacy && await require('sql.js')();
  const Driver = better ? require(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
  const connections = files.map(file => {
    if (legacy) {
      const db = new SQL.Database(readFileSync(file));
      db.exec('PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON');
      registerPersistence(file, () => {
        const bytes = db.export();
        db.exec('PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON');
        return bytes;
      }, () => { throw new Error('benchmark persistence failed'); });
      return db;
    }
    const db = new Driver(file);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON');
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('PRAGMA synchronous').get().synchronous, 2);
    assert.equal(db.prepare('PRAGMA secure_delete').get().secure_delete, 1);
    return db;
  });
  const [db] = connections;
  const sqlite = legacy ? db.exec('SELECT sqlite_version()')[0].values[0][0]
    : db.prepare('SELECT sqlite_version() version').get().version;
  const openMs = ms() - open;
  const revisions = new Map();
  const reads = [], writes = [];
  const begin = ms();
  for (let i = 0; i < 110; i++) {
    const read = db.prepare(lookup);
    for (let j = 0; j < 40; j++) {
      const id = ((i * 40 + j) * 7919) % rows;
      const args = key(id);
      const start = ms();
      const value = legacy ? read.get(args)[0] : read.get(...args).content_revision;
      if (i >= 10) reads.push(ms() - start);
      assert.equal(value, revisions.get(id) ?? 0);
    }
    if (legacy) read.free();
    const id = (i * 997) % rows;
    const args = key(id);
    const start = ms();
    if (legacy) {
      db.run(update, args);
      persistDatabase(files[0]);
    } else {
      db.prepare(update).run(...args);
    }
    if (i >= 10) writes.push(ms() - start);
    revisions.set(id, (revisions.get(id) ?? 0) + 1);
  }
  const workloadMs = ms() - begin;
  const close = ms();
  for (const connection of connections) connection.close();
  const closeMs = ms() - close;
  const peakMiB = process.resourceUsage().maxRSS / 1024;
  for (const file of files) {
    const check = new DatabaseSync(file, { readOnly: true });
    try {
      validate(check);
      if (file === files[0]) {
        const totals = check.prepare('SELECT count(*) n,sum(content_revision) r FROM note_items').get();
        assert.equal(totals.n, rows);
        assert.equal(totals.r, 110);
        const read = check.prepare(lookup);
        for (const [id, revision] of revisions) {
          assert.equal(read.get(...key(id)).content_revision, revision);
          assert.equal(read.get('n' + id, id % 2 ? 'alpha' : 'beta'), undefined);
        }
      }
    } finally { check.close(); }
  }
  console.log(JSON.stringify({ node: process.version, sqlite, platform: process.platform, arch: process.arch,
    driver: better ? require(join(process.env.ORBIT_BETTER_PATH, 'package.json')).version
      : legacy ? require('../../package-lock.json').packages['node_modules/sql.js'].version : process.version,
    bytes: files.reduce((sum, file) => sum + statSync(file).size, 0), peakMiB, openMs, workloadMs, closeMs, reads, writes }));
}
