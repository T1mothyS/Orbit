import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { ImapFlow } from 'imapflow';
import cron from 'node-cron';
import initSqlJs from 'sql.js';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-email-identity-');
Object.assign(process.env, {
  DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'Asia/Shanghai',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', ORBIT_CHATGPT_OWNER_ID: '',
  SMTP_PASS: '', IMAP_HOST: 'example.invalid', IMAP_USER: 'fixture@example.invalid', IMAP_PASS: 'synthetic',
  BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
const SQL = await initSqlJs();
const file = path.join(root, 'activity.db');
const stamp = new Date().toISOString();
const historical = new SQL.Database();
historical.run(`CREATE TABLE processed_emails (
  message_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  import_id TEXT,
  processed_at TEXT NOT NULL
)`);
historical.run('INSERT INTO processed_emails VALUES (?,?,?,?)', ['prior', 'owner', 'draft', stamp]);
historical.run('INSERT INTO processed_emails VALUES (?,?,?,?)', ['uid:5', 'owner', null, stamp]);
fs.writeFileSync(file, historical.export());
historical.close();

const db = await import('./db.js');
const activity = await import('./activity-store.js');
const { saveAiRouting } = await import('./ai-service.js');
const { workBuddyProvider } = await import('./ai-provider-workbuddy.js');
const { pollEmailImports } = await import('./email-import-service.js');
await db.initDb();
await activity.initActivityDb();

function stored() {
  const snapshot = new SQL.Database(fs.readFileSync(file));
  const statement = snapshot.prepare('SELECT message_id,user_id,import_id,processed_at FROM processed_emails ORDER BY message_id,user_id');
  try {
    const rows: unknown[][] = [];
    while (statement.step()) {
      const row = statement.getAsObject();
      rows.push([row.message_id, row.user_id, row.import_id, row.processed_at]);
    }
    return rows;
  } finally { statement.free(); snapshot.close(); }
}

test('old claims retain original ownership, time and association through repeated opens', async () => {
  const initial = [['prior', 'owner', 'draft', stamp], ['uid:5', 'owner', null, stamp]];
  assert.deepEqual(stored(), initial);
  assert.equal(activity.isEmailProcessed('prior', 'owner'), true);
  assert.equal(activity.isEmailProcessed('prior', 'other'), false);
  assert.equal(activity.isEmailProcessed('uid:5', 'other'), false);
  activity.markEmailProcessed('prior', 'other', 'other-draft');
  const next = stored();
  assert.equal(next.length, 3);
  assert.deepEqual(next.find(r => r[1] === 'other')?.slice(0, 3), ['prior', 'other', 'other-draft']);
  await activity.initActivityDb();
  assert.deepEqual(stored(), next);
  assert.equal(activity.deleteUserActivity('other').processedEmails, 1);
  assert.deepEqual(stored(), initial);
  assert.equal(activity.isEmailProcessed('prior', 'other'), false);
});

function setup(t: TestContext, onGenerate?: (owner: string) => void) {
  const users = [randomUUID(), randomUUID()];
  const calls: string[] = [], seen: number[] = [];
  const messageId = '<' + randomUUID() + '@example.invalid>';
  const messages = users.map((owner, i) => {
    db.createUser({ id: owner, email: owner + '@example.invalid', password_hash: 'synthetic', role: 'user',
      disabled: 0, created_at: stamp, updated_at: stamp });
    db.upsertUserApiKey({ id: randomUUID(), user_id: owner, api_key: randomUUID(), base_url: null, created_at: stamp, updated_at: stamp });
    saveAiRouting(owner, { default: { connectionId: 'workbuddy', modelId: 'normal' }, overrides: {} });
    const subject = '[AI-IMPORT ' + activity.updateEmailImportSetting(owner, true).importToken + ']';
    const source = Buffer.from(['Subject: ' + subject, 'Message-ID: ' + messageId, '', 'source ' + i, ''].join('\r\n'));
    return { uid: i + 1, envelope: { subject }, source };
  });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected HTTP'); });
  t.mock.method(workBuddyProvider, 'generate', async ({ userId }: { userId: string }) => {
    calls.push(userId);
    onGenerate?.(userId);
    return JSON.stringify({ title: '合成导入', dueDate: '2027-01-03', kind: 'schedule', confidence: { title: 1, dueDate: 1 } });
  });
  t.mock.method(ImapFlow.prototype, 'connect', async () => {});
  t.mock.method(ImapFlow.prototype, 'getMailboxLock', async () => ({ release() {} }));
  t.mock.method(ImapFlow.prototype, 'fetchAll', async () => messages);
  t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async (uid: number) => { seen.push(uid); return true; });
  t.mock.method(ImapFlow.prototype, 'logout', async () => {});
  const scan = (onlyUserId?: string) => pollEmailImports({ onlyUserId });
  return { users, messages, calls, seen, messageId, scan };
}

test('identical Message-ID under two owners creates and acknowledges each draft separately, once', async t => {
  const { users, messages, calls, seen, messageId, scan } = setup(t);
  assert.equal((await scan(users[0])).processed, 1);
  assert.deepEqual(seen, [1]);
  await activity.initActivityDb();
  assert.equal((await scan(users[1])).processed, 1);
  assert.deepEqual(seen, [1, 2]);
  messages.reverse();
  await activity.initActivityDb();
  assert.equal((await scan()).processed, 0);
  assert.deepEqual(calls, users);
  assert.deepEqual(seen, [1, 2, 2, 1]);
  const rows = stored().filter(row => row[0] === messageId);
  assert.equal(rows.length, 2);
  for (const [i, uid] of users.entries()) {
    const drafts = activity.listAiImports(uid);
    assert.equal(drafts.length, 1);
    assert.ok(drafts[0].inputText?.includes('source ' + i));
    assert.equal(rows.find(row => row[1] === uid)?.[2], drafts[0].id);
    assert.equal(activity.getAiImport(drafts[0].id, users[1 - i]), null);
  }
});

test('a rejected second owner never inherits a successful first owner flag', async t => {
  const { users: [a, b], calls, seen, messageId, scan } = setup(t);
  const { run } = await import('./database/connection.js');
  run('UPDATE orbit_preferences SET ai_routing=? WHERE user_id=?',
    [JSON.stringify({ default: { connectionId: 'chatgpt', modelId: 'manual' }, overrides: {} }), b]);
  assert.equal((await scan(a)).processed, 1);
  const blocked = await scan(b);
  assert.equal(blocked.status, 'error');
  assert.match(blocked.message, /ChatGPT/);
  assert.deepEqual(calls, [a]);
  assert.deepEqual(seen, [1]);
  assert.equal(activity.isEmailProcessed(messageId, b), false);
  assert.deepEqual(activity.listAiImports(b), []);
});

for (const rotate of [true, false]) {
  test('a revoked import target during generation leaves no claim or draft — rotation ' + rotate, async t => {
    const { users: [uid], calls, seen, messageId, scan } = setup(t, user => {
      activity.updateEmailImportSetting(user, rotate, rotate);
    });
    const result = await scan(uid);
    assert.equal(result.status, 'error');
    assert.deepEqual(calls, [uid]);
    assert.deepEqual(seen, []);
    assert.equal(activity.isEmailProcessed(messageId, uid), false);
    assert.deepEqual(activity.listAiImports(uid), []);
  });
}

const { applyEmailClaimSchema } = await import('./database/email-import-claims.js');
const { readRows } = await import('./database/store-connection.js');

function oldClaims() {
  const fixture = new SQL.Database();
  fixture.run('CREATE TABLE processed_emails (message_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,import_id TEXT,processed_at TEXT NOT NULL)');
  fixture.run('INSERT INTO processed_emails (rowid,message_id,user_id,import_id,processed_at) VALUES (42,?,?,?,?)',
    ['prior', 'old', 'draft', stamp]);
  return fixture;
}

for (const point of ['CREATE TABLE scoped_email_claims', 'INSERT INTO scoped_email_claims', 'DROP TABLE', 'ALTER TABLE', 'COMMIT']) {
  test('migration keeps the original table after a fault at ' + point, t => {
    const fixture = oldClaims();
    try {
      const run = fixture.run.bind(fixture);
      const injected = t.mock.method(fixture, 'run', (sql: string, params?: unknown[]) => {
        if (sql.startsWith(point)) throw new Error('injected');
        run(sql, params);
      });
      assert.throws(() => applyEmailClaimSchema(fixture), /injected/);
      injected.mock.restore();
      assert.deepEqual(readRows(fixture, 'SELECT rowid,* FROM processed_emails', []),
        [{ rowid: 42, message_id: 'prior', user_id: 'old', import_id: 'draft', processed_at: stamp }]);
      assert.equal(readRows(fixture, "SELECT 1 FROM sqlite_master WHERE name='scoped_email_claims'", []).length, 0);
      assert.throws(() => run('INSERT INTO processed_emails VALUES (?,?,?,?)', ['prior', 'other', null, stamp]), /UNIQUE/);
      applyEmailClaimSchema(fixture);
      run('INSERT INTO processed_emails VALUES (?,?,?,?)', ['prior', 'other', null, stamp]);
      applyEmailClaimSchema(fixture);
      assert.equal(readRows(fixture, 'SELECT 1 FROM processed_emails', []).length, 2);
      assert.equal(readRows(fixture, "SELECT 1 FROM processed_emails WHERE rowid=42 AND user_id='old'", []).length, 1);
      assert.throws(() => run('INSERT INTO processed_emails VALUES (?,?,?,?)', ['prior', 'other', null, stamp]), /UNIQUE/);
    } finally { fixture.close(); }
  });
}

for (const definition of [
  'ALTER TABLE processed_emails ADD COLUMN other TEXT',
  'CREATE INDEX unknown_history ON processed_emails(processed_at)',
  'CREATE TRIGGER processed_emails AFTER INSERT ON processed_emails BEGIN SELECT 1; END',
  'CREATE TABLE other(ref TEXT REFERENCES processed_emails(message_id) ON DELETE CASCADE)',
  'CREATE VIEW external_history AS SELECT * FROM processed_emails',
]) {
  test('unknown schema dependency refuses replacement: ' + definition.split(' ').slice(0, 2).join(' '), () => {
    const fixture = oldClaims();
    try {
      fixture.run(definition);
      const before = fixture.export();
      assert.throws(() => applyEmailClaimSchema(fixture), /结构未知/);
      assert.deepEqual(fixture.export(), before);
    } finally { fixture.close(); }
  });
}

test('disabling an account also prevents duplicate flags, before and after a known message', async t => {
  const { users: [uid], calls, seen, scan, messages, messageId } = setup(t);
  assert.equal((await scan(uid)).processed, 1);
  const previous = activity.listAiImports(uid);
  assert.equal(previous.length, 1);
  const duplicate = messages[0];
  const next = '<' + randomUUID() + '@example.invalid>';
  messages.splice(0, messages.length, { ...duplicate, uid: 3 },
    { ...duplicate, uid: 4, source: Buffer.from(duplicate.source.toString().replace(messageId, next)) });
  db.updateUserDisabled(uid, 1);
  const blocked = await scan(uid);
  assert.deepEqual(seen, [1]);
  assert.equal(blocked.failed, 2);
  assert.equal(blocked.processed, 0);
  assert.deepEqual(calls, [uid]);
  assert.equal(activity.isEmailProcessed(next, uid), false);
  assert.deepEqual(activity.listAiImports(uid), previous);
  db.updateUserDisabled(uid, 0);
  assert.equal((await scan(uid)).processed, 1);
  assert.deepEqual(seen, [1, 3, 4]);
  assert.deepEqual(calls, [uid, uid]);
  assert.equal(activity.listAiImports(uid).length, 2);
});

test('old schema recognition preserves SQL token boundaries', () => {
  const fixture = new SQL.Database();
  try {
    fixture.run('CREATE TABLE processed_emails (message_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,import_id TEXT,processed_at TEXTNOTNULL)');
    fixture.run('INSERT INTO processed_emails VALUES (?,?,?,?)', ['prior', 'owner', null, stamp]);
    const before = fixture.export();
    assert.throws(() => applyEmailClaimSchema(fixture), /结构未知/);
    assert.deepEqual(fixture.export(), before);
  } finally { fixture.close(); }
});

test('restoring an import setting cannot replace another account with the same tag', t => {
  const { users: [first, second] } = setup(t);
  const a = activity.exportUserActivity(first);
  for (const mode of ['merge', 'replace'] as const) {
    const b = activity.exportUserActivity(second);
    assert.throws(() => activity.restoreUserActivity(second, { ...b, emailImportSettings: a.emailImportSettings }, mode), /标记冲突/);
    assert.deepEqual(activity.exportUserActivity(first), a);
    assert.deepEqual(activity.exportUserActivity(second), b);
    activity.restoreUserActivity(second, b, mode);
    const [setting] = activity.exportUserActivity(second).emailImportSettings;
    const { import_token } = setting as { import_token: string };
    assert.equal(activity.findUserByImportToken(import_token), second);
  }
});

test('a legacy null id cannot silently lose a row or acquire an invented id', () => {
  const fixture = oldClaims();
  try {
    fixture.run('INSERT INTO processed_emails VALUES (NULL,?,?,?)', ['other', null, stamp]);
    const before = readRows(fixture, 'SELECT rowid,* FROM processed_emails ORDER BY rowid', []);
    assert.throws(() => applyEmailClaimSchema(fixture), /NOT NULL/);
    assert.deepEqual(readRows(fixture, 'SELECT rowid,* FROM processed_emails ORDER BY rowid', []), before);
    assert.equal(readRows(fixture, "SELECT 1 FROM sqlite_master WHERE name='scoped_email_claims'", []).length, 0);
  } finally { fixture.close(); }
});

test('an owner claim inserted while generating is never overwritten or paired with a second draft', async t => {
  const state = setup(t, user => activity.markEmailProcessed(state.messageId, user, 'already-committed'));
  const [uid] = state.users;
  const result = await state.scan(uid);
  assert.equal(result.failed, 1);
  assert.equal(result.processed, 0);
  assert.deepEqual(state.seen, []);
  assert.deepEqual(activity.listAiImports(uid), []);
  assert.equal(stored().find(r => r[1] === uid)?.[2], 'already-committed');
  assert.equal((await state.scan(uid)).processed, 0);
  assert.deepEqual(state.calls, [uid]);
  assert.deepEqual(state.seen, [1]);
});

test('a failure that already rolled the statement back still reports its primary cause', t => {
  const fixture = oldClaims();
  const fault = new Error('implicit rollback');
  try {
    const before = readRows(fixture, 'SELECT rowid,* FROM processed_emails', []);
    const run = fixture.run.bind(fixture);
    t.mock.method(fixture, 'run', (sql: string, params?: unknown[]) => {
      if (sql.startsWith('ALTER TABLE')) { run('ROLLBACK'); throw fault; }
      run(sql, params);
    });
    assert.throws(() => applyEmailClaimSchema(fixture), (error: unknown) =>
      error instanceof AggregateError && error.cause === fault && error.errors[0] === fault && error.errors.length === 2);
    assert.deepEqual(readRows(fixture, 'SELECT rowid,* FROM processed_emails', []), before);
    assert.equal(readRows(fixture, "SELECT 1 FROM sqlite_master WHERE name='scoped_email_claims'", []).length, 0);
  } finally { fixture.close(); }
});

for (const [method, budget] of [
  ['connect', 30_000], ['getMailboxLock', 30_000], ['fetchAll', 120_000], ['logout', 15_000],
] as const) {
  test('an IMAP interruption cannot retain the import slot or resume ' + method, async t => {
    const { users: [owner], messages, messageId, scan, calls, seen } = setup(t);
    const rows = messages.splice(0);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const kind of ['error', 'deadline'] as const) {
      let client!: ImapFlow, released = 0, closed = 0;
      let enter!: () => void, resume!: () => void;
      const ready = new Promise<void>(resolve => { enter = resolve; });
      const late = new Promise<void>(resolve => { resume = resolve; });
      const close = t.mock.method(ImapFlow.prototype, 'close', () => { closed++; });
      const pause = t.mock.method(ImapFlow.prototype, method, async function (this: ImapFlow) {
        client = this;
        enter();
        await late;
        if (method === 'fetchAll') return rows;
        if (method === 'getMailboxLock') return { release() { released++; } };
        throw new Error('private late failure');
      });
      let settled = false;
      const job = scan(owner).then(result => { settled = true; return result; });
      await Promise.race([ready, job]);
      assert.equal(settled, false);
      assert.equal((await scan(owner)).status, 'busy');
      t.mock.timers.tick(budget - 1);
      await new Promise<void>(next => setImmediate(next));
      assert.equal(settled, false);
      if (kind === 'deadline') t.mock.timers.tick(1);
      else client.emit('error', new Error('private protocol failure'));
      await new Promise<void>(next => setImmediate(next));
      assert.equal(settled, true);
      assert.equal((await job).status, 'error');
      assert.doesNotMatch((await job).message, /private/);
      assert.equal(closed, 1);
      pause.mock.restore();
      assert.equal((await scan(owner)).status, 'no_match');
      resume();
      await new Promise<void>(next => setImmediate(next));
      client.emit('error', new Error('private protocol failure'));
      assert.equal(closed, 1);
      assert.equal(released, method === 'getMailboxLock' ? 1 : 0);
      assert.deepEqual(calls, []);
      assert.deepEqual(seen, []);
      assert.equal(activity.isEmailProcessed(messageId, owner), false);
      assert.deepEqual(activity.listAiImports(owner), []);
      close.mock.restore();
    }
  });
}

