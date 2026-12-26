import assert from 'node:assert/strict';
import { fstatSync, readSync, statfsSync, writeSync } from 'node:fs';
import { queryOne, run } from '../../server/database/connection.ts';
import { executeOnce, lookupOperation, operationDigest, prepareOperation } from '../../server/operation-service.ts';
import { DurabilityUnknown } from '../../server/persistence.ts';
import { getSchedule, updateSchedule } from '../../server/schedule-store.ts';

function exchange(signal) {
  assert.ok(fstatSync(4).isFIFO() && fstatSync(5).isFIFO());
  assert.equal(writeSync(5, signal), 1);
  const reply = Buffer.alloc(1);
  assert.equal(readSync(4, reply), 1);
  assert.equal(reply.toString(), signal);
}

function classify(error) {
  for (let e = error; e; e = e.cause) {
    if (e.code === 'ENOSPC') return 'ENOSPC';
    if (e.code === 'SQLITE_FULL' || e.errcode === 13) return 'SQLITE_FULL';
  }
  throw error;
}

export function volumeScenario({ task, directory, payload: { fixture, engine }, maintenance }) {
  const id = 'space-unavailable';
  const key = ['alpha', 'synthetic-volume', id];
  const content = JSON.stringify({ payload: 'x'.repeat(4 * 1024 ** 2) });
  const digest = operationDigest({ target: fixture.keep, content });
  const receipt = () => lookupOperation(...key, digest);
  const marker = () => queryOne('SELECT metadata FROM orbit_activity_events WHERE id=? AND user_id=?', [id, 'alpha']);
  const result = { proof: 'stored-once' };
  let calls = 0, stage;
  const apply = () => executeOnce(...key, () => {
    calls++;
    assert.equal(updateSchedule(fixture.keep, { title: 'Revised' }).title, 'Revised');
    stage = 'event';
    run(`INSERT INTO orbit_activity_events(id,user_id,kind,source_id,occurred_at,metadata)
      VALUES(?,'alpha','synthetic','fixture','2031-05-01',?)`, [id, content]);
    stage = 'decision';
    return result;
  }, digest);
  function verify(committed) {
    const observed = receipt();
    assert.equal(observed.recorded, true);
    assert.equal(observed.state, committed ? 'committed' : 'uncommitted');
    if (committed) assert.deepEqual(observed.result, result);
    assert.equal(getSchedule(fixture.neighbor).title, 'Other owner');
    assert.equal(getSchedule(fixture.keep).title, committed ? 'Revised' : 'Original');
    if (committed) assert.ok(marker()?.metadata === content);
    else assert.equal(marker(), undefined);
    assert.equal(queryOne('PRAGMA integrity_check').integrity_check, 'ok');
    return observed.state;
  }
  if (task === 'volume-prime') {
    assert.equal(receipt().recorded, false);
    prepareOperation(...key, digest);
    return { state: verify(false) };
  }
  verify(task === 'volume-check');
  if (task === 'volume-attempt') {
    exchange('F');
    let error, remaining;
    try {
      const fs = statfsSync(directory);
      remaining = fs.bavail * fs.bsize;
      assert.ok(remaining >= 0 && remaining < 4 * 1024 ** 2);
      try { apply(); } catch (cause) { error = cause; }
      assert.equal(calls, 1);
      assert.ok(error, 'write unexpectedly succeeded');
      assert.ok(stage === 'event' || stage === 'decision', 'schedule update must precede the failure');
      assert.equal(classify(error), engine === 'legacy' ? 'ENOSPC' : 'SQLITE_FULL');
      if (error instanceof DurabilityUnknown) {
        assert.equal(error.operationId, id);
        assert.throws(receipt, DurabilityUnknown);
        assert.throws(apply, e => e instanceof DurabilityUnknown || e instanceof maintenance.MaintenanceError);
        assert.equal(calls, 1);
        assert.ok(maintenance.maintenanceStatus().restartRequired);
      } else {
        assert.equal(receipt().state, 'uncommitted');
        assert.equal(getSchedule(fixture.keep).title, 'Original');
        assert.equal(marker(), undefined);
      }
    } finally { exchange('R'); }
    const blocked = error instanceof DurabilityUnknown;
    if (!blocked) verify(false);
    return { failure: classify(error), blocked, remaining, stage };
  }
  if (task === 'volume-reopen') return { state: verify(false) };
  assert.ok(task === 'volume-retry' || task === 'volume-check');
  assert.deepEqual(apply(), result);
  assert.deepEqual(apply(), result);
  assert.equal(calls, task === 'volume-retry' ? 1 : 0);
  return { state: verify(true), calls };
}
