import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';

const fixture = fileURLToPath(new URL('./persistence-boundaries.fixture.ts', import.meta.url));
const SQL = await initSqlJs();
const undo = '.persistence-undo.json';
const witness = '.persistence-undo.active';
const restore = '.system-restore.json';
const opId = '10000000-0000-4000-8000-000000000001';
const restoreId = '10000000-0000-4000-8000-000000000002';

function directory(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-1b4-boundary-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'operations'));
  fs.writeFileSync(path.join(root, 'operations', 'synthetic-boundaries'), 'test');
  return root;
}

function run(t: TestContext, root: string, phase: string, fault: string) {
  const child = spawnSync(process.execPath, ['--import', 'tsx', fixture, phase, fault], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot,
      DATA_DIR: root, APP_ENV: 'development', NODE_ENV: 'test', PORT: '0', BACKGROUND_JOBS_ENABLED: 'false',
      BACKUP_ENCRYPTION_KEY: 'synthetic-restore-boundary-archive', ORBIT_CREDENTIALS_ENCRYPTION_KEY: 'synthetic-restore-boundary-vault' },
    encoding: 'utf8', timeout: 20000,
  });
  if (child.error) throw child.error;
  const message = child.stderr + child.stdout;
  t.diagnostic(phase + ' ' + fault + ' ' + child.status + '/' + child.signal + '\n' + message);
  return {
    ...child,
    logs: message,
    evidence: child.stdout.split('\n').filter(line => line.startsWith('EVIDENCE '))
      .map(line => JSON.parse(line.slice(9))),
  };
}

function query(root: string, name: string, sql: string) {
  const db = new SQL.Database(fs.readFileSync(path.join(root, name)));
  const query = db.prepare(sql);
  const rows: Record<string, unknown>[] = [];
  try {
    while (query.step()) rows.push(query.getAsObject());
    return rows;
  } finally { query.free(); db.close(); }
}

function readGeneration(root: string, name: string) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const matrix = [
  { fault: 'journal-create', result: 'uncommitted', marker: null },
  { fault: 'journal-write-kill', result: 'uncommitted', marker: null, killed: true },
  { fault: 'journal-fsync', result: 'uncommitted', marker: null },
  { fault: 'witness-write-kill', result: 'uncommitted', marker: 'prepared', killed: true },
  { fault: 'short-witness', result: 'uncommitted', marker: 'prepared', unknown: true },
  { fault: 'witness-fsync', result: 'uncommitted', marker: 'prepared', unknown: true },
  { fault: 'witness-directory-fsync', result: 'uncommitted', marker: 'prepared', unknown: true },
  { fault: 'witness-unlink', result: 'committed', marker: 'committed' },
  { fault: 'witness-unlink-sync', result: 'committed', marker: 'committed' },
  { fault: 'db-write', result: 'uncommitted', marker: null },
  { fault: 'db-fsync', result: 'uncommitted', marker: null },
  { fault: 'short-prepared', result: 'uncommitted', marker: null },
  { fault: 'short-db', result: 'uncommitted', marker: null },
  { fault: 'short-committed', result: 'uncommitted', marker: null },
  { fault: 'short-rollback', result: 'uncommitted', marker: 'prepared', unknown: true },
  { fault: 'mismatch-before', result: 'uncommitted', marker: 'prepared', unknown: true },
  { fault: 'before-rename-kill', result: 'uncommitted', marker: 'prepared', killed: true },
  { fault: 'db-directory-fsync', result: 'uncommitted', marker: 'prepared', unknown: true },
  { fault: 'after-rename-kill', result: 'uncommitted', marker: 'prepared', killed: true },
  { fault: 'decision-fsync', result: 'committed', marker: 'committed', unknown: true },
  { fault: 'journal-unlink', result: 'committed', marker: 'committed' },
  { fault: 'journal-unlink-sync', result: 'committed', marker: null },
] as const;

