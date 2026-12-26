// Node 22.23.2. Only disposable directories and a loopback listener on an OS-assigned port.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox } from './sandbox.mjs';
import { audit, copyAssets, inspectSchema, migrate, previousViolation } from './move.mjs';
import { stores, transaction } from './fixture.mjs';
import { owner, note, content, now, phases, smokePhases, writes } from './load-shape.mjs';

process.env.NODE_ENV = 'test';
const timing = process.env.ORBIT_W3_TIMELINE;
assert.ok(timing === undefined || timing === 'true', 'ORBIT_W3_TIMELINE must be unset or true');
const timeline = timing === 'true';
const { root, run } = sandbox();
const smoke = process.env.ORBIT_W3_SMOKE === 'true';
const sizes = smoke ? [1000] : [1000, 10000, 100000];
const engines = ['legacy', 'builtin', 'better'];
const counts = smoke ? smokePhases : phases;
const Better = createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH);
const version = createRequire(import.meta.url)(join(process.env.ORBIT_BETTER_PATH, 'package.json')).version;
const sqljs = JSON.parse(readFileSync(new URL('../../node_modules/sql.js/package.json', import.meta.url), 'utf8')).version;
assert.equal(version, '13.2.0');
const write = data => console.log(JSON.stringify(data));
const path = name => join(root, name);
const treeSize = name => readdirSync(name, { withFileTypes: true }).reduce((total, d) => {
  const file = join(name, d.name);
  return total + (d.isDirectory() ? treeSize(file) : statSync(file).size);
}, 0);
const key = directory => stores.map(store => createHash('sha256').update(readFileSync(join(directory, store + '.db'))).digest('hex'));
const measure = action => {
  const at = now();
  const result = action();
  return { at, ms: now() - at, result };
};
const mkdir = dir => mkdirSync(dir, { mode: 0o700 });
const copy = (source, dest) => {
  mkdir(dest);
  copyAssets(source, dest, 'legacy');
  for (const store of stores) copyFileSync(join(source, store + '.db'), join(dest, store + '.db'));
  assert.deepEqual(key(source), key(dest));
};
function populate(directory, size) {
  const chat = new DatabaseSync(join(directory, 'chat.db'), { enableForeignKeyConstraints: false });
  try {
    chat.exec(`INSERT INTO daily_report_media_assets(rowid,id,batch_id,asset_key,status,created_at,updated_at)
      VALUES(4141,'historical','not-present','held','FAILED','2026-01-01','2026-01-01')`);
    assert.equal(chat.prepare('SELECT COUNT(*) AS n FROM note_items').get().n, 1);
    const insert = chat.prepare('INSERT INTO note_items(id,user_id,content,created_at,updated_at) VALUES(?,?,?,?,?)');
    transaction(chat, () => {
      for (let n = 0; n < size - 1; ++n) {
        const date = new Date(Date.UTC(2025, 1, 1) + n).toISOString();
        insert.run(note(n), owner(n), content(n), date, date);
      }
    });
  } finally { chat.close(); }
}
function proof(label, result) {
  assert.equal(Object.keys(result.tables).length, 88);
  assert.deepEqual(result.violations, previousViolation);
  assert.deepEqual(result.risks, {});
  write({ type: 'audit', label, ...result });
}

write({ type: 'plan', ...(timeline ? { timeline: 1 } : {}), smoke, counts, sizes, engines, version, sqljs, clock: 'hrtime-ms', node: process.version, platform: process.platform,
  arch: process.arch, rounds: smoke ? 1 : 3, concurrency: { solo: 1, mixed: 6 } });
for (const size of sizes) {
  const baseline = 'base-' + size;
  const origin = path(baseline);
  process.env.DATA_DIR = origin;
  mkdir(origin);
  const { fixture } = await run(baseline, 'seed');
  const schedules = { alpha: fixture.keep, beta: fixture.neighbor };
  populate(origin, size);
  const hashes = key(origin);
  const manifest = inspectSchema(origin, true);
  const inputBytes = treeSize(origin);
  write({ type: 'base', hashes, inputBytes, size });
  for (let round = 0; round < (smoke ? 1 : 3); ++round) {
    for (let position = 0; position < 3; ++position) {
      const engine = engines[(round + position) % 3];
      const native = engine !== 'legacy';
      const label = [size, round + 1, position + 1, engine].join('-');
      const live = path(label), split = path(label + '-split'), reserved = path(label + '-reserved');
      const snapshot = label + '-snapshot';
      const options = { manifest, Driver: engine === 'better' ? Better : DatabaseSync, orphan: true, origin };
      const at = now();
      write({ type: 'start', label, at });
      assert.deepEqual(key(origin), hashes);
      const forward = measure(() => {
        if (native) return migrate(origin, live, options);
        copy(origin, live);
        return audit(origin, live, { origin });
      });
      proof(label + '-forward', forward.result);
      const beforeBytes = treeSize(live);
      const trial = await run(label, 'load-benchmark', { engine, size, counts, schedules, snapshot, timeline });
      assert.equal(trial.edits.length, writes(counts));
      assert.ok(trial.leased);
      write({ type: 'trial', label, size, engine, round: round + 1, position: position + 1, ...trial });
      const afterBytes = treeSize(live);
      proof(label + '-deltas', audit(origin, live, { boot: true, origin, changes: trial.edits }));
      let reverseMs = 0;
      if (native) {
        proof(label + '-snapshot', audit(live, path(snapshot), { origin }));
        const reverse = measure(() => {
          const result = migrate(path(snapshot), split, { ...options, reverse: true });
          assert.equal(statSync(live).dev, statSync(split).dev);
          // No live process owns these private directories. Retain the candidate until exit.
          renameSync(live, reserved);
          renameSync(split, live);
          return result;
        });
        reverseMs = reverse.ms;
        proof(label + '-reverse', reverse.result);
      }
      const rebootStart = now();
      const checked = await run(label, 'load-verify', { edits: trial.edits, size });
      const rebootVerifiedMs = now() - rebootStart;
      assert.equal(checked.verified, trial.edits.length);
      proof(label + '-reboot', audit(origin, live, { boot: true, origin, changes: trial.edits }));
      assert.ok((await run(label, 'resume')).writable);
      assert.deepEqual(key(origin), hashes);
      write({ type: 'recovered', label, engine, size, beforeBytes, afterBytes, finalBytes: treeSize(live), inputBytes,
        snapshotBytes: native ? treeSize(path(snapshot)) : 0, hashes, verified: checked.verified, forwardMs: forward.ms,
        reverseMs, oldReadyMs: checked.coldMs, rebootVerifiedMs, totalMs: now() - at, writable: true });
    }
  }
}
