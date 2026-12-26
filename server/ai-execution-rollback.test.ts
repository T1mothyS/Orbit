import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

Object.assign(process.env, { DATA_DIR: createTemporaryFixture('orbit-grant-return-'), NODE_ENV: 'test', APP_ENV: 'development',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', BACKUP_ENCRYPTION_KEY: 'synthetic-reentry' });

const db = await import('./db.js');
const { queryAll, run } = await import('./database/connection.js');
const { queueGrant } = await import('./ai-authorization.js');
const { inspectAiExecutionRollback } = await import('./ai-execution-rollback.js');
const { rehearseAiExecutionRollback } = await import('./ai-execution-rollback.fixture.js');
await db.initDb();

const time = new Date().toISOString();
function account() {
  const id = randomUUID();
  db.createUser({ id, email: id + '@example.invalid', role: 'user', disabled: 0, password_hash: 'fixture',
    created_at: time, updated_at: time });
  return id;
}
const grant = (uid: string) => queueGrant(uid, 'workbuddy', 'workbuddy', 'test-model', 'fixture-version');
function add(uid: string, state: string, metadata = JSON.stringify(grant(uid))) {
  const id = randomUUID();
  run(`INSERT INTO orbit_requests(id,user_id,conversation_id,state,body,created_at,execution_meta)
    VALUES(?,?,?,?,'{}',?,?)`, [id, uid, randomUUID(), state, time, metadata]);
  return id;
}
function rows() {
  return queryAll('SELECT * FROM orbit_requests ORDER BY user_id,id');
}
function accounts() {
  return queryAll('SELECT * FROM users ORDER BY id');
}
const retire = () => rehearseAiExecutionRollback('retire-in-copy');

test('the downgrade preview rejects active, unrecognized and incomplete work without changing any account', () => {
  const uid = account();
  const unknown = [{}, { ...grant(uid), issuedAiGeneration: '0' }, { ...grant(uid), issuedAiGeneration: 1 },
    { ...grant(uid), issuedAiGeneration: -1 }, { ...grant(uid), providerCredentialVersion: 'invalid' }];
  const good = JSON.stringify(grant(uid));
  const before = accounts();
  for (const [state, meta] of [
    ['running', good], ['queued', good], ['future', good], ['interrupted', '{'],
    ...unknown.map(value => ['cancelled', JSON.stringify(value)]),
  ]) {
    const id = add(uid, state, meta);
    assert.equal(inspectAiExecutionRollback().compatible, false);
    assert.throws(retire, /在途或无法核实/);
    assert.deepEqual(accounts(), before);
    run("UPDATE orbit_requests SET state='completed' WHERE id=?", [id]);
  }
  add(randomUUID(), 'partial', good);
  assert.throws(retire, /在途或无法核实/);
  assert.deepEqual(accounts(), before);
  run("UPDATE orbit_requests SET state='completed' WHERE state='partial'");
  assert.equal(inspectAiExecutionRollback().compatible, true);
});

test('a rehearsal retires only affected accounts once, keeps requests intact and rolls back the whole change on error', async () => {
  const a = account(), b = account(), c = account();
  const issued = [a,b,c].map(grant);
  add(a, 'failed');
  add(a, 'partial');
  add(b, 'cancelled');
  add(b, 'interrupted');
  add(c, 'completed');
  const before = accounts(), priorRows = rows();
  const preview = rehearseAiExecutionRollback();
  assert.deepEqual(preview, { active: 0, legacyReplayable: 0, guardedReplayable: 4, pendingRetirement: 4, compatible: false });
  assert.deepEqual(accounts(), before);
  assert.deepEqual(rows(), priorRows);
  run(`CREATE TRIGGER refuse_retirement AFTER UPDATE OF ai_generation ON users
    BEGIN SELECT RAISE(ABORT,'simulated storage rejection'); END`);
  try { assert.throws(retire, /simulated storage rejection/); }
  finally { run('DROP TRIGGER refuse_retirement'); }
  assert.deepEqual(accounts(), before);
  assert.deepEqual(rows(), priorRows);
  assert.deepEqual(retire(), { ...preview, pendingRetirement: 0, compatible: true });
  const saved = accounts();
  await db.initDb();
  assert.equal(retire().compatible, true);
  assert.deepEqual(accounts(), saved);
  assert.deepEqual(rows(), priorRows);
  for (const [i, uid] of [a,b].entries()) {
    assert.equal(grant(uid).issuedAiGeneration, issued[i].issuedAiGeneration + 1);
    assert.notEqual(grant(uid).providerCredentialVersion, issued[i].providerCredentialVersion);
    assert.equal(db.getUserById(uid)?.auth_version, 0);
  }
  assert.deepEqual(grant(c), issued[2]);
});