for (const entry of matrix) {
  test('undo boundary · ' + entry.fault, { skip: process.platform === 'win32' }, t => {
    const root = directory(t);
    const child = run(t, root, 'fault', entry.fault);
    assert.match(child.logs, /INJECTED|SIGKILL/);
    const killed = 'killed' in entry;
    const unknown = 'unknown' in entry;
    if (killed) assert.equal(child.signal, 'SIGKILL', child.logs);
    else {
      assert.equal(child.status, 0, child.logs);
      const status = child.evidence[0];
      if (unknown) {
        assert.equal(status.code, 'ORBIT_DURABILITY_UNKNOWN');
        assert.equal(status.operationId, opId);
        assert.equal(status.mode, 'FAILED_SAFE');
        assert.equal(status.writable, false);
        assert.equal(child.evidence[1].repeated.code, 'ORBIT_DURABILITY_UNKNOWN');
      } else {
        assert.equal(status.result, entry.result === 'committed' ? 'committed' : 'error');
        if (entry.result === 'committed') assert.equal(status.writable, false);
      }
    }
    assert.equal(readGeneration(root, undo)?.phase ?? null, entry.marker);
    assert.equal(readGeneration(root, restore), null);
    if (entry.fault === 'journal-write-kill') {
      assert(fs.readdirSync(root).some(name => name.startsWith(undo + '.pending-')));
    }
    if (entry.fault === 'witness-write-kill') {
      assert(fs.readdirSync(root).some(name => name.startsWith(witness + '.pending-')));
    }
    const visible = query(root, 'schedule.db', "SELECT id FROM schedules WHERE id = 'business'");
    const rawReceipt = query(root, 'chat.db', "SELECT state FROM operation_results WHERE operation_id = '" + opId + "'");
    t.diagnostic('Direct disk before restart ' + JSON.stringify({ visible, rawReceipt, marker: entry.marker }));
    const restarted = run(t, root, 'recover', entry.fault);
    assert.equal(restarted.status, 0, restarted.logs);
    const state = restarted.evidence[0];
    const committed = entry.result === 'committed';
    assert.equal(state.state, entry.result);
    assert.equal(state.schedule, committed);
    assert.equal(state.completion, committed ? 1 : 0);
    assert.equal(state.next, true);
    assert.equal(state.forbidden, false);
    if (committed) {
      assert.deepEqual(state.repeat, { id: 'business' });
      assert.equal(state.conflict.code, 'ORBIT_OPERATION_CONFLICT');
    }
    assert.equal(readGeneration(root, undo), null);
    assert.equal(fs.existsSync(path.join(root, witness)), false);
    assert(!fs.readdirSync(root).some(name => name.startsWith(undo + '.pending-')));
    assert(!fs.readdirSync(root).some(name => name.startsWith(witness + '.pending-')));
    assert.equal(query(root, 'schedule.db', "SELECT id FROM schedules WHERE id = 'business'").length, committed ? 1 : 0);
    assert.equal(query(root, 'activity.db', "SELECT id FROM completion_records WHERE source_id = 'business'").length, committed ? 1 : 0);
  });
}

