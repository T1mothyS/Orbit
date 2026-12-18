import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';

const fixture = fileURLToPath(new URL('./admin-account.fixture.ts', import.meta.url));
const SQL = await initSqlJs();
const operationId = '85000000-0000-4000-8000-000000000001';
const accountA = 'AccountA';
const accountB = 'AccountB';
const realFaults = ['normal', 'second', 'third', 'pre-commit', 'unknown', 'after-commit', 'cleanup-error', 'cleanup-kill'] as const;

function directory(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-account-fault-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'operations'));
  fs.writeFileSync(path.join(root, 'operations', 'synthetic-admin-account'), 'test');
  return root;
}

function run(t: TestContext, root: string, phase: string, action: string, fault: string) {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP, PORT: '0', DATA_DIR: root,
    NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false',
    BACKUP_ENCRYPTION_KEY: 'synthetic-account-backup', ORBIT_CREDENTIALS_ENCRYPTION_KEY: 'synthetic-credential-vault' };
  const child = spawnSync(process.execPath, ['--import', 'tsx', fixture, phase, action, fault], {
    env, encoding: 'utf8', timeout: 30000,
  });
  if (child.error) throw child.error;
  const text = child.stdout + child.stderr;
  const lines = text.split('\n').filter(line => line.startsWith('EVIDENCE '));
  t.diagnostic(phase + ' ' + action + '/' + fault + ': ' + child.status + '/' + child.signal + '\n' +
    text.split('\n').filter(line => /^(INJECTED |SIGKILL |EVIDENCE )/.test(line)).join('\n'));
  return { status: child.status, signal: child.signal, text, evidence: lines.map(line => JSON.parse(line.slice(9))).at(-1) };
}