for (const rotate of [false, true]) {
  test('a lost connection during AI keeps the writer and rechecks authorization, rotate ' + rotate, async t => {
    const { users: [owner], messageId, scan, seen, calls } = setup(t);
    let client!: ImapFlow;
    let enter!: () => void, resume!: () => void;
    const ready = new Promise<void>(resolve => { enter = resolve; });
    const pending = new Promise<void>(resolve => { resume = resolve; });
    t.mock.method(ImapFlow.prototype, 'connect', async function (this: ImapFlow) { client = this; });
    const generate = t.mock.method(workBuddyProvider, 'generate', async () => {
      enter();
      await pending;
      return JSON.stringify({ title: '待确认的草稿', kind: 'schedule' });
    });
    const job = scan(owner);
    await Promise.race([job, ready]);
    client.emit('error', new Error('private protocol failure'));
    if (rotate) activity.updateEmailImportSetting(owner, true, true);
    assert.equal((await scan(owner)).status, 'busy');
    assert.equal(activity.isEmailProcessed(messageId, owner), false);
    assert.deepEqual(activity.listAiImports(owner), []);
    resume();
    const result = await job;
    assert.equal(result.status, rotate ? 'error' : 'success');
    assert.equal(result.processed, Number(!rotate));
    assert.doesNotMatch(result.message, /private/);
    if (!rotate) assert.match(result.message, /已读/);
    assert.equal(activity.isEmailProcessed(messageId, owner), !rotate);
    assert.equal(activity.listAiImports(owner).length, Number(!rotate));
    assert.deepEqual(seen, []);
    assert.equal(generate.mock.callCount(), 1);
    generate.mock.restore();
    assert.equal((await scan(owner)).processed, 0);
    assert.deepEqual(seen, rotate ? [] : [1]);
    assert.deepEqual(calls, []);
  });
}

