// Offline moves between fresh synthetic directories. No CLI or path to a live installation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { closeSync, copyFileSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { acquireDataDirectory } from '../../server/runtime/data-directory-lock.ts';
import { copy, schema, stores, validate } from './fixture.mjs';
import { checkLibraryOwners } from './ownership.mjs';
import { checkLocation } from './sandbox.mjs';

export const previousViolation = [['daily_report_media_assets', 4141, 'daily_report_media_batches', 0]];
const business = new Set(['attachments', 'daily-report-media', 'caldav-bridge', '.orbit-secrets', 'backups', 'migration-backups']);
const timestamp = String.raw`\d{4}(-\d{2}){2}T\d{2}(-\d{2}){2}-\d{3}Z`;
const migrationFolder = new RegExp('^migration-backups/((home-ai|connected-report|note-images|note-image-positions|' +
  'experience-memory|android-push|chat-reliability)-' + timestamp + '|(ai-connections|ai-cost-ledger|checkin)-[a-zA-Z0-9]{6})$');
const chatSnapshot = /^migration-backups\/(ai-authorization|ai-vault-transition|android-delivery)-[a-zA-Z0-9]{6}$/;
const migrationFile = new RegExp('^migration-backups/(schedule-user-ownership|reminder-cycle-defaults|reminder-generic)-' + timestamp + '\\.db$');
const snapshotBase = timestamp + '-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const priorSnapshot = new RegExp('^backups/system-' + snapshotBase + '\\.aicalendar-backup$');
const newSnapshot = new RegExp('^backups/system-g[0-9]{12}-' + snapshotBase + '-[0-9a-f]{64}\\.aicalendar-backup$');
const legacy = stores.map(name => name + '.db');

function guard(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink === 1, 'unsafe file');
  return stat;
}

function sync(path) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

function absent(path) {
  assert.equal(lstatSync(path, { throwIfNoEntry: false }), undefined, 'refusing existing target or sidecar: ' + basename(path));
}

function copyTree(from, to, relative) {
  const stat = lstatSync(from);
  if (stat.isDirectory()) {
    const singleChat = chatSnapshot.test(relative);
    if (!singleChat && !business.has(relative) && !migrationFolder.test(relative)) {
      assert.match(relative, /^attachments\/[a-zA-Z0-9_-]+$/, 'unexpected directory');
    }
    const names = readdirSync(from);
    if (singleChat) {
      assert.ok(names.length === 1 && names[0] === 'chat.db', 'unexpected chat snapshot contents');
      assert.ok(guard(join(from, 'chat.db')).size > 0, 'empty chat snapshot');
    }
    mkdirSync(to, { mode: 0o700 });
    for (const name of names) copyTree(join(from, name), join(to, name), relative + '/' + name);
    sync(to);
    return;
  }
  guard(from);
  if (relative.startsWith('migration-backups/')) {
    assert.ok(migrationFile.test(relative) || migrationFolder.test(dirname(relative)) && legacy.includes(basename(relative))
      || chatSnapshot.test(dirname(relative)) && basename(relative) === 'chat.db',
      'unrecognized migration snapshot');
  } else if (relative.startsWith('backups/')) {
    if (!priorSnapshot.test(relative)) {
      assert.match(relative, newSnapshot, 'unrecognized recovery file');
      const digest = createHash('sha256').update(readFileSync(from)).digest('hex');
      assert.ok(relative.endsWith('-' + digest + '.aicalendar-backup'), 'damaged recovery file');
    }
  } else {
    assert.match(relative, /^(attachments\/[a-zA-Z0-9_-]+\/[a-f0-9]{64}\.png|daily-report-media\/[a-f0-9]{64}\.png|caldav-bridge\/(control|state)\.json|\.orbit-secrets\/[0-9a-f]{64}\.enc)$/, 'unrecognized synthetic asset');
  }
  copyFileSync(from, to, constants.COPYFILE_EXCL);
  sync(to);
}

export function copyAssets(source, destination, format, online = false) {
  assert.equal(checkLocation(source), checkLocation(destination));
  const files = format === 'legacy' ? legacy : ['orbit.db'];
  for (const name of files) guard(join(source, name));
  for (const name of readdirSync(source)) {
    const entry = join(source, name);
    if (files.includes(name)) continue;
    if (business.has(name)) {
      assert.ok(lstatSync(entry).isDirectory(), 'invalid business root');
      copyTree(entry, join(destination, name), name);
    } else if (name === 'application.log') guard(entry);
    else if (name === 'operations') {
      const lock = join(entry, 'data-writer');
      assert.ok(lstatSync(entry).isDirectory());
      assert.deepEqual(readdirSync(entry), ['data-writer']);
      assert.ok(lstatSync(lock).isDirectory());
      for (const file of readdirSync(lock)) {
        assert.match(file, /^[1-9]\d*\.(owner|released)$/);
        assert.ok(lstatSync(join(lock, file)).isFile());
      }
    } else if (online && format === 'native' && ['orbit.db-wal', 'orbit.db-shm'].includes(name)) guard(entry);
    else assert.fail('unknown entry or unresolved journal: ' + name);
  }
}