function query(root: string, file: string, sql: string, args: string[]) {
  const db = new SQL.Database(fs.readFileSync(path.join(root, file)));
  const statement = db.prepare(sql);
  try {
    statement.bind(args);
    const rows: Record<string, unknown>[] = [];
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally { statement.free(); db.close(); }
}

function vaultPath(root: string, uid: string) {
  return path.join(root, '.orbit-secrets', createHash('sha256').update('chatgpt\0' + uid).digest('hex') + '.enc');
}

function inspect(root: string, uid: string) {
  const select = (store: string, table: string) => query(root, store + '.db', 'SELECT * FROM ' + table + ' WHERE user_id=?', [uid]);
  return {
    schedules: select('schedule', 'schedules'),
    reminders: select('reminder', 'reminder_tasks'),
    activity: select('activity', 'completion_records'),
    reports: select('activity', 'daily_reports'),
    attachments: select('activity', 'attachments'),
    history: select('chat', 'ai_schedule_messages'),
    messages: query(root, 'chat.db', 'SELECT * FROM messages WHERE session_id=?', [uid + '-session']),
    receipts: select('chat', 'operation_results'),
    tokens: select('chat', 'daily_report_tokens'),
    profiles: select('chat', 'orbit_profiles'),
    account: query(root, 'chat.db', `SELECT id,role,disabled,auth_version,preferred_model,password_hash,admin_shared_api_enabled
      FROM users WHERE id=?`, [uid]),
    credential: fs.existsSync(vaultPath(root, uid)),
  };
}

function assertAccount(root: string, uid: string, outcome: 'preserved' | 'delete' | 'clear', cleaned = true) {
  const record = inspect(root, uid);
  const alive = outcome === 'preserved';
  assert.equal(record.schedules.length, alive ? 2 : 0, uid + ' manual and linked schedules');
  if (alive) {
    assert.equal(record.schedules.filter(row => row.id === uid + '-schedule').length, 1);
    assert.equal(record.schedules.filter(row => row.repeat_rule === 'reminder-linked').length, 1);
  }
  for (const rows of [record.reminders, record.activity, record.reports, record.history, record.messages, record.receipts]) {
    assert.equal(rows.length, Number(alive), uid + ' owner rows');
  }
  assert.equal(record.attachments.length, alive ? (uid === accountA ? 6 : 2) : 0, uid + ' attachments');
  assert.equal(record.account.length, Number(outcome !== 'delete'));
  assert.equal(record.tokens.length, Number(outcome !== 'delete'));
  if (record.account[0]) {
    assert.equal(record.account[0].auth_version, 7);
    assert.equal(record.account[0].preferred_model, 'test-model');
    assert.equal(record.account[0].password_hash, 'synthetic-password-hash');
  }
  if (alive || cleaned) assert.equal(record.credential, alive);
  return record;
}

function assertFiles(root: string, targetCleaned: boolean) {
  for (const name of ['attachments/AccountB/own.pdf', 'attachments/AccountA/shared.pdf',
    'attachments/AccountA/linked.pdf', 'operations/proof-outside', 'daily-report-media/' + '2'.repeat(64) + '.png']) {
    assert(fs.existsSync(path.join(root, name)), name + ' must remain');
  }
  for (const name of ['attachments/AccountA/exclusive.pdf', 'attachments/AccountA/multi.pdf',
    'daily-report-media/' + '1'.repeat(64) + '.png']) {
    assert.equal(fs.existsSync(path.join(root, name)), !targetCleaned, name);
  }
}

for (const action of ['delete', 'clear'] as const) {
  for (const fault of realFaults) {
    test(action + ' · ' + fault + ' · four databases, files, and scoped receipt', {
      skip: process.platform === 'win32' && ['pre-commit', 'unknown', 'after-commit', 'cleanup-kill'].includes(fault),
      timeout: 40000,
    }, t => {
      const root = directory(t);
      const initial = run(t, root, 'run', action, fault);
      const killed = ['pre-commit', 'after-commit', 'cleanup-kill'].includes(fault);
      if (killed) assert.equal(initial.signal, 'SIGKILL', initial.text);
      else assert.equal(initial.status, 0, initial.text);
      const protectedBefore = assertAccount(root, accountB, 'preserved');
      const backupFiles = () => fs.readdirSync(path.join(root, 'backups')).filter(name => name.endsWith('.aicalendar-backup'));
      assert.equal(backupFiles().length, 1, 'safety snapshot is complete before the first destructive write');

      if (fault === 'second' || fault === 'third') {
        assert.match(initial.text, /INJECTED/);
        assert.equal(initial.evidence.mutation.status, 503);
        assert.equal(initial.evidence.mutation.body.state, 'uncommitted');
        assert.equal(initial.evidence.mutation.header, operationId);
        assertAccount(root, accountA, 'preserved');
        assertFiles(root, false);
      }
      if (fault === 'pre-commit') {
        const journal = JSON.parse(fs.readFileSync(path.join(root, '.persistence-undo.json'), 'utf8'));
        assert.equal(journal.phase, 'prepared');
        assert.equal(journal.operationId, operationId);
        assert.deepEqual(Object.keys(journal.files), ['schedule.db', 'reminder.db', 'activity.db', 'chat.db']);
        assertFiles(root, false);
        assert(fs.existsSync(vaultPath(root, accountA)));
      }
      if (fault === 'unknown') {
        assert.match(initial.text, /INJECTED directory fsync/);
        assert.equal(initial.evidence.ready, 503);
        assert.equal(initial.evidence.mutation.body.code, 'ORBIT_DURABILITY_UNKNOWN');
        assert.equal(initial.evidence.mutation.body.operationId, operationId);
        assert.equal(initial.evidence.mutation.header, operationId);
        assertFiles(root, false);
      }
      if (fault === 'after-commit') {
        assertAccount(root, accountA, action, false);
        assertFiles(root, false);
      }
      if (fault === 'cleanup-error') {
        assert.match(initial.text, /INJECTED EACCES/);
        assert.equal(initial.evidence.mutation.status, 200);
        assert.equal(initial.evidence.mutation.body.cleanup.status, 'pending');
        assert(initial.evidence.mutation.body.cleanup.codes.includes('FILE_ACCESS_DENIED'));
        assert.equal(initial.evidence.credentialAccessible, false, 'a committed clear/delete revokes the pending credential immediately');
        assert(fs.existsSync(vaultPath(root, accountA)), 'the permission fault keeps ciphertext on disk for retry');
        assert(fs.existsSync(path.join(root, 'attachments/AccountA/exclusive.pdf')));
      }

      const verified = run(t, root, 'verify', action, fault);
      assert.equal(verified.status, 0, verified.text);
      const { before, foreign, resume, repeat, conflict } = verified.evidence;
      assert.equal(foreign.body.state, 'durability_unknown');
      assert.equal(foreign.body.cleanup, undefined);
      const rolledBack = ['second', 'third', 'pre-commit'].includes(fault);
      if (rolledBack) {
        assert.equal(before.body.state, 'uncommitted');
        assertAccount(root, accountA, 'preserved');
        assertFiles(root, false);
      } else {
        assert.equal(before.body.state, 'committed');
        assert.equal(repeat.status, 200);
        assert.equal(repeat.body.operationId, operationId);
        assert.equal(repeat.body.backup, before.body.backup);
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.code, 'ORBIT_OPERATION_CONFLICT');
        const replaced = fault === 'cleanup-error' && action === 'clear';
        const target = assertAccount(root, accountA, action, !replaced);
        if (replaced) assert.equal(target.credential, true);
        assertFiles(root, true);
        if (fault === 'cleanup-error') {
          assert.equal(before.body.cleanup.status, 'pending');
          assert.equal(verified.evidence.beforeCredential, false);
          assert.equal(resume.body.cleanup.status, 'attention_required');
          assert(resume.body.cleanup.codes.includes('UNSAFE_PATH'));
          if (replaced) {
            assert(resume.body.cleanup.codes.includes('FILE_REPLACED'));
            assert.equal(verified.evidence.credentialAccessible, true);
          }
        }
        if (['unknown', 'after-commit', 'cleanup-kill'].includes(fault)) {
          assert.equal(before.body.cleanup.status, 'pending');
          assert.equal(resume.body.cleanup.status, 'complete');
        }
      }
      assert.deepEqual(assertAccount(root, accountB, 'preserved'), protectedBefore);
      assert.equal(fs.readdirSync(root).includes('.persistence-undo.json'), false);
      assert.equal(backupFiles().length, 1, 'read-only lookup and replay may not take another snapshot');
      if (fault === 'second') {
        const retried = run(t, root, 'retry-uncommitted', action, fault);
        assert.equal(retried.status, 0, retried.text);
        assert.equal(retried.evidence.conflict.status, 409);
        assert.equal(retried.evidence.repeat.body.state, 'committed');
        assert.equal(retried.evidence.repeat.body.operationId, operationId);
        assertAccount(root, accountA, action);
        assert.deepEqual(assertAccount(root, accountB, 'preserved'), protectedBefore);
        assertFiles(root, true);
      }
    });
  }
}

