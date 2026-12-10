import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { acquireDataDirectory } from './runtime/data-directory-lock.js';

const identityPlatform = process.platform === 'darwin' || process.platform === 'linux';
const fixture = fileURLToPath(new URL('./maintenance-defects.fixture.ts', import.meta.url));

function directory(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-maintenance-defects-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'operations'));
  fs.writeFileSync(path.join(root, 'operations', 'synthetic-lock-fixture'), 'test');
  return root;
}

type OwnerFixture = { version: number; host: string; pid: number; token: string;
  process?: { scope: string; bootId: string; startedAt: string } };
function lockSeed(t: TestContext) {
  const seed = directory(t);
  const lease = acquireDataDirectory(seed);
  const entry = JSON.parse(fs.readFileSync(path.join(seed, 'operations/data-writer/1.owner'), 'utf8')) as OwnerFixture;
  lease.release();
  return {
    entry,
    publish(owner: unknown) {
      const root = directory(t);
      const lock = path.join(root, 'operations/data-writer');
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, '1.owner'), JSON.stringify(owner));
      return root;
    },
  };
}

test('T-LOCK-3A reclaims an old identity when a real unrelated process occupies its PID', { skip: !identityPlatform }, async t => {
  const child = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  await once(child, 'spawn');
  const { entry, publish } = lockSeed(t);
  const staleStart = process.platform === 'darwin' ? 'Mon Jan 1 00:00:00 2001' : '0';
  const stale = { ...entry, pid: child.pid!, token: randomUUID(),
    ...(entry.process ? { process: { ...entry.process, startedAt: staleStart } } : {}) };
  const next = acquireDataDirectory(publish(stale));
  next.assertHeld();
  next.release();
  assert.equal(child.exitCode, null, 'the unrelated child has remained alive');
});

test('T-LOCK-3B distinguishes a current PID reused after a crash from a live lease in this process', { skip: !identityPlatform }, t => {
  const { entry, publish } = lockSeed(t);
  const next = acquireDataDirectory(publish({ ...entry, token: randomUUID() }));
  assert.throws(() => acquireDataDirectory(next.directory), /DATA_DIR_LOCK_BUSY/);
  next.assertHeld();
  next.release();
});

test('lock checks boot identity, namespace, EPERM, malformed identity, legacy format and unsupported platforms', { skip: !identityPlatform }, t => {
  const { entry, publish } = lockSeed(t);
  assert(entry.process);
  const current = entry.process;
  const child = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  const bootId = process.platform === 'darwin' ? '1:000000' : randomUUID();
  const oldBoot = { ...entry, pid: child.pid!, token: randomUUID(), process: { ...current, bootId } };
  const next = acquireDataDirectory(publish(oldBoot));
  next.release();
  const wrongScope = { ...entry, token: randomUUID(), process: { ...current, scope: 'pid:[1]', bootId: randomUUID(), startedAt: '0' } };
  assert.throws(() => acquireDataDirectory(publish(wrongScope)), /DATA_DIR_LOCK_FOREIGN_PROCESS_SCOPE/);
  const original = process.kill;
  const override = t.mock.method(process, 'kill', (pid: number, signal?: string | number) => {
    if (pid === child.pid) throw Object.assign(new Error('access denied'), { code: 'EPERM' });
    return original(pid, signal);
  });
  try { assert.throws(() => acquireDataDirectory(publish(oldBoot)), /DATA_DIR_LOCK_PROCESS_UNKNOWN/); }
  finally { override.mock.restore(); }
  assert.throws(() => acquireDataDirectory(publish({ ...entry, version: 1, process: undefined })), /DATA_DIR_LOCK_LEGACY_OWNER/);
  assert.throws(() => acquireDataDirectory(publish({ ...entry, process: undefined })), /DATA_DIR_LOCK_INVALID/);
  assert.throws(() => acquireDataDirectory(publish({ ...entry, process: { ...current, startedAt: 'unknown' } })), /DATA_DIR_LOCK_INVALID/);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...platform, value: 'aix' });
  try { assert.throws(() => acquireDataDirectory(publish(entry)), /DATA_DIR_LOCK_UNSUPPORTED_PLATFORM/); }
  finally { Object.defineProperty(process, 'platform', platform); }
});

