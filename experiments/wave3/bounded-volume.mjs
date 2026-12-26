// Launched only by bounded-volume.py, which alone controls space on its private image.
import assert from 'node:assert/strict';
import { constants, copyFileSync, mkdirSync, realpathSync, statfsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox } from './sandbox.mjs';
import { audit, copyAssets, inspectSchema, migrate } from './move.mjs';

assert.equal(process.platform, 'darwin');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.DATA_DIR, undefined);
const engine = process.env.ORBIT_W3_VOLUME;
assert.ok(['legacy', 'builtin', 'better'].includes(engine));
const volume = realpathSync(tmpdir());
assert.match(volume, /\/orbit-isolated-apfs-[a-z0-9_-]+\/volume$/);
const fs = statfsSync(volume);
assert.ok(fs.bsize * fs.blocks <= 160 * 1024 ** 2 && fs.bsize * fs.blocks >= 32 * 1024 ** 2);
assert.notEqual(statSync(volume).dev, statSync(join(volume, '..')).dev);
const { root, run } = sandbox();
assert.equal(statSync(root).dev, statSync(volume).dev);
const Driver = engine === 'better' ? createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
const input = join(root, 'initial'), current = join(root, 'attempt'), restored = join(root, 'restored');
mkdirSync(input, { mode: 0o700 });
process.env.DATA_DIR = input;
const { fixture } = await run('initial', 'seed');
const prepared = await run('initial', 'volume-prime', { fixture });
assert.equal(prepared.state, 'uncommitted');
const options = { manifest: inspectSchema(input), Driver, origin: input };
const checks = [];
function verify(stage, left, right, boot = false) {
  const proof = audit(left, right, { origin: input, boot });
  assert.deepEqual(proof.violations, []);
  const tables = Object.keys(proof.tables).length;
  assert.equal(tables, 88);
  checks.push({ stage, tables, boot });
}

function copySplit(from, to) {
  // Only closed synthetic inputs. Writer identities and release links belong to the old directory.
  assert.deepEqual(inspectSchema(from), options.manifest);
  mkdirSync(to, { mode: 0o700 });
  copyAssets(from, to, 'legacy');
  for (const { name } of options.manifest) {
    copyFileSync(join(from, name + '.db'), join(to, name + '.db'), constants.COPYFILE_EXCL);
  }
}

if (engine === 'legacy') copySplit(input, current);
else migrate(input, current, options);
verify('before', input, current);
const { failure, blocked, remaining, stage } = await run('attempt', 'volume-attempt', { fixture, engine });
assert.ok(failure);
const cold = await run('attempt', 'volume-reopen', { fixture, engine });
assert.equal(cold.state, 'uncommitted');
verify('reopened', input, current, true);
const retried = await run('attempt', 'volume-retry', { fixture, engine });
assert.equal(retried.calls, 1);
assert.equal(retried.state, 'committed');
if (engine === 'legacy') copySplit(current, restored);
else migrate(current, restored, { ...options, reverse: true });
verify('after-write', current, restored);
const final = await run('restored', 'volume-check', { fixture });
assert.equal(final.calls, 0);
assert.equal(final.state, 'committed');
verify('restored', current, restored, true);
console.log(JSON.stringify({ engine, failure, blocked, remaining, stage, cold: cold.state, checks,
  retried: retried.calls, replayed: final.calls, restored: final.state }));
