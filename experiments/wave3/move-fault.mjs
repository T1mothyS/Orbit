import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspectSchema, migrate } from './move.mjs';
import { checkLocation } from './sandbox.mjs';

export function crashMigration(directory, { reverse, engine, phase }) {
  const root = checkLocation(directory);
  const origin = join(root, 'legacy');
  const manifest = inspectSchema(origin);
  const Driver = engine === 'better' ? createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
  let copied = 0;
  migrate(directory, join(root, phase), { origin, manifest, Driver, reverse, progress() {
    if (++copied === (reverse ? 2 : 44)) {
      writeSync(2, 'boundary ' + phase + '\n');
      process.kill(process.pid, 'SIGKILL');
    }
  } });
  assert.fail('move passed configured interruption');
}

function inventory(directory, top = true) {
  const files = {};
  for (const file of readdirSync(directory)) {
    if (top && file === 'operations') continue; // The genuine owner generations are audited separately on retry.
    const path = join(directory, file);
    const stat = lstatSync(path);
    if (stat.isDirectory()) files[file] = inventory(path, false);
    else {
      assert.ok(stat.isFile() && stat.nlink === 1);
      files[file] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  }
  return files;
}

export async function interruptProof(run, directory, engine, options, reverse) {
  const root = checkLocation(directory);
  const phase = reverse ? 'split-two-of-four' : 'merge-half-tables';
  const published = join(root, phase);
  const earlier = new Set(readdirSync(root));
  const before = inventory(directory);
  const { signal } = await run(basename(directory), 'crash', { engine, reverse, phase, move: true });
  assert.equal(signal, 'SIGKILL');
  assert.deepEqual(inventory(directory), before);
  assert.equal(existsSync(published), false);
  const extra = readdirSync(root).filter(name => !earlier.has(name) && name.startsWith('staging-'));
  assert.equal(extra.length, 1);
  const stage = join(root, extra[0]);
  const partial = readdirSync(stage).filter(name => name.endsWith('.db'));
  assert.deepEqual(partial.sort(), reverse ? ['chat.db', 'schedule.db'] : ['orbit.db']);
  const proof = migrate(directory, published, { ...options, reverse });
  assert.equal(Object.keys(proof.tables).length, 88);
  assert.deepEqual(inventory(directory), before);
  assert.ok(existsSync(stage));
  if (reverse) assert.ok((await run(phase, 'check-split', { phase: 'after-commit' })).verified);
  console.log(JSON.stringify({ engine, phase, signal, unpublished: true, partial, recovered: true, rows: proof.rows }));
}