for (const change of ['legacy receipt', 'replaced directory'] as const) {
  test('cleanup resume · retains an attachment with a ' + change, t => {
    const root = directory(t);
    const applied = run(t, root, 'run', 'delete', 'cleanup-error');
    assert.equal(applied.status, 0, applied.text);
    assert.equal(applied.evidence.mutation.body.cleanup.status, 'pending');
    const attachment = path.join(root, 'attachments/AccountA/exclusive.pdf');
    const original = fs.readFileSync(attachment);
    if (change === 'legacy receipt') {
      const statement = "SELECT result FROM operation_results WHERE scope='admin-account-change' AND operation_id=?";
      const row = query(root, 'chat.db', statement, [operationId])[0];
      const result = JSON.parse(String(row.result));
      const file = result.files.find((candidate: { relative: string }) => candidate.relative === 'attachments/AccountA/exclusive.pdf');
      assert(file?.attachmentOwner);
      delete file.attachmentOwner;
      const filename = path.join(root, 'chat.db');
      const chat = new SQL.Database(fs.readFileSync(filename));
      try {
        chat.run("UPDATE operation_results SET result=? WHERE scope='admin-account-change' AND operation_id=?", [JSON.stringify(result), operationId]);
        fs.writeFileSync(filename, chat.export());
      } finally { chat.close(); }
    } else {
      const oldDirectory = path.join(root, 'attachments', 'prior-directory');
      fs.renameSync(path.dirname(attachment), oldDirectory);
      fs.mkdirSync(path.dirname(attachment));
      fs.renameSync(path.join(oldDirectory, 'exclusive.pdf'), attachment);
    }
    const resumed = run(t, root, 'verify', 'delete', 'cleanup-error');
    assert.equal(resumed.status, 0, resumed.text);
    assert.equal(resumed.evidence.resume.body.cleanup.status, 'attention_required');
    assert(resumed.evidence.resume.body.cleanup.codes.includes('ATTACHMENT_OWNERSHIP_UNVERIFIED'));
    assert.deepEqual(fs.readFileSync(attachment), original);
  });
}