for (const failure of ['error', 'deadline', 'false', 'reject'] as const) {
  test('a lost read flag cannot duplicate a committed email draft: ' + failure, async t => {
    const { users: [owner], messageId, scan, seen, calls } = setup(t);
    let enter!: () => void;
    const ready = new Promise<void>(resolve => { enter = resolve; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(ImapFlow.prototype, 'close', () => {});
    const flag = t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async function (this: ImapFlow) {
      enter();
      if (failure === 'false') return false;
      if (failure === 'reject') throw new Error('private protocol failure');
      if (failure === 'error') this.emit('error', new Error('private protocol failure'));
      return new Promise<boolean>(() => {});
    });
    const job = scan(owner);
    await Promise.race([ready, job]);
    if (failure === 'deadline') t.mock.timers.tick(15_000);
    const result = await job;
    assert.equal(result.status, 'success');
    assert.equal(result.processed, 1);
    assert.match(result.message, /已读/);
    assert.doesNotMatch(result.message, /private/);
    assert.equal(flag.mock.callCount(), 1);
    flag.mock.restore();
    await activity.initActivityDb();
    assert.equal(activity.isEmailProcessed(messageId, owner), true);
    assert.equal((await scan(owner)).processed, 0);
    assert.deepEqual(seen, [1]);
    assert.deepEqual(calls, [owner]);
    assert.equal(activity.listAiImports(owner).length, 1);
  });
}

test('protocol text stays out of responses and poll diagnostics', async t => {
  setup(t);
  t.mock.method(ImapFlow.prototype, 'fetchAll', async () => { throw new Error('private protocol failure'); });
  const logs: string[] = [];
  const result = await pollEmailImports({ log: (message, error) => logs.push(message + String(error)) });
  assert.equal(result.status, 'error');
  assert.equal(logs.length, 1);
  assert.doesNotMatch(JSON.stringify([result, logs]), /private protocol/);
});

for (const phase of ['parse', 'model', 'logout'] as const) {
  test('an IMAP close during ' + phase + ' respects the poll and acknowledgement boundary', async t => {
    let client!: ImapFlow;
    const { users, messageId, scan, seen, calls } = setup(t, () => {
      if (phase === 'model') client.close();
    });
    t.mock.method(ImapFlow.prototype, 'connect', async function (this: ImapFlow) { client = this; });
    t.mock.method(ImapFlow.prototype, 'logout', async function (this: ImapFlow) { this.close(); });
    const { loadMailReaders } = await import('./runtime/mail-readers.js');
    const readers = await loadMailReaders();
    let parsed = 0;
    const parser = t.mock.method(readers, 'simpleParser', async () => {
      parsed++;
      if (phase === 'parse') client.close();
      return { messageId, subject: 'local', text: 'synthetic' };
    });
    const result = await scan();
    const count = phase === 'parse' ? 0 : phase === 'model' ? 1 : 2;
    assert.equal(parsed, Math.max(1, count));
    assert.equal(result.status, count ? 'success' : 'error');
    assert.equal(result.processed, count);
    if (phase === 'model') assert.match(result.message, /已读/);
    if (phase === 'logout') assert.doesNotMatch(result.message, /已读|中断/);
    assert.deepEqual(calls, users.slice(0, count));
    assert.deepEqual(seen, phase === 'logout' ? [1, 2] : []);
    for (const [index, user] of users.entries()) {
      assert.equal(activity.isEmailProcessed(messageId, user), index < count);
      assert.equal(activity.listAiImports(user).length, Number(index < count));
    }
    parser.mock.restore();
    await activity.initActivityDb();
    const next = await scan();
    assert.equal(next.processed, 2 - count);
    if (phase === 'model') {
      // The second owner's generation closes the new session, too. Only
      // the first draft was already claimed before that connection failed.
      assert.match(next.message, /已读/);
      assert.deepEqual(seen, [1]);
      await activity.initActivityDb();
      assert.equal((await scan()).processed, 0);
      assert.deepEqual(seen, [1, 1, 2]);
    } else {
      assert.deepEqual(seen, phase === 'logout' ? [1, 2, 1, 2] : [1, 2]);
    }
    assert.deepEqual(calls, users);
  });
}

test('a timed-out parser does not block another owner or resume importing later', async t => {
  const { users: [first, other], messageId, scan, calls, seen } = setup(t);
  const { loadMailReaders } = await import('./runtime/mail-readers.js');
  const readers = await loadMailReaders();
  let enter!: () => void, resume!: () => void;
  const ready = new Promise<void>(resolve => { enter = resolve; });
  const pending = new Promise<void>(resolve => { resume = resolve; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let parsed = 0;
  const parser = t.mock.method(readers, 'simpleParser', async () => {
    if (++parsed === 1) { enter(); await pending; }
    return { text: 'synthetic', messageId };
  });
  const job = scan();
  await Promise.race([job, ready]);
  assert.equal(parsed, 1);
  t.mock.timers.tick(29_999);
  await new Promise<void>(next => setImmediate(next));
  assert.equal((await scan()).status, 'busy');
  t.mock.timers.tick(1);
  const current = await job;
  assert.equal(current.status, 'success');
  assert.equal(current.failed, 1);
  assert.equal(current.processed, 1);
  assert.match(current.message, /解析超时/);
  parser.mock.restore();
  resume();
  await new Promise<void>(next => setImmediate(next));
  assert.deepEqual(calls, [other]);
  assert.deepEqual(seen, [2]);
  assert.equal(activity.isEmailProcessed(messageId, first), false);
  assert.equal(activity.isEmailProcessed(messageId, other), true);
  assert.equal((await scan(first)).processed, 1);
  assert.deepEqual(calls, [other, first]);
  assert.deepEqual(seen, [2, 1]);
});

test('a maintenance transition after commit reports the pending read flag', async t => {
  const { users: [owner], messageId, scan, calls, seen } = setup(t);
  const { enterMaintenance, exitMaintenance, runWriter } = await import('./runtime/maintenance.js');
  let transition: Promise<void> | undefined;
  const result = await runWriter(() => pollEmailImports({ onlyUserId: owner, log(message) {
    if (message === '邮箱导入草稿已生成') transition = enterMaintenance();
  }}));
  assert.ok(transition);
  await transition;
  await exitMaintenance();
  assert.equal(result.status, 'success');
  assert.equal(result.processed, 1);
  assert.match(result.message, /维护/);
  assert.match(result.message, /已读/);
  assert.equal(activity.isEmailProcessed(messageId, owner), true);
  assert.deepEqual(seen, []);
  assert.equal((await scan(owner)).processed, 0);
  assert.deepEqual(calls, [owner]);
  assert.deepEqual(seen, [1]);
});

test('a successful draft cannot mask a second, manual-only ChatGPT connection', async t => {
  const { users: [a, b], calls, seen, messageId, scan } = setup(t);
  const { run } = await import('./database/connection.js');
  run('UPDATE orbit_preferences SET ai_routing=? WHERE user_id=?',
    [JSON.stringify({ default: { connectionId: 'chatgpt', modelId: 'manual' }, overrides: {} }), b]);
  const result = await scan();
  assert.equal(result.status, 'success');
  assert.equal(result.processed, 1);
  assert.equal(result.failed, 1);
  assert.match(result.message, /ChatGPT 仅限手动使用/);
  assert.deepEqual(calls, [a]);
  assert.deepEqual(seen, [1]);
  assert.equal(activity.isEmailProcessed(messageId, b), false);
});

test('an unknown later commit keeps the earlier unconfirmed flag in the response', async t => {
  const { DurabilityUnknown } = await import('./persistence.js');
  const { users: [a, b], messages, messageId, scan, calls, seen } = setup(t, user => {
    if (user === b) throw new DurabilityUnknown(new Error('private storage note'), 'private-operation');
  });
  const otherId = '<' + randomUUID() + '@example.invalid>';
  messages[1].source = Buffer.from(messages[1].source.toString().replace(messageId, otherId));
  const flag = t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async () => false);
  const result = await scan();
  assert.equal(result.status, 'error');
  assert.equal(result.processed, 1);
  assert.match(result.message, /^草稿保存状态待核对/);
  assert.match(result.message, /此前已生成 1 个待确认草稿/);
  assert.match(result.message, /已读/);
  assert.doesNotMatch(result.message, /private/);
  assert.deepEqual(calls, [a, b]);
  assert.equal(flag.mock.callCount(), 1);
  assert.deepEqual(seen, []);
  assert.equal(activity.isEmailProcessed(messageId, a), true);
  assert.equal(activity.listAiImports(a).length, 1);
  assert.equal(activity.isEmailProcessed(otherId, b), false);
  assert.deepEqual(activity.listAiImports(b), []);
});

async function scheduledImport(t: TestContext) {
  const { createBackgroundJobs } = await import('./runtime/jobs.js');
  const { readOperations } = await import('./operations-state.js');
  const tasks: Array<() => Promise<void>> = [];
  t.mock.method(cron, 'schedule', (expression: string, run: () => Promise<void>) => {
    if (expression === '*/5 * * * *') tasks.push(run);
    return { stop() {}, destroy() {} };
  });
  const previous = process.env.ORBIT_OPERATIONS_DIR;
  process.env.ORBIT_OPERATIONS_DIR = path.join(root, 'job-' + randomUUID());
  const runner = createBackgroundJobs({
    isReady: () => true, resolveAiImportCredential: () => null, cleanupAiScheduleHistory: () => 0,
  });
  runner.start();
  t.after(async () => {
    await runner.stop();
    if (previous === undefined) delete process.env.ORBIT_OPERATIONS_DIR;
    else process.env.ORBIT_OPERATIONS_DIR = previous;
  });
  assert.equal(cron.getTasks().size, 0);
  assert.equal(tasks.length, 2); // CalDAV, then email import.
  return async (status: 'failed' | 'skipped' | 'success', reason?: string) => {
    await tasks[1]();
    const jobs = readOperations<Record<string, import('./runtime/job-status.js').JobStatus>>('jobs.json', {});
    assert.deepEqual(Object.keys(jobs), ['email-import']);
    const row = jobs['email-import'];
    assert.deepEqual([row.status, row.reason], [status, reason]);
    assert.ok(row.lastStartedAt && row.lastFinishedAt);
    assert.equal(row.lastFinishedAt, status === 'failed' ? row.lastFailureAt : status === 'skipped' ? row.lastSkippedAt : row.lastSuccessAt);
    assert.doesNotMatch(JSON.stringify(row), /private|example\.invalid/i);
    return row;
  };
}

test('the import job distinguishes missing configuration from a concurrent manual poll', async t => {
  const { users: [owner], scan, calls } = setup(t);
  const tick = await scheduledImport(t);
  const user = process.env.IMAP_USER!;
  try {
    process.env.IMAP_USER = '';
    assert.equal((await tick('failed', 'EMAIL_IMPORT_CONFIGURATION')).lastSuccessAt, undefined);
  } finally { process.env.IMAP_USER = user; }
  let resume!: () => void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  const connect = t.mock.method(ImapFlow.prototype, 'connect', () => hold);
  const manual = scan(owner);
  try {
    assert.equal((await tick('skipped', 'EMAIL_IMPORT_BUSY')).lastSuccessAt, undefined);
    assert.deepEqual(calls, []);
  } finally { resume(); await manual; }
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(calls, [owner]);
});

for (const refused of ['reject', 'false']) {
  test('an unconfirmed flag fails the scheduled run and retries only acknowledgement: ' + refused, async t => {
    const { users, calls, seen, messageId } = setup(t);
    const tick = await scheduledImport(t);
    const flags = t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async () => {
      if (refused === 'reject') throw new Error('private flag error');
      return false;
    });
    const first = await tick('failed', 'EMAIL_IMPORT_FLAG_UNCONFIRMED');
    assert.equal(first.lastSuccessAt, undefined);
    for (const user of users) assert.equal(activity.isEmailProcessed(messageId, user), true);
    assert.deepEqual(calls, users);
    assert.deepEqual(seen, []);
    assert.equal((await tick('failed', 'EMAIL_IMPORT_FLAG_UNCONFIRMED')).lastSuccessAt, undefined);
    assert.equal(flags.mock.callCount(), 4);
    flags.mock.restore();
    const recovery = await tick('success');
    assert.ok(recovery.lastFailureAt);
    assert.deepEqual(calls, users);
    assert.deepEqual(seen, [1, 2]);
    for (const user of users) assert.equal(activity.listAiImports(user).length, 1);
  });
}

for (const index of [0, 1]) {
  test('a processing error takes precedence over an unconfirmed flag for owner ' + index, async t => {
    const { users, messageId, calls } = setup(t, user => {
      if (user === users[index]) throw new Error('private model error');
    });
    const tick = await scheduledImport(t);
    const flag = t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async () => false);
    assert.equal((await tick('failed', 'EMAIL_IMPORT_FAILED')).lastSuccessAt, undefined);
    assert.equal(flag.mock.callCount(), 1);
    assert.deepEqual(calls, users);
    assert.equal(activity.isEmailProcessed(messageId, users[index]), false);
    assert.equal(activity.isEmailProcessed(messageId, users[1 - index]), true);
  });
}

