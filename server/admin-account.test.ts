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
    account: query(root, 'chat.db', 'SELECT id,role,auth_version,preferred_model,password_hash FROM users WHERE id=?', [uid]),
    credential: fs.existsSync(vaultPath(root, uid)),
  };
}

function assertAccount(root: string, uid: string, outcome: 'preserved' | 'delete' | 'clear', cleaned = true) {
  const record = inspect(root, uid);
  const alive = outcome === 'preserved';
  for (const rows of [record.schedules, record.reminders, record.activity, record.reports, record.history, record.messages, record.receipts]) {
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