test('invalid confirmation, self, protected administrator and non-admin request never take a snapshot', t => {
  const root = directory(t);
  const initial = run(t, root, 'run', 'delete', 'validation');
  assert.equal(initial.status, 0, initial.text);
  assert.deepEqual(initial.evidence.results.map((result: { status: number }) => result.status), [403, 403, 400, 403]);
  assert.equal(initial.evidence.noBackup.status, 503);
  assertAccount(root, accountA, 'preserved');
  assertAccount(root, accountB, 'preserved');
  assert.equal(fs.existsSync(path.join(root, 'backups')), false);
});

for (const action of ['delete', 'clear'] as const) {
  test(action + ' · owner directory, protected bytes and historical profile schema', async t => {
    const root = directory(t);
    // Preinstall the original two-column table so startup opens a historical
    // schema without a foreign key; ORM or in-memory profile state is irrelevant.
    const chat = new SQL.Database();
    try {
      chat.run('CREATE TABLE orbit_profiles (user_id TEXT PRIMARY KEY, avatar_id TEXT)');
      fs.writeFileSync(path.join(root, 'chat.db'), chat.export());
    } finally { chat.close(); }
    const seed = run(t, root, 'seed', action, 'ownership');
    assert.equal(seed.status, 0, seed.text);
    assert.deepEqual(query(root, 'chat.db', 'PRAGMA foreign_key_list(orbit_profiles)', []), []);
    const beforeA = inspect(root, accountA);
    const beforeB = inspect(root, accountB);
    assert.deepEqual(beforeA.profiles, [{ user_id: accountA, avatar_id: 'excl' }]);
    assert.deepEqual(beforeB.profiles, [{ user_id: accountB, avatar_id: 'independent' }]);
    assert.deepEqual(beforeA.account, [{
      id: accountA, role: 'user', disabled: 1, auth_version: 7, preferred_model: 'test-model',
      password_hash: 'synthetic-password-hash', admin_shared_api_enabled: 1,
    }]);
    const unindexed = 'attachments/AccountB/unindexed.pdf';
    const legacy = 'attachments/legacy.pdf';
    const nested = 'attachments/AccountA/legacy/nested.pdf';
    for (const storagePath of [unindexed, legacy, nested]) {
      assert.deepEqual(query(root, 'activity.db', 'SELECT user_id FROM attachments WHERE storage_path=?', [storagePath]), [{ user_id: accountA }]);
    }
    const protectedPaths = [
      ...fs.readdirSync(path.join(root, 'attachments/AccountB')).sort().map(name => 'attachments/AccountB/' + name),
      'attachments/AccountA/shared.pdf', 'attachments/AccountA/linked.pdf', legacy, nested,
      'daily-report-media/' + '2'.repeat(64) + '.png', path.relative(root, vaultPath(root, accountB)),
    ];
    const hashes = () => Object.fromEntries(protectedPaths.map(name => {
      const file = path.join(root, name);
      const hash = fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
      return [name, hash];
    }));
    const beforeHashes = hashes();
    assert(Object.values(beforeHashes).every(Boolean));

    const applied = run(t, root, 'run-existing', action, 'ownership');
    assert.equal(applied.status, 0, applied.text);
    assert.equal(applied.evidence.mutation.status, 200);
    await t.test('B01 rejects unowned paths and preserves every protected SHA-256', () => {
      const afterHashes = hashes();
      t.diagnostic('SHA-256 ' + JSON.stringify({ before: beforeHashes, after: afterHashes }));
      assert.deepEqual(afterHashes, beforeHashes);
      assert.equal(applied.evidence.mutation.body.cleanup.status, 'attention_required');
      assert(applied.evidence.mutation.body.cleanup.codes.includes('ATTACHMENT_OWNERSHIP_UNVERIFIED'));
      assert.equal(fs.existsSync(path.join(root, 'attachments/AccountA/exclusive.pdf')), false);
    });
    await t.test('B02 removes the old avatar row and preserves the protected profile and clear identity', () => {
      const afterA = inspect(root, accountA);
      assert.deepEqual(afterA.profiles, []);
      assert.deepEqual(inspect(root, accountB), beforeB);
      assert.deepEqual(afterA.account, action === 'clear' ? beforeA.account : []);
      assert.deepEqual(afterA.tokens, action === 'clear' ? beforeA.tokens : []);
      assert.deepEqual(query(root, 'chat.db', 'PRAGMA foreign_key_list(orbit_profiles)', []), []);
      t.diagnostic('Profile and account fields verified without a foreign key');
    });
  });
}