test('the import job records maintenance between messages and resumes from the remaining owner', async t => {
  const { enterMaintenance, exitMaintenance } = await import('./runtime/maintenance.js');
  const { users, messageId, calls } = setup(t);
  const tick = await scheduledImport(t);
  let transition: Promise<void> | undefined;
  const flag = t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async () => {
    transition = enterMaintenance();
    return true;
  });
  try {
    assert.equal((await tick('skipped', 'EMAIL_IMPORT_PAUSED')).lastSuccessAt, undefined);
    assert.ok(transition);
  } finally {
    if (transition) { await transition; await exitMaintenance(); }
    flag.mock.restore();
  }
  assert.deepEqual(calls, [users[0]]);
  assert.equal(activity.isEmailProcessed(messageId, users[0]), true);
  assert.equal(activity.isEmailProcessed(messageId, users[1]), false);
  await tick('success');
  assert.deepEqual(calls, users);
});

for (const problem of ['error', 'close', 'timeout']) {
  test('the import job preserves a flag warning when the session also fails: ' + problem, async t => {
    const { users, calls, messageId, seen } = setup(t);
    const tick = await scheduledImport(t);
    const { allLogs } = await import('./log-service.js');
    const prior = allLogs().length;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let reached!: () => void;
    const pending = new Promise<void>(resolve => { reached = resolve; });
    const flag = t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async function (this: ImapFlow) {
      reached();
      if (problem === 'error') this.emit('error', new Error('private connection error'));
      if (problem === 'close') this.close();
      return new Promise<boolean>(() => {});
    });
    const run = tick('failed', 'EMAIL_IMPORT_FAILED');
    await Promise.race([pending, run]);
    assert.equal(flag.mock.callCount(), 1);
    if (problem === 'timeout') t.mock.timers.tick(15_000);
    assert.equal((await run).lastSuccessAt, undefined);
    assert.deepEqual(calls, [users[0]]);
    assert.equal(activity.isEmailProcessed(messageId, users[0]), true);
    assert.equal(activity.isEmailProcessed(messageId, users[1]), false);
    const logs = allLogs().slice(prior);
    assert.ok(logs.some(log => log.level === 'warn'
      && (log.data as { event?: string })?.event === 'EMAIL_IMPORT_FLAG_UNCONFIRMED'));
    assert.doesNotMatch(JSON.stringify(logs), /private connection error/);
    flag.mock.restore();
    await tick('success');
    assert.deepEqual(calls, users);
    assert.deepEqual(seen, [1, 2]);
  });
}

