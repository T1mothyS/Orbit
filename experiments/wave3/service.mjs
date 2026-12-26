import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox } from './sandbox.mjs';
import { supplement } from './structural.mjs';
import { audit, migrate, inspectSchema, previousViolation } from './move.mjs';

process.env.NODE_ENV = 'test';
const { root, run } = sandbox();
const engine = process.env.ORBIT_BETTER_PATH ? 'better' : 'builtin';
const Driver = engine === 'better' ? createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
const folder = name => join(root, name);
const input = folder('legacy');
process.env.DATA_DIR = input;
mkdirSync(input, { mode: 0o700 });
const fromV1 = process.env.ORBIT_W3_HISTORICAL === 'true';
if (fromV1) {
  const commit = '87ffaf1697de91ec930c0c181ddee529cf6cb48c';
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const release = folder('release');
  mkdirSync(release, { mode: 0o700 });
  const archive = execFileSync('git', ['-C', repo, 'archive', commit, 'server', 'src', 'package.json', 'tsconfig.json'], { maxBuffer: 64 << 20 });
  execFileSync('tar', ['-xf', '-', '-C', release], { input: archive });
  symlinkSync(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(release, 'node_modules'));
  mkdirSync(folder('historical'), { mode: 0o700 });
  const old = await run('historical', 'archive-generate-v1');
  const current = await run('legacy', 'archive-read-v1');
  assert.equal(old.sha256, current.sha256);
  assert.ok((await run('legacy', 'archive-check-old')).historicalData);
  console.log(JSON.stringify({ commit, old, current }));
}
const seed = await run('legacy', 'seed');
console.log('seeded', engine);

const source = new DatabaseSync(join(input, 'chat.db'), { enableForeignKeyConstraints: false });
try {
  source.exec(`INSERT INTO daily_report_media_assets(rowid,id,batch_id,asset_key,status,created_at,updated_at)
    VALUES(4141,'historical','not-present','held','FAILED','2026-01-01','2026-01-01');
    INSERT INTO orbit_ai_usage_events(id,user_id,created_at,month,feature,provider_type,connection_id,model_id,
    input_tokens,output_tokens,provider_reported_cost,provider_reported_currency,estimated_currency,cost_status,pricing_snapshot_json)
    VALUES('precision','alpha','2026-01-01','2026-01','fixture','test','isolated','unicode 🌱' || char(0) || 'tail',
    9007199254740993, -9223372036854775808, 0.125, X'00FF', '', 'unknown', '{}')`);
} finally { source.close(); }
const manifest = inspectSchema(input, true);
const single = folder('candidate');
const snapshot = folder('snapshot');
const reverse = folder('reverse');
function compare(stage, left, right, boot = false) {
  const proof = audit(left, right, { boot, origin: input });
  assert.deepEqual(proof.violations, previousViolation);
  assert.equal(Object.keys(proof.tables).length, 88);
  assert.deepEqual(proof.risks, { orbit_ai_usage_events: { unsafeInteger: 2, embeddedNul: 1 } });
  console.log(JSON.stringify({ stage, ...proof }));
}
// Only this diagnostic compares how each JS driver sees the fixed boundary row.
const options = { manifest, Driver, origin: input, orphan: true, precisionFixture: true };
migrate(input, single, options);
compare('forward', input, single);
const written = await run('candidate', 'write', { engine, fixture: seed.fixture });
console.log(JSON.stringify(written.storage));
compare('online', single, snapshot);
migrate(snapshot, reverse, { ...options, reverse: true });
compare('reverse', snapshot, reverse);
const { recovered, decode } = await run('reverse', 'verify', { fixture: written.fixture });
console.log(JSON.stringify({ native: written.decode, legacy: decode }));
assert.equal(recovered, true);
compare('reopened', snapshot, reverse, true);
const resumed = await run('reverse', 'resume');
assert.ok(resumed.writable && resumed.id);
console.log('recovered and writable', engine);

const packed = await run('reverse', 'archive-pack', { fromV1 });
const restored = folder('restored');
mkdirSync(restored, { mode: 0o700 });
const unpacked = await run('restored', 'archive-restore');
assert.equal(unpacked.sha256, packed.sha256);
function verifyBackup(stage, boot) {
  const proof = audit(reverse, restored, { boot, origin: input, archive: 'restore' });
  assert.deepEqual(proof.violations, previousViolation);
  console.log(JSON.stringify({ stage, ...proof }));
  return proof;
}
async function openSafety(from, proof) {
  const matches = Object.entries(proof.retained).filter(([path]) => path.startsWith('after/backups/system-'));
  assert.equal(matches.length, 1);
  const [[path, [size, sha256]]] = matches;
  const directory = 'safety-' + from;
  mkdirSync(folder(directory), { mode: 0o700 });
  const opened = await run(directory, 'archive-open-safety', { from, name: path.split('/').at(-1), sha256 });
  assert.deepEqual(opened, { verified: from, sha256 });
  if (from === 'undo') {
    assert.ok((await run(directory, 'archive-check-rollback')).rollback);
    const verified = audit(prior, folder(directory), { origin: prior, boot: true, archive: 'restore' });
    assert.deepEqual(verified.violations, []);
    console.log(JSON.stringify({ stage: 'safety-undo-reopened', ...verified }));
  } else assert.ok((await run(directory, 'archive-check-empty')).empty);
  console.log(JSON.stringify({ safety: from, sha256, size, reopened: true }));
}
const restoredProof = verifyBackup('restored', false);
await openSafety('restored', restoredProof);
assert.ok((await run('restored', 'verify', { fixture: written.fixture, restored: true, resumeId: resumed.id })).recovered);
if (fromV1) assert.ok((await run('restored', 'archive-check-old')).historicalData);
assert.deepEqual(verifyBackup('restored-reopened', true).retained, restoredProof.retained);
mkdirSync(folder('undo'), { mode: 0o700 });
assert.equal((await run('undo', 'archive-interrupt')).code, 86);
const journal = JSON.parse(readFileSync(join(folder('undo'), '.system-restore.json'), 'utf8'));
assert.equal(journal.version, 3);
assert.equal(journal.archiveVersion, 2);
assert.equal(journal.phase, 'prepared');
assert.ok(journal.entries.every(entry => entry.existed));
assert.deepEqual(journal.entries.map(e => e.target).sort(), [
  'chat.db', 'schedule.db', 'activity.db', 'reminder.db', 'attachments', 'daily-report-media', 'caldav-bridge', '.orbit-secrets',
].sort());
assert.ok((await run('undo', 'archive-check-rollback')).rollback);
const prior = folder('before-undo');
const undo = audit(prior, folder('undo'), { boot: true, origin: prior, archive: 'undo', generation: journal.generation });
assert.deepEqual(undo.violations, []);
console.log(JSON.stringify({ stage: 'undo', ...undo }));
await openSafety('undo', undo);
console.log(JSON.stringify({ packed, unpacked, crashUndo: true, fromV1 }));

const inserted = supplement(restored, manifest);
const filled = folder('structural');
console.log(JSON.stringify({ inserted }));
for (const [source, target, split] of [[restored, filled, false], [filled, folder('split'), true]]) {
  const proof = migrate(source, target, { ...options, reverse: split });
  assert.equal(proof.nonempty, 88);
  console.log(JSON.stringify({ stage: split ? 'all-reverse' : 'all-forward', ...proof }));
}