const images = (root: string) => Object.fromEntries([undo, witness, 'chat.db', 'schedule.db', 'activity.db', 'reminder.db']
  .map(name => [name, fs.existsSync(path.join(root, name)) ? createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex') : null]));

for (const fault of ['missing-kill', 'missing-during', 'drop-rollback', 'replace-prepared', 'mismatch-after',
  'lost-entry', 'lost-phase', 'lost-witness', 'other-witness']) {
  test('undo stops without changing conflicting files · ' + fault, { skip: process.platform === 'win32' }, t => {
    const root = directory(t);
    const edit = ['lost-entry', 'lost-phase', 'lost-witness', 'other-witness'].includes(fault);
    const child = run(t, root, 'fault', edit ? 'before-decision-kill' : fault);
    if (edit || fault === 'missing-kill') assert.equal(child.signal, 'SIGKILL', child.logs);
    else {
      assert.equal(child.status, 0, child.logs);
      assert.match(child.logs, /INJECTED/);
      assert.equal(child.evidence[0].code, 'ORBIT_DURABILITY_UNKNOWN');
      assert.equal(child.evidence[0].writable, false);
      assert.equal(child.evidence[0].operationId, opId);
    }
    if (edit) {
      const record = readGeneration(root, undo);
      assert.equal(record.phase, 'prepared');
      if (fault === 'lost-witness') fs.unlinkSync(path.join(root, witness));
      else if (fault === 'other-witness') {
        fs.unlinkSync(path.join(root, witness));
        fs.copyFileSync(path.join(root, undo), path.join(root, witness));
      } else {
        if (fault === 'lost-entry') delete record.files['schedule.db'];
        else record.phase = 'committed';
        fs.writeFileSync(path.join(root, undo), JSON.stringify(record));
      }
    }
    const before = images(root);
    const restart = run(t, root, 'recover', fault);
    assert.equal(restart.status, 72, restart.logs);
    assert.match(restart.evidence[0].message, /持久化/);
    assert.deepEqual(images(root), before);
  });
}

test('startup leaves an unrelated valid SQLite generation and its prepared journal untouched', { skip: process.platform === 'win32' }, t => {
  const root = directory(t);
  const child = run(t, root, 'fault', 'after-rename-kill');
  assert.equal(child.signal, 'SIGKILL');
  const markerBefore = fs.readFileSync(path.join(root, undo));
  const stray = new SQL.Database();
  stray.run('CREATE TABLE unrelated(id TEXT)');
  const bytes = Buffer.from(stray.export());
  stray.close();
  fs.writeFileSync(path.join(root, 'schedule.db'), bytes);
  const restarting = run(t, root, 'recover', 'after-rename-kill');
  assert.equal(restarting.status, 72, restarting.logs);
  assert.match(restarting.evidence[0].message, /持久化日志与数据库.*不一致/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'schedule.db')), bytes);
  assert.deepEqual(fs.readFileSync(path.join(root, undo)), markerBefore);
});

test('startup retains the prepared journal and database when the undo image digest disagrees', { skip: process.platform === 'win32' }, t => {
  const root = directory(t);
  assert.equal(run(t, root, 'fault', 'after-rename-kill').signal, 'SIGKILL');
  const marker = readGeneration(root, undo);
  const before = Buffer.from(marker.files['schedule.db'].before, 'base64');
  before[before.length - 1] ^= 1;
  marker.files['schedule.db'].before = before.toString('base64');
  const markerBytes = Buffer.from(JSON.stringify(marker));
  fs.writeFileSync(path.join(root, undo), markerBytes);
  const live = fs.readFileSync(path.join(root, 'schedule.db'));
  const recheck = run(t, root, 'recover', 'after-rename-kill');
  assert.equal(recheck.status, 72, recheck.logs);
  assert.match(recheck.evidence[0].message, /撤回镜像摘要不一致/);
  assert.deepEqual(fs.readFileSync(path.join(root, undo)), markerBytes);
  assert.deepEqual(fs.readFileSync(path.join(root, 'schedule.db')), live);
});

for (const fault of ['restore-unlink', 'restore-unlink-sync', 'restore-unlink-sync-reappears', 'restore-kill']) {
  test('restore marker · ' + fault, { skip: process.platform === 'win32' }, t => {
    const root = directory(t);
    const child = run(t, root, 'fault', fault);
    assert.match(child.logs, /INJECTED|SIGKILL/);
    if (fault === 'restore-kill') {
      assert.equal(child.signal, 'SIGKILL');
      assert.equal(readGeneration(root, restore).phase, 'prepared');
    } else {
      assert.equal(child.status, 0, child.logs);
      if (fault.startsWith('restore-unlink-sync')) {
        assert.equal(child.evidence[0].code, 'ORBIT_DURABILITY_UNKNOWN');
        assert.equal(child.evidence[0].operationId, restoreId);
        assert.equal(child.evidence[0].mode, 'FAILED_SAFE');
        assert.equal(readGeneration(root, restore), null);
        if (fault.endsWith('reappears')) {
          // Simulate the other directory view a reboot could reveal, without
          // attributing a function-level error injection to physical power loss.
          fs.copyFileSync(path.join(root, 'operations', 'observed-restore-marker'), path.join(root, restore));
          assert.equal(readGeneration(root, restore).phase, 'committed');
        }
      } else {
        assert.equal(child.evidence[0].result, 'committed');
        assert.equal(readGeneration(root, restore).phase, 'committed');
      }
    }
    const restarted = run(t, root, 'recover', fault);
    assert.equal(restarted.status, 0, restarted.logs);
    const committed = fault !== 'restore-kill';
    assert.equal(restarted.evidence[0].state, committed ? 'committed' : 'uncommitted');
    assert.equal(restarted.evidence[0].mode, 'MAINTENANCE');
    assert.equal(restarted.evidence[0].next, true);
    assert.equal(readGeneration(root, restore), null);
    assert.equal(fs.readFileSync(path.join(root, 'attachments', 'proof.txt'), 'utf8'), committed ? 'snapshot' : 'live');
    assert.equal(query(root, 'schedule.db', "SELECT id FROM schedules WHERE id = 'live-only'").length, committed ? 0 : 1);
  });
}

test('HTTP with uncertain commit returns the original ID and blocks repeat execution until recovery', { skip: process.platform === 'win32' }, t => {
  const root = directory(t);
  const child = run(t, root, 'http', 'decision-fsync');
  assert.equal(child.status, 0, child.logs);
  const evidence = child.evidence[0];
  assert.equal(evidence.status, 503);
  assert.equal(evidence.body.code, 'ORBIT_DURABILITY_UNKNOWN');
  assert.equal(evidence.body.operationId, evidence.expectedId);
  assert.equal(evidence.ready, 503);
  assert.equal(evidence.lookup, 503);
  assert.equal(evidence.repeated, 503);
  assert.equal(evidence.mode, 'FAILED_SAFE');
  assert.equal(readGeneration(root, undo).phase, 'committed');
  const recovered = run(t, root, 'http-recheck', evidence.expectedId);
  assert.equal(recovered.status, 0, recovered.logs);
  const recoveredHttp = recovered.evidence[0];
  assert.equal(recoveredHttp.lookup.state, 'committed');
  assert.equal(recoveredHttp.foreign.state, 'durability_unknown');
  assert.equal(recoveredHttp.foreign.result, undefined);
  assert.deepEqual(recoveredHttp.repeat, recoveredHttp.lookup.result);
  assert.equal(recoveredHttp.conflict, 409);
  assert.equal(recoveredHttp.conflictBody.code, 'ORBIT_OPERATION_CONFLICT');
  const rows = query(root, 'chat.db', "SELECT state,operation_id FROM operation_results WHERE scope = 'ai-import'");
  assert.deepEqual(rows, [{ state: 'committed', operation_id: evidence.expectedId }]);
  assert.equal(query(root, 'schedule.db', "SELECT id FROM schedules WHERE title = 'synthetic operation'").length, 1);
});

test('a missing operation receipt remains unknown', t => {
  const root = directory(t);
  const recovered = run(t, root, 'recover', randomUUID());
  assert.equal(recovered.status, 0, recovered.logs);
  assert.equal(recovered.evidence[0].state, 'durability_unknown');
  const bytes = fs.readFileSync(path.join(root, 'schedule.db'));
  t.diagnostic('Verified disk SHA-256 ' + createHash('sha256').update(bytes).digest('hex'));
});
