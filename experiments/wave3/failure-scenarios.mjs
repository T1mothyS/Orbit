import assert from 'node:assert/strict';
import { statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { executeWithoutSave, queryOne, run, runTransaction } from '../../server/database/connection.ts';
import { executeOnce, lookupOperation, operationDigest, prepareOperation } from '../../server/operation-service.ts';
import { DurabilityUnknown } from '../../server/persistence.ts';

const journal = name => ['alpha', 'simulated-work', name];
const marker = name => queryOne('SELECT id FROM orbit_activity_events WHERE id=?', [name]);
const save = name => run(`INSERT INTO orbit_activity_events(id,user_id,kind,source_id,occurred_at,metadata)
  VALUES(?,'alpha','synthetic','fixture','2031-05-01','{}')`, [name]);
function crash(stage) {
  writeSync(2, 'boundary ' + stage + '\n');
  process.kill(process.pid, 'SIGKILL');
}

function writerConflict(path, Driver, native) {
  const second = new Driver(path);
  const previous = native.inspect().busy;
  try {
    second.exec('BEGIN IMMEDIATE');
    assert.throws(() => save('blocked-writer'), /database is locked/);
    assert.equal(native.inspect().busy, previous + 1);
    assert.equal(marker('blocked-writer'), undefined);
    second.exec('ROLLBACK');
    save('after-busy');
    assert.equal(marker('after-busy').id, 'after-busy');
  } finally { second.close(); }
}

function largeWrite(native) {
  const pages = queryOne('PRAGMA page_count').page_count;
  const initial = queryOne('PRAGMA max_page_count').max_page_count;
  assert.equal(queryOne('PRAGMA max_page_count=' + pages).max_page_count, pages);
  try {
    assert.throws(() => native.withPersistenceTransaction(() => {
      save('disk-limit');
      run("UPDATE orbit_activity_events SET metadata=zeroblob(8388608) WHERE id='disk-limit'");
    }), e => e.code === 'SQLITE_FULL' || e.errcode === 13);
    assert.equal(marker('disk-limit'), undefined);
  } finally { assert.equal(queryOne('PRAGMA max_page_count=' + initial).max_page_count, initial); }
  assert.equal(queryOne('PRAGMA integrity_check').integrity_check, 'ok');
}

function conflictAtApplicationLevel() {
  const busy = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    `import { acquireDataDirectory } from './server/runtime/data-directory-lock.ts';
     import assert from 'node:assert/strict';
     assert.throws(() => acquireDataDirectory(), /DATA_DIR_LOCK_BUSY/);`],
  { timeout: 15000, encoding: 'utf8' });
  assert.equal(busy.status, 0, busy.stderr);
}

async function rejectAsyncTransaction(native) {
  let entered = false;
  assert.throws(() => native.withPersistenceTransaction(async () => {
    entered = true;
    save('before-await');
    await Promise.resolve();
    save('after-await');
  }), /异步回调/);
  await new Promise(setImmediate);
  assert.equal(entered, false);
  let continuation;
  assert.throws(() => native.withPersistenceTransaction(() => {
    save('before-thenable');
    continuation = Promise.resolve().then(() => save('after-thenable'));
    return continuation;
  }), /异步回调/);
  await assert.rejects(continuation, /异步回调/);
  for (const id of ['before-await', 'after-await', 'before-thenable', 'after-thenable']) {
    assert.equal(marker(id), undefined);
  }
  save('still-synchronous');
  assert.ok(marker('still-synchronous'));
  assert.throws(() => runTransaction(async () => {
    entered = true;
    await Promise.resolve();
    save('direct-late');
  }), /异步回调/);
  await new Promise(setImmediate);
  assert.ok(!entered && !marker('direct-late'));
  assert.throws(() => runTransaction(() => {
    executeWithoutSave("UPDATE orbit_activity_events SET id='direct' WHERE id='still-synchronous'");
    save('direct-run');
    continuation = Promise.resolve().then(() => save('after-direct'));
    return continuation;
  }), /异步回调/);
  await assert.rejects(continuation, /异步回调/);
  assert.ok(marker('still-synchronous') && !marker('direct') && !marker('direct-run') && !marker('after-direct'));
  assert.equal(runTransaction(() => {
    continuation = Promise.resolve().then(() => save('detached'));
    save('direct-ok');
    return 18;
  }), 18);
  await assert.rejects(continuation, /异步回调/);
  assert.ok(marker('direct-ok') && !marker('detached'));
}

