// Bound the child only. Never fill a host filesystem or change an OS setting.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox } from './sandbox.mjs';

const { root } = sandbox();
const target = join(root, 'limited.db');
const engine = process.env.ORBIT_BETTER_PATH ? 'better' : 'builtin';
const Driver = engine === 'better' ? createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
const before = new Driver(target);
try {
  before.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE disk(id INTEGER PRIMARY KEY,payload BLOB); INSERT INTO disk VALUES(1,X'00FF')");
} finally { before.close(); }
const cap = 512 * 1024;
assert.ok(statSync(target).size < cap);
mkdirSync(join(root, 'home'));
const script = `
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
const Driver = process.env.ORBIT_BETTER_PATH ? createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
const db = new Driver('./limited.db');
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0; PRAGMA cache_size=64');
assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, 'wal');
db.exec('BEGIN IMMEDIATE; INSERT INTO disk VALUES(2,NULL)');
try {
  db.exec('INSERT INTO disk VALUES(3,zeroblob(4194304)); COMMIT');
  assert.fail('file size limit not exercised');
} catch (error) {
  // EFBIG is normally surfaced as SQLITE_IOERR_WRITE. Require the actual file write to fail.
  assert.ok(error.errcode === 778 || error.code === 'SQLITE_IOERR_WRITE', JSON.stringify({ code: error.code, errcode: error.errcode }));
  console.log(JSON.stringify({ code: error.code, errcode: error.errcode, errnoClass: 'IOERR_WRITE' }));
  process.exit(86);
}`;
const limited = spawnSync('python3', ['-I', '-B', '-c', `
import os, resource, signal, sys
limit = int(sys.argv[1])
signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))
os.execv(sys.argv[2], sys.argv[2:])
`, String(cap), process.execPath, '--input-type=module', '-e', script], {
  cwd: root, encoding: 'utf8', timeout: 30000,
  env: { HOME: join(root, 'home'), PATH: process.env.PATH, ORBIT_BETTER_PATH: process.env.ORBIT_BETTER_PATH },
});
assert.equal(limited.status, 86, (limited.signal ?? '') + limited.stderr);
const failure = JSON.parse(limited.stdout);
const wal = statSync(target + '-wal').size;
assert.ok(wal > 0 && wal <= cap);
const after = new Driver(target);
try {
  assert.equal(after.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(after.prepare('SELECT id,hex(payload) AS bytes FROM disk').all().map(r => [r.id,r.bytes]), [[1, '00FF']]);
  after.exec("INSERT INTO disk VALUES(4,X'AA')");
  assert.equal(after.prepare('SELECT count(*) AS n FROM disk').get().n, 2);
} finally { after.close(); }
console.log(JSON.stringify({ engine, cap, wal, failure, recovered: true }));
