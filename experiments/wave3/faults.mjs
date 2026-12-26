// Negative controls exercise the actual verifier and require the intended reason for every refusal.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox } from './sandbox.mjs';
import { copyAssets, inspectSchema, migrate } from './move.mjs';
import { interruptProof } from './move-fault.mjs';

process.env.NODE_ENV = 'test';
const { root, run } = sandbox();
const engine = process.env.ORBIT_BETTER_PATH ? 'better' : 'builtin';
const Driver = engine === 'better' ? createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
const source = join(root, 'legacy');
process.env.DATA_DIR = source;
mkdirSync(source, { mode: 0o700 });
await run('legacy', 'seed');
const manifest = inspectSchema(source);
const options = { manifest, Driver, origin: source };
// Keep these checks separate from the fifteen whole-migration counterexamples.
// The new connection migrations retain only chat.db, in a fresh mkdtemp directory.
function exerciseSnapshots(kinds = ['ai-authorization-', 'ai-vault-transition-'], prefix = 'ai') {
  let cases = 0;
  function probe(name, prepare, error) {
    const input = join(root, prefix + '-assets-in-' + ++cases);
    const output = join(root, prefix + '-assets-out-' + cases);
    const relative = join('migration-backups', name);
    const folder = join(input, relative);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    mkdirSync(output, { mode: 0o700 });
    for (const file of ['chat.db', 'schedule.db', 'activity.db', 'reminder.db']) {
      writeFileSync(join(input, file), 'synthetic');
    }
    prepare(folder);
    if (error) {
      assert.throws(() => copyAssets(input, output, 'legacy'), error);
    } else {
      copyAssets(input, output, 'legacy');
      assert.deepEqual(readdirSync(join(output, relative)), ['chat.db']);
      assert.deepEqual(readFileSync(join(output, relative, 'chat.db')), readFileSync(join(source, 'chat.db')));
    }
  }
  const original = join(source, 'chat.db');
  const addChat = folder => writeFileSync(join(folder, 'chat.db'), readFileSync(original));
  for (const kind of kinds) {
    const name = kind + 't19Zxy';
    probe(name, addChat);
    probe(name + '0', addChat, /unexpected directory/);
    probe(kind + 't19Zx', addChat, /unexpected directory/);
    probe(kind + 't19Z_y', addChat, /unexpected directory/);
    probe(name, () => {}, /unexpected chat snapshot contents/);
    probe(name, folder => writeFileSync(join(folder, 'activity.db'), 'other'), /unexpected chat snapshot contents/);
    probe(name, folder => { addChat(folder); writeFileSync(join(folder, 'chat.db-wal'), 'pending'); }, /unexpected chat snapshot contents/);
    probe(name, folder => writeFileSync(join(folder, 'chat.db'), ''), /empty chat snapshot/);
    probe(name, folder => mkdirSync(join(folder, 'chat.db')), /unsafe file/);
    probe(name, folder => symlinkSync(original, join(folder, 'chat.db')), /unsafe file/);
    probe(name, folder => {
      const outside = join(root, prefix + '-link-target-' + cases);
      writeFileSync(outside, 'synthetic');
      linkSync(outside, join(folder, 'chat.db'));
    }, /unsafe file/);
  }
  probe(prefix + '-other-t19Zxy', addChat, /unexpected directory/);
  return cases;
}
assert.equal(exerciseSnapshots(), 23);
console.log('AI migration snapshots: 2 retained byte for byte, 21 refused');
assert.equal(exerciseSnapshots(['android-delivery-'], 'android'), 12);
console.log('Android delivery snapshots: 1 retained byte for byte, 11 refused');
const candidate = join(root, 'candidate');
await interruptProof(run, source, engine, options, false);
migrate(source, candidate, options);

let invalid = 0;
function reject(input, reason, flags = {}) {
  const destination = join(root, 'invalid-' + ++invalid);
  assert.throws(() => migrate(input, destination, { ...options, ...flags }), reason);
  assert.equal(existsSync(destination), false);
}
for (const folder of ['attachments', 'daily-report-media', 'caldav-bridge', '.orbit-secrets']) {
  reject(source, /different asset paths/, {
    beforeVerify(stage) { renameSync(join(stage, folder), join(root, 'omitted-' + invalid)); },
  });
}
const newFile = (relative, write, reason) => {
  const path = join(source, relative);
  write(path);
  try { reject(source, reason); }
  finally { unlinkSync(path); }
};
newFile('extra-business-file', p => writeFileSync(p, 'unexpected'), /unknown entry/);
newFile('.orbit-secrets/key', p => writeFileSync(p, 'raw fixture only'), /unrecognized synthetic asset/);
newFile('chat.db-wal', p => writeFileSync(p, 'unsynced'), /unknown entry/);
newFile('caldav-bridge/state.json', p => linkSync(join(source, 'caldav-bridge/control.json'), p), /unsafe file/);
newFile('caldav-bridge/state.json', p => symlinkSync(join(source, 'caldav-bridge/control.json'), p), /unsafe file/);
const unknown = join(source, 'caldav-bridge/unrecognized');
mkdirSync(unknown);
try { reject(source, /unexpected directory/); }
finally { rmdirSync(unknown); }
const empty = join(source, 'attachments/empty');
mkdirSync(empty);
let inaccessible;
try {
  reject(source, /PermissionError|different asset paths/, { beforeVerify(stage) {
    inaccessible = join(stage, 'attachments/empty');
    writeFileSync(join(inaccessible, 'extra'), 'must not be skipped');
    chmodSync(inaccessible, 0);
  } });
} finally {
  if (inaccessible) chmodSync(inaccessible, 0o700);
  rmdirSync(empty);
}
reject(source, /interrupted copy/, { beforeVerify() { throw new Error('interrupted copy'); } });
reject(candidate, /store mismatch/, { reverse: true, beforeVerify(stage) {
  const a = join(stage, 'schedule.db'), b = join(stage, 'reminder.db'), tmp = a + '.tmp';
  renameSync(a, tmp); renameSync(b, a); renameSync(tmp, b);
} });
reject(candidate, /row mismatch/, { reverse: true, beforeVerify(stage) {
  const changed = new DatabaseSync(join(stage, 'chat.db'));
  try { changed.exec("UPDATE note_items SET content=X'4265666F7265' WHERE content='Before'"); }
  finally { changed.close(); }
} });