export async function failureScenario({ directory, task, payload, native, maintenance }) {
  const path = join(directory, 'orbit.db');
  const { engine, phase } = payload;
  if (task === 'faults') {
    const Driver = engine === 'builtin' ? DatabaseSync : createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH);
    conflictAtApplicationLevel();
    writerConflict(path, Driver, native);
    largeWrite(native);
    await rejectAsyncTransaction(native);
    assert.ok(statSync(path + '-wal').size);
    const initial = maintenance.maintenanceStatus();
    assert.equal(initial.state, 'NORMAL');
    let release, drained = false;
    const writer = maintenance.runWriter(() => new Promise(resolve => { release = resolve; }));
    const exclusive = maintenance.withExclusiveStorage(() => { drained = true; });
    assert.equal(drained, false);
    assert.throws(() => maintenance.runWriter(() => save('forbidden')), maintenance.MaintenanceError);
    release();
    await Promise.all([writer, exclusive]);
    assert.ok(drained && !marker('forbidden'));
    return { busy: true, full: true, locked: true, drained, rejectedAsync: true };
  }
  if (task === 'unknown') {
    if (phase === 'committed-unknown') {
      const args = journal(phase);
      const digest = operationDigest({ phase });
      prepareOperation(...args, digest);
      native.loseNextResponse(phase);
      assert.throws(() => executeOnce(...args, () => {
        save(phase);
        return { proof: phase };
      }, digest), e => e instanceof DurabilityUnknown && e.operationId === phase);
      assert.throws(() => marker(phase), DurabilityUnknown);
      assert.throws(() => save('unconfirmed'), e => e instanceof DurabilityUnknown || e instanceof maintenance.MaintenanceError);
      assert.ok(maintenance.maintenanceStatus().restartRequired);
      return { blocked: true };
    }
    const abort = () => { throw new DurabilityUnknown(new Error('unknown outside SQLite'), phase); };
    assert.throws(() => native.withPersistenceTransaction(() => {
      save(phase);
      if (phase === 'nested') native.withPersistenceTransaction(abort, phase);
      else abort();
    }, phase), e => e instanceof DurabilityUnknown && e.operationId === phase);
    assert.throws(() => marker(phase), DurabilityUnknown);
    assert.throws(() => save('unconfirmed'), e => e instanceof DurabilityUnknown || e instanceof maintenance.MaintenanceError);
    assert.ok(maintenance.maintenanceStatus().restartRequired);
    return { blocked: true };
  }
  if (task === 'after-unknown') {
    assert.equal(marker(phase), undefined);
    assert.equal(marker('unconfirmed'), undefined);
    return { rolledBack: true };
  }
  const args = journal(phase);
  const digest = operationDigest({ phase });
  if (task === 'check-split') {
    assert.equal(lookupOperation(...args, digest).state, 'committed');
    assert.equal(marker(phase).id, phase);
    assert.deepEqual(executeOnce(...args, () => assert.fail('replayed'), digest), { proof: phase });
    return { verified: true };
  }
  if (task === 'crash') {
    prepareOperation(...args, digest);
    executeOnce(...args, () => {
      save(phase);
      if (phase === 'before-commit') crash(phase);
      return { proof: phase };
    }, digest);
    crash(phase);
  }
  if (task === 'recover') {
    assert.equal(marker('unconfirmed'), undefined);
    const before = phase === 'before-commit';
    assert.equal(lookupOperation(...args, digest).state, before ? 'uncommitted' : 'committed');
    assert.equal(Boolean(marker(phase)), !before);
    let attempts = 0;
    for (let i = 0; i < 2; ++i) {
      assert.deepEqual(executeOnce(...args, () => {
        attempts++;
        save(phase);
        return { proof: phase };
      }, digest), { proof: phase });
    }
    assert.equal(attempts, before ? 1 : 0);
    assert.ok(marker(phase));
    return { attempts };
  }
  assert.fail('unexpected phase');
}
