import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { ImapFlow } from 'imapflow';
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