const chat = new DatabaseSync(join(source, 'chat.db'));
try {
  chat.exec(`INSERT INTO library_entries (id,user_id,kind,type,content,content_hash,created_at,updated_at)
    VALUES('entry','alpha','fragment','knowledge','sample','hash','2026-12-10','2026-12-10');
    INSERT INTO library_comments (id,entry_id,user_id,content,created_at,updated_at)
    VALUES('cross','entry','beta','foreign','2026-12-10','2026-12-10')`);
  assert.equal(chat.prepare('PRAGMA foreign_key_check').all().length, 0);
  reject(source, /conflicting library owner/);
  assert.equal(chat.prepare("SELECT content FROM library_comments WHERE id='cross'").get().content, 'foreign');
  chat.exec("DELETE FROM library_comments WHERE id='cross'; DELETE FROM library_entries WHERE id='entry'");
} finally { chat.close(); }

const target = join(candidate, 'orbit.db');
const bytes = readFileSync(target);
async function startupRefusal(path, create, reason) {
  create(path);
  try {
    await assert.rejects(run('candidate', 'faults', { engine }), reason);
    assert.deepEqual(readFileSync(target), bytes);
  } finally { unlinkSync(path); }
}
await startupRefusal(join(candidate, '.persistence-undo.json'), p => writeFileSync(p, '{}'), /unexpected legacy state/);
await startupRefusal(join(candidate, '.persistence-undo.active'), p => writeFileSync(p, '{}'), /unexpected legacy state/);
await startupRefusal(join(candidate, '.system-restore.conflict.json'), p => writeFileSync(p, '{}'), /unexpected legacy state/);
await startupRefusal(join(candidate, '.system-restore.json'), p => writeFileSync(p, '{}'), /unexpected legacy state/);
await startupRefusal(join(candidate, 'chat.db.pending-synthetic'), p => writeFileSync(p, ''), /unexpected legacy state/);
await startupRefusal(target + '-wal', p => symlinkSync(target, p), /unsafe candidate sidecar/);
await startupRefusal(target + '-shm', p => linkSync(join(candidate, 'caldav-bridge/control.json'), p), /unsafe candidate sidecar/);
await startupRefusal(join(root, 'link'), p => linkSync(target, p), /unsafe candidate file/);
chmodSync(target, 0o400);
chmodSync(candidate, 0o500);
try {
  const locked = new Driver(target, engine === 'builtin' ? { readOnly: true } : { readonly: true });
  try { assert.throws(() => locked.exec('DELETE FROM note_items'), /readonly|read-only/i); }
  finally { locked.close(); }
} finally {
  chmodSync(candidate, 0o700);
  chmodSync(target, 0o600);
}
assert.deepEqual(readFileSync(target), bytes);
console.log(JSON.stringify({ engine, invalid, readonly: true, rejectedBoots: 7, assets: readdirSync(candidate).length }));

const failures = await run('candidate', 'faults', { engine });
assert.ok(failures.busy && failures.full && failures.locked && failures.drained && failures.rejectedAsync);
console.log(JSON.stringify(failures));
for (const phase of ['direct', 'nested']) {
  assert.ok((await run('candidate', 'unknown', { engine, phase })).blocked);
  assert.ok((await run('candidate', 'after-unknown', { engine, phase })).rolledBack);
  console.log(JSON.stringify({ engine, phase, blocked: true, recovered: true }));
}
{
  const phase = 'committed-unknown';
  assert.ok((await run('candidate', 'unknown', { engine, phase })).blocked);
  const { attempts } = await run('candidate', 'recover', { engine, phase });
  assert.equal(attempts, 0);
  console.log(JSON.stringify({ engine, phase, attempts, blocked: true, recovered: true }));
}
for (const phase of ['before-commit', 'after-commit']) {
  const { signal } = await run('candidate', 'crash', { engine, phase });
  assert.equal(signal, 'SIGKILL');
  const { attempts } = await run('candidate', 'recover', { engine, phase });
  const destination = 'reverse-' + phase;
  const proof = migrate(candidate, join(root, destination), { ...options, reverse: true });
  assert.equal(Object.keys(proof.tables).length, 88);
  assert.equal((await run(destination, 'check-split', { phase })).verified, true);
  console.log(JSON.stringify({ engine, phase, signal, attempts, reverse: true, rows: proof.rows }));
}
await interruptProof(run, candidate, engine, options, true);