test('Linux process stat parser handles names containing spaces, closing parentheses and newlines', async () => {
  const { parseLinuxProcessStart } = await import('./runtime/data-directory-lock.js');
  const stat = '123 (quoted ) worker\n(cursor)) S ' + [...Array(18).fill('0'), '9042', '9'].join(' ');
  assert.equal(parseLinuxProcessStart(stat, 123), '9042');
  assert.throws(() => parseLinuxProcessStart(stat, 456), /DATA_DIR_LOCK_PROCESS_UNKNOWN/);
  assert.throws(() => parseLinuxProcessStart('123 (x) S 1', 123), /DATA_DIR_LOCK_PROCESS_UNKNOWN/);
});

async function phase<T>(root: string, label: string, crash = false): Promise<T> {
  const child = fork(fixture, [label], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    timeout: 15000, killSignal: 'SIGKILL',
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot, DATA_DIR: root,
      NODE_ENV: 'test', APP_ENV: 'development', SMTP_PASS: 'synthetic-only' },
  });
  let log = '';
  child.stdout!.on('data', data => { log += data.toString(); });
  child.stderr!.on('data', data => { log += data.toString(); });
  const closed = once(child, 'close');
  try {
    const result = await Promise.race([
      once(child, 'message').then(([message]) => message as T),
      closed.then(() => { throw new Error(label + ' exited before evidence\n' + log); }),
    ]);
    if (crash) child.kill('SIGKILL');
    const [code, signal] = await closed;
    if (crash) assert.equal(signal, 'SIGKILL', log); else assert.equal(code, 0, log);
    return result;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

type Email = { id: string; key: string; status: string; attempts: number; maxAttempts: number; error: string | null; nextRetry: string | null };
type Push = { id: string; dedupe_key: string; status: string; attempts: number; error: string | null; next_retry_at: string | null; expires_at: string };
type Reminder = { id: string; status: string; attempts: number; last_error: string | null; next_retry_at: string | null };
type Deliveries = { emails: Email[]; pushes: Push[]; reminders: Reminder[] };

test('D04 crash recovery resumes bounded email and Android deliveries using original identities', { skip: !identityPlatform, timeout: 30000 }, async t => {
  const root = directory(t);
  const claimed = await phase<Deliveries>(root, 'claim', true);
  assert(claimed.emails.every(row => row.status === 'sending'));
  assert(claimed.pushes.every(row => row.status === 'sending'));
  assert.equal(claimed.reminders[0].status, 'sending');
  assert.equal(claimed.reminders[0].attempts, 2);
  assert(claimed.reminders[0].next_retry_at);
  const delivered = await phase<{ before: Deliveries; after: Omit<Deliveries, 'reminders'>; mail: string[]; pushes: string[] }>(root, 'deliver');
  await t.test('email recovers interrupted status, preserves identity and backoff', () => {
    for (const row of claimed.emails) assert.deepEqual(delivered.before.emails.find(item => item.id === row.id),
      { ...row, status: 'failed', error: 'process_interrupted' }, row.key);
  });
  await t.test('Android Push recovers interrupted status, preserves identity and expiry', () => {
    for (const row of claimed.pushes) assert.deepEqual(delivered.before.pushes.find(item => item.id === row.id),
      { ...row, status: 'failed', error: 'process_interrupted' }, row.id);
  });
  await t.test('cycle reminders preserve the earlier retry timestamp and attempts', () => {
    assert.deepEqual(delivered.before.reminders, claimed.reminders.map(row =>
      ({ ...row, status: 'failed', last_error: 'process_interrupted' })));
  });
  assert.equal(delivered.mail.length, 1);
  assert.deepEqual(delivered.pushes, ['push-retry']);
  const state = (rows: Array<Email | Push>, id: string) => {
    const row = rows.find(item => item.id === id)!;
    return [row.status, row.attempts];
  };
  assert.deepEqual(state(delivered.after.emails, claimed.emails.find(item => item.key === 'mail-retry')!.id), ['sent', 2]);
  assert.deepEqual(state(delivered.after.emails, claimed.emails.find(item => item.key === 'mail-exhausted')!.id), ['failed', 1]);
  assert.deepEqual(state(delivered.after.emails, claimed.emails.find(item => item.key === 'mail-deferred')!.id), ['failed', 1]);
  assert.deepEqual(state(delivered.after.pushes, 'push-retry'), ['sent', 2]);
  assert.deepEqual(state(delivered.after.pushes, 'push-expired'), ['suppressed', 1]);
  assert.deepEqual(state(delivered.after.pushes, 'push-exhausted'), ['failed', 4]);
  assert.deepEqual(state(delivered.after.pushes, 'push-deferred'), ['failed', 1]);
  assert.deepEqual(delivered.after.emails.map(row => row.id).sort(), claimed.emails.map(row => row.id).sort());
  assert.deepEqual(delivered.after.pushes.map(row => row.id), claimed.pushes.map(row => row.id));
  const unconfirmed = await phase<{ first: { failed: number }; second: { sent: number }; calls: string[]; status: Push }>(root, 'unconfirmed');
  assert.equal(unconfirmed.first.failed, 1);
  assert.equal(unconfirmed.second.sent, 0);
  assert.deepEqual(unconfirmed.calls, ['push-accepted-receipt-failed']);
  assert.equal(unconfirmed.status.status, 'sending');
  assert.equal(unconfirmed.status.attempts, 1);
});

type StoreRows = { research: string[]; evidence: string[]; schedules: string[]; calendars: string[]; reminders: string[] };
type StoreSnapshot = { memory: StoreRows; disk: StoreRows };
test('maintenance rejects direct Store writes before altering memory, future saves or the restarted database', { timeout: 30000 }, async t => {
  const root = directory(t);
  const { rejected, snapshots, resumed } =
    await phase<{ rejected: string[]; snapshots: StoreSnapshot[]; resumed: StoreSnapshot }>(root, 'store');
  assert.deepEqual(rejected, Array(6).fill('ORBIT_MAINTENANCE'));
  const rows = (ids: string[]) => ({ research: ['delete-owner-existing', ...ids], evidence: ids,
    schedules: ids, calendars: [], reminders: ids });
  for (const [index, name] of ['Research', 'Digest V3', 'schedule restore', 'calendar initialization', 'reminder restore', 'activity delete'].entries()) {
    await t.test(name, () => assert.deepEqual(snapshots[index], { memory: rows(['existing']), disk: rows(['existing']) }));
  }
  const expected = { memory: rows(['existing', 'normal']), disk: rows(['existing', 'normal']) };
  await t.test('next normal save', () => assert.deepEqual(resumed, expected));
  await t.test('new process and persisted database', async () => {
    assert.deepEqual(await phase<StoreSnapshot>(root, 'store-restart'), expected);
  });
});

test('a direct Store transaction acquires a drainable writer before BEGIN and can finish during maintenance entry', { timeout: 30000 }, async t => {
  const result = await phase<{ stateAtPersist: string; activeAtAdmission: number; persistenceError?: string;
    final: { state: string; activeWriters: number }; rows: string[] }>(directory(t), 'writer-race');
  assert.equal(result.activeAtAdmission, 1);
  assert.equal(result.stateAtPersist, 'ENTERING_MAINTENANCE');
  assert.equal(result.persistenceError, undefined);
  assert.equal(result.final.state, 'MAINTENANCE');
  assert.equal(result.final.activeWriters, 0);
  assert.deepEqual(result.rows, ['admitted']);
});