for (const step of ['connect', 'getMailboxLock', 'fetchAll']) {
  test('the import job stops before the next mailbox command in maintenance: ' + step, async t => {
    const { enterMaintenance, exitMaintenance } = await import('./runtime/maintenance.js');
    const { users, messageId, calls, seen } = setup(t);
    const tick = await scheduledImport(t);
    let transition: Promise<void> | undefined;
    const trace: string[] = [];
    function enter(phase: string) {
      trace.push(phase);
      if (step === phase) transition = enterMaintenance();
    }
    const connect = t.mock.method(ImapFlow.prototype, 'connect', async () => { enter('connect'); });
    const lock = t.mock.method(ImapFlow.prototype, 'getMailboxLock', async () => {
      enter('getMailboxLock');
      return { release() { trace.push('release'); } };
    });
    const fetch = t.mock.method(ImapFlow.prototype, 'fetchAll', async () => { enter('fetchAll'); return []; });
    const logout = t.mock.method(ImapFlow.prototype, 'logout', async () => { trace.push('logout'); });
    try {
      assert.equal((await tick('skipped', 'EMAIL_IMPORT_PAUSED')).lastSuccessAt, undefined);
      assert.ok(transition);
    } finally {
      if (transition) { await transition; await exitMaintenance(); }
      for (const command of [connect, lock, fetch, logout]) command.mock.restore();
    }
    const acquired = step === 'connect' ? [] : ['getMailboxLock'];
    const fetched = step === 'fetchAll' ? ['fetchAll'] : [];
    assert.deepEqual(trace, ['connect', ...acquired, ...fetched, ...(acquired.length ? ['release'] : []), 'logout']);
    assert.deepEqual(calls, []);
    assert.deepEqual(seen, []);
    assert.equal(activity.isEmailProcessed(messageId, users[0]), false);
    await tick('success');
    assert.deepEqual(calls, users);
  });
}

