// Run on disposable synthetic images only. Byte equality does not imply that a
// JavaScript driver can safely return SQLite values to the business layer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox } from './sandbox.mjs';
import { inspectSchema, migrate } from './move.mjs';

process.env.NODE_ENV = 'test';
const { root, run } = sandbox();
const engine = process.env.ORBIT_BETTER_PATH ? 'better' : 'builtin';
const Driver = engine === 'better' ? createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
const origin = join(root, 'legacy');
mkdirSync(origin, { mode: 0o700 });
process.env.DATA_DIR = origin;
await run('legacy', 'seed');
const options = { origin, manifest: inspectSchema(origin), Driver };
const single = join(root, 'candidate');
const legacyFile = join(origin, 'chat.db');
const candidateFile = join(single, 'orbit.db');

function edit(file, sql) {
  const db = new DatabaseSync(file);
  try { db.exec(sql); } finally { db.close(); }
}

const initial = `INSERT INTO orbit_ai_usage_events(id,user_id,created_at,month,feature,provider_type,connection_id,model_id,
    input_tokens,output_tokens,provider_reported_cost,provider_reported_currency,estimated_currency,cost_status,pricing_snapshot_json)
    VALUES('read-boundary','alpha','2026-01-01','2026-01','fixture','test','synthetic','emoji 🌱',
    9007199254740991,-9007199254740991,0.125,X'0000FF',NULL,'unknown','{}')`;
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function refuse(source, reverse, name, statement, kind, column) {
  const file = reverse ? candidateFile : legacyFile;
  edit(file, statement);
  const before = digest(file);
  const dest = join(root, (reverse ? 'reverse-' : 'forward-') + name);
  assert.throws(() => migrate(source, dest, { ...options, reverse }), error =>
    error.code === 'UNSAFE_APPLICATION_READ' && error.message.includes(kind)
      && error.columns?.note_items?.[column]?.[kind] === 1
      && !error.message.includes('private-example') && !JSON.stringify(error.columns).includes('private-example'));
  assert.equal(existsSync(dest), false);
  assert.equal(digest(file), before);
  console.log(JSON.stringify({ engine, stage: reverse ? 'reverse' : 'forward', name, blocked: kind, retained: true }));
}

edit(legacyFile, initial);
edit(legacyFile, "INSERT INTO note_items(id,user_id,content,created_at,updated_at) VALUES('read-boundary','alpha','note','2026-01-01','2026-01-01')");
const suffix = " WHERE id='read-boundary'";
refuse(origin, false, 'nul', "UPDATE note_items SET content='private-example'||char(0)||'tail'" + suffix, 'embeddedNul', 'content');
edit(legacyFile, "UPDATE note_items SET content='emoji 🌱'" + suffix);
refuse(origin, false, 'positive', "UPDATE note_items SET content_revision=9007199254740992" + suffix, 'unsafeInteger', 'content_revision');
edit(legacyFile, "UPDATE note_items SET content_revision=9007199254740991" + suffix);
const rowid = new DatabaseSync(legacyFile, { readOnly: true });
let original;
try { original = rowid.prepare('SELECT rowid AS id FROM note_items' + suffix).get().id; }
finally { rowid.close(); }
assert.ok(Number.isSafeInteger(original));
refuse(origin, false, 'rowid', 'UPDATE note_items SET rowid=-9223372036854775808' + suffix, 'unsafeInteger', 'rowid');
edit(legacyFile, 'UPDATE note_items SET rowid=' + original + suffix);
refuse(origin, false, 'infinite', 'UPDATE note_items SET optimization_count=1e999' + suffix, 'nonFiniteReal', 'optimization_count');
edit(legacyFile, 'UPDATE note_items SET optimization_count=0' + suffix);
refuse(origin, false, 'invalid-text', "UPDATE note_items SET content=CAST(X'FF' AS TEXT)" + suffix, 'invalidUtf8', 'content');
edit(legacyFile, "UPDATE note_items SET content='emoji 🌱'" + suffix);
const wrongMode = join(root, 'wrong-mode');
assert.throws(() => migrate(origin, wrongMode, { ...options, precisionFixture: 'true' }), /precisionFixture must be boolean/);
assert.equal(existsSync(wrongMode), false);
const forward = migrate(origin, single, options);
assert.deepEqual(forward.risks, {});
refuse(single, true, 'negative', "UPDATE note_items SET optimization_count=-9007199254740992" + suffix, 'unsafeInteger', 'optimization_count');
edit(candidateFile, "UPDATE note_items SET optimization_count=-9007199254740991" + suffix);
refuse(single, true, 'nested-nul', "UPDATE note_items SET optimization_previous_content=char(0)||'private-example'" + suffix, 'embeddedNul', 'optimization_previous_content');
edit(candidateFile, "UPDATE note_items SET optimization_previous_content='recovered'" + suffix);
refuse(single, true, 'non-finite', 'UPDATE note_items SET content_revision=-1e999' + suffix, 'nonFiniteReal', 'content_revision');
edit(candidateFile, 'UPDATE note_items SET content_revision=9007199254740991' + suffix);
refuse(single, true, 'invalid-utf8', "UPDATE note_items SET content=CAST(X'C080' AS TEXT)" + suffix, 'invalidUtf8', 'content');
edit(candidateFile, "UPDATE note_items SET content='emoji 🌱'" + suffix);
const reverse = migrate(single, join(root, 'split'), { ...options, reverse: true });
assert.deepEqual(reverse.risks, {});
console.log(JSON.stringify({ engine, stage: 'safe-roundtrip', tables: Object.keys(reverse.tables).length,
  text: 'unicode', integers: 'both safe limits', zeroBytesInBlob: true, blocked: false }));

// A look-alike row has the same table, columns and counts as the diagnostic
// row but different bytes. It must not qualify for the service-only probe.
const lookalike = initial.replace("'read-boundary'", "'precision'")
  .replace("'synthetic','emoji 🌱'", "'isolated','unicode 🌱'||char(0)||'private-example'")
  .replace('9007199254740991,-9007199254740991', '9007199254740993,-9223372036854775808');
edit(legacyFile, lookalike);
const destination = join(root, 'lookalike');
const before = digest(legacyFile);
assert.throws(() => migrate(origin, destination, { ...options, precisionFixture: true }), /unexpected precision fixture/);
assert.equal(existsSync(destination), false);
assert.equal(digest(legacyFile), before);
console.log(JSON.stringify({ engine, stage: 'lookalike', blocked: 'non-fixture', retained: true }));
