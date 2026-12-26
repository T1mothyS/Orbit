// Only run in the disposable, marked directory created by orbit-command.test.ts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import initSqlJs from 'sql.js';

const root = process.env.DATA_DIR;
const [action, boundary] = process.argv.slice(2);
if (process.env.NODE_ENV !== 'test' || !root || path.dirname(fs.realpathSync(root)) !== fs.realpathSync(os.tmpdir()) ||
    !path.basename(root).startsWith('orbit-command-crash-') ||
    !['prepared', 'committed'].includes(boundary) || !['start', 'restart', 'legacy'].includes(action) ||
    fs.readFileSync(path.join(root, '.synthetic-command'), 'utf8') !== boundary) {
  throw new Error('Synthetic command fixture required');
}
const { workBuddyProvider } = await import('./ai-provider-workbuddy.js');
let generated = 0;
workBuddyProvider.generate = async () => {
  generated++;
  return JSON.stringify({
    intent: 'create', reply: '待确认',
    operations: [{ type: 'create', data: {
      title: '合成活动', start_time: '2026-10-28T15:00:00', end_time: '2026-10-28T17:00:00', type: 'event',
    } }],
  });
};
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const { queryAll, run } = await import('./database/connection.js');
const queue = await import('./orbit-queue.js');
const store = await import('./orbit-store.js');
const state = await import('./ai-chat-state.js');
const { getAllSchedules } = await import('./schedule-store.js');
const uid = 'synthetic-crash-owner', id = 'command-crash-request';
const journal = path.join(root, '.persistence-undo.json');

if (action === 'start') {
  const stamp = new Date().toISOString();
  db.createUser({ id: uid, email: 'command@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
  db.upsertUserApiKey({ id: randomUUID(), user_id: uid, api_key: 'synthetic-only',
    base_url: null, created_at: stamp, updated_at: stamp });
  const cid = store.createConversation(uid, '合成中断').id;
  const SQL = await initSqlJs();
  const rename = fs.renameSync;
  let finalImage = false;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (to === path.join(root, 'chat.db')) {
      const candidate = new SQL.Database(fs.readFileSync(to));
      const statement = candidate.prepare('SELECT state FROM orbit_requests WHERE id=? AND user_id=?');
      try {
        statement.bind([id, uid]);
        finalImage = statement.step() && statement.getAsObject().state === 'completed';
      } finally { statement.free(); candidate.close(); }
      if (finalImage && boundary === 'prepared') {
        assert.equal(JSON.parse(fs.readFileSync(journal, 'utf8')).phase, 'prepared');
        process.exit(86);
      }
    } else if (finalImage && to === journal && JSON.parse(fs.readFileSync(to, 'utf8')).phase === 'committed') {
      process.exit(87);
    }
  };
  queue.submitOrbitRequest(uid, {
    requestId: id, conversationId: cid, targetDate: '2026-10-22', text: '创建10月28日15点到17点的日程，合成活动',
  });
  await wait(10000);
  throw new Error('completion boundary not observed');
}

assert.equal(fs.existsSync(journal), false);
assert.equal(fs.existsSync(path.join(root, '.persistence-undo.active')), false);
const row = () => store.getRequest(uid, id)!;
const cid = row().conversation_id;
const messages = (role: string) => queryAll<{ id: string; plan: string }>(
  'SELECT id,plan FROM ai_schedule_messages WHERE user_id=? AND conversation_id=? AND role=?', [uid, cid, role],
);
assert.equal(generated, 0);
assert.equal(messages('user').length, 1);
if (action === 'restart') {
  assert.equal(getAllSchedules(uid).length, 0);
  if (boundary === 'prepared') {
    assert.equal(row().state, 'interrupted');
    assert.equal(messages('assistant').length, 0);
    assert.equal(state.activeAiPlan(uid, cid), undefined);
    queue.retryOrbitRequest(uid, id);
    for (let i = 0; i < 200 && ['queued', 'running'].includes(row().state); i++) await wait(20);
    assert.equal(generated, 1);
  }
  assert.equal(row().state, 'completed');
  assert.equal(messages('assistant').length, 1);
  assert.equal(messages('user').length, 1);
  assert.equal(store.requestExecution(row()).responseMessageId, messages('assistant')[0].id);
  assert.equal(queue.retryOrbitRequest(uid, id).state, 'completed');
  assert.equal(getAllSchedules(uid).length, 0);
  const plan = state.activeAiPlan(uid, cid)!;
  assert.equal(plan.id, JSON.parse(row().result!).plan.id);
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const confirm = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ai-chat/confirm`, {
        method: 'POST', headers: { Authorization: 'Bearer ' + api.signUserToken(db.getUserById(uid)!), 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId: plan.id, expectedRevision: 1 }),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const result = await confirm();
    assert.equal(result.changedDetails.created.length, 1);
    assert.deepEqual(await confirm(), result);
    assert.equal(getAllSchedules(uid).length, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  // Simulate an older server's split commit after the user already confirmed.
  const meta = store.requestExecution(row());
  delete meta.responseMessageId;
  run("UPDATE orbit_requests SET state='running',result=NULL,execution_meta=? WHERE id=? AND user_id=?",
    [JSON.stringify(meta), id, uid]);
} else {
  assert.equal(row().state, 'interrupted');
  const before = messages('assistant');
  assert.equal(before.length, 1);
  const planId = JSON.parse(before[0].plan).id;
  assert.equal(state.resolveAiPlan(uid, planId)?.state, 'completed');
  assert.ok(db.getOperationResult(uid, 'ai-plan', planId));
  assert.throws(() => queue.retryOrbitRequest(uid, id), /核对|已有回复/);
  assert.equal(generated, 0);
  assert.deepEqual(messages('assistant'), before);
  assert.equal(getAllSchedules(uid).length, 1);
}
console.log('verified command recovery', action, boundary);