export function inspectSchema(source, orphan = false) {
  checkLocation(source);
  for (const file of legacy) {
    guard(join(source, file));
    for (const suffix of ['-wal', '-shm', '-journal']) absent(join(source, file + suffix));
  }
  return stores.map(name => {
    const db = new DatabaseSync(join(source, name + '.db'), { readOnly: true });
    try {
      validate(db, name === 'chat' && orphan ? previousViolation : []);
      if (name === 'chat') checkLibraryOwners(db);
      const objects = schema(db, 'main').map(row => ({ ...row }));
      return { name, objects };
    } finally { db.close(); }
  });
}

function transfer(target, source, groups, orphan, Driver, onTable) {
  const db = new Driver(target);
  try {
    db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=OFF');
    for (const from of new Set(groups.map(g => g.from))) {
      db.prepare('ATTACH DATABASE ? AS ' + from).run(join(source, from + '.db'));
    }
    copy(db, groups, orphan ? previousViolation : [], onTable);
    db.exec('PRAGMA foreign_keys=ON');
    validate(db, orphan ? previousViolation : []);
  } finally { db.close(); }
}

// Keep byte-preserving diagnostics separate from images usable by the
// application. The service probe deliberately seeds one immutable usage row.
// A matching count is insufficient: verify the table, columns, storage types,
// account and exact test bytes before allowing that diagnostic to continue.
function checkReadSafety(proof, stage, reverse, precisionFixture) {
  assert.equal(typeof precisionFixture, 'boolean', 'precisionFixture must be boolean');
  if (!precisionFixture && Object.keys(proof.risks).length === 0) return;
  if (precisionFixture === true) {
    assert.deepEqual(proof.risks, { orbit_ai_usage_events: { unsafeInteger: 2, embeddedNul: 1 } });
    assert.deepEqual(proof.riskColumns, { orbit_ai_usage_events: {
      input_tokens: { unsafeInteger: 1 }, output_tokens: { unsafeInteger: 1 }, model_id: { embeddedNul: 1 },
    } });
    const db = new DatabaseSync(join(stage, reverse ? 'chat.db' : 'orbit.db'), { readOnly: true });
    try {
      const row = db.prepare(`SELECT 1 AS exact FROM orbit_ai_usage_events
        WHERE id='precision' AND user_id='alpha' AND feature='fixture' AND provider_type='test' AND connection_id='isolated'
          AND typeof(model_id)='text' AND CAST(model_id AS BLOB)=?
          AND typeof(input_tokens)='integer' AND input_tokens=9007199254740993
          AND typeof(output_tokens)='integer' AND output_tokens=-9223372036854775808`)
        .get(Buffer.from('unicode 🌱\u0000tail'));
      assert.equal(row?.exact, 1, 'unexpected precision fixture');
    } finally { db.close(); }
    return;
  }
  const kinds = new Set();
  for (const counts of Object.values(proof.risks)) {
    for (const [kind, count] of Object.entries(counts)) if (count) kinds.add(kind);
  }
  throw Object.assign(new Error('blocked incompatible application reads: ' + [...kinds].sort().join(', ')),
    { code: 'UNSAFE_APPLICATION_READ', columns: proof.riskColumns });
}

export function migrate(source, destination, { manifest, Driver, origin, reverse = false, orphan = false, beforeVerify, progress, precisionFixture = false }) {
  const root = checkLocation(source);
  assert.equal(root, dirname(destination));
  assert.match(basename(destination), /^[a-z0-9-]+$/);
  absent(destination);
  const stage = join(root, 'staging-' + randomUUID());
  mkdirSync(stage, { mode: 0o700 });
  const lease = acquireDataDirectory(source);
  try {
    copyAssets(source, stage, reverse ? 'native' : 'legacy');
    lease.assertHeld();
    assert.deepEqual(manifest.map(s => s.name), stores);
    if (!reverse) {
      assert.deepEqual(inspectSchema(source, orphan), manifest);
      transfer(join(stage, 'orbit.db'), source, manifest.map(({ name, objects }) => ({ from: name, objects })), orphan, Driver, progress);
    } else {
      const db = new DatabaseSync(join(source, 'orbit.db'), { readOnly: true });
      try {
        validate(db, orphan ? previousViolation : []);
        checkLibraryOwners(db);
        const order = (a, b) => a.name.localeCompare(b.name);
        assert.deepEqual(schema(db, 'main').map(r => ({ ...r })).sort(order), manifest.flatMap(s => s.objects).sort(order));
      } finally { db.close(); }
      for (const { name, objects } of manifest) {
        transfer(join(stage, name + '.db'), source, [{ from: 'orbit', objects }], orphan && name === 'chat', Driver);
        progress?.(name);
      }
    }
    beforeVerify?.(stage);
    lease.assertHeld();
    const proof = audit(source, stage, { origin, leased: true });
    checkReadSafety(proof, stage, reverse, precisionFixture);
    sync(stage);
    lease.assertHeld();
    absent(destination);
    renameSync(stage, destination);
    sync(root);
    return proof;
  } finally { lease.release(); }
}

// This verifier enumerates both actual trees and compares their stored values outside Node.
export function audit(left, right, { boot = false, origin = null, leased = false, archive = null, generation = null, changes = [] } = {}) {
  assert.equal(checkLocation(left), checkLocation(right));
  if (origin) assert.equal(checkLocation(origin), dirname(left));
  const result = spawnSync('python3', ['-I', '-B', fileURLToPath(new URL('./inspect.py', import.meta.url))], {
    input: JSON.stringify({ left, right, boot, origin, leased, archive, generation, changes }), encoding: 'utf8', timeout: 240000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