for (const problem of ['logout-false', 'logout-error', 'logout-timeout', 'release', 'model-close', 'model-error', 'after-flag']) {
  test('the import job reports simultaneous maintenance and IMAP failure: ' + problem, async t => {
    const { enterMaintenance, exitMaintenance } = await import('./runtime/maintenance.js');
    const { allLogs } = await import('./log-service.js');
    let transition: Promise<void> | undefined;
    let client!: ImapFlow;
    const { users, messageId, calls } = setup(t, () => {
      if (transition || !problem.startsWith('model')) return;
      if (problem === 'model-close') client.close();
      else client.emit('error', new Error('private interruption'));
      transition = enterMaintenance();
    });
    const tick = await scheduledImport(t);
    const prior = allLogs().length;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const login = t.mock.method(ImapFlow.prototype, 'connect', async function (this: ImapFlow) {
      client = this;
      if (problem.startsWith('logout')) transition = enterMaintenance();
    });
    const lock = t.mock.method(ImapFlow.prototype, 'getMailboxLock', async () => {
      if (problem === 'release') transition = enterMaintenance();
      return { release() { if (problem === 'release') throw new Error('private release'); } };
    });
    const flag = t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async () => {
      transition = enterMaintenance();
      return false;
    });
    let entered!: () => void;
    const leaving = new Promise<void>(resolve => { entered = resolve; });
    const logout = t.mock.method(ImapFlow.prototype, 'logout', async () => {
      entered();
      if (problem === 'logout-timeout') return new Promise<boolean>(() => {});
      if (problem === 'logout-error') throw new Error('private termination');
      return false;
    });
    try {
      const pending = tick('failed', 'EMAIL_IMPORT_FAILED');
      if (problem === 'logout-timeout') {
        await Promise.race([pending, leaving]);
        t.mock.timers.tick(15_000);
      }
      assert.equal((await pending).lastSuccessAt, undefined);
      assert.ok(transition);
    } finally {
      if (transition) { await transition; await exitMaintenance(); }
      for (const command of [login, lock, flag, logout]) command.mock.restore();
    }
    const logs = allLogs().slice(prior);
    const events = logs.map(log => (log.data as { event?: string })?.event);
    assert.ok(events.includes('EMAIL_IMPORT_PAUSED'));
    const saved = problem === 'after-flag';
    assert.equal(events.includes('EMAIL_IMPORT_FLAG_UNCONFIRMED'), saved);
    assert.doesNotMatch(JSON.stringify(logs), /private (?:interruption|release|termination)/);
    assert.equal(activity.isEmailProcessed(messageId, users[0]), saved);
    assert.equal(activity.isEmailProcessed(messageId, users[1]), false);
    assert.deepEqual(calls, saved || problem.startsWith('model') ? [users[0]] : []);
    await tick('success');
    assert.deepEqual(calls, problem.startsWith('model') ? [users[0], ...users] : users);
  });
}
