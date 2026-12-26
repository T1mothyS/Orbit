import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import initSqlJs, { type Database } from 'sql.js';
import { setTimeout as wait } from 'node:timers/promises';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { ProviderRequest } from './ai-provider-contract.js';

const root = createTemporaryFixture('orbit-command-');
Object.assign(process.env, {
  DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false',
  SMTP_PASS: '', IMAP_PASS: '', BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
const SQL = await initSqlJs();
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const queue = await import('./orbit-queue.js');
const store = await import('./orbit-store.js');
const state = await import('./ai-chat-state.js');
const { queryAll, run } = await import('./database/connection.js');
const { getAllSchedules } = await import('./schedule-store.js');
const { workBuddyProvider } = await import('./ai-provider-workbuddy.js');
const stamp = new Date().toISOString();
const owner = db.createUser({
  id: 'command-owner', email: 'command@example.invalid', password_hash: 'synthetic',
  role: 'user', disabled: 0, created_at: stamp, updated_at: stamp,
});
const uid = owner.id;
const rotate = (value: string) => db.upsertUserApiKey({
  id: randomUUID(), user_id: uid, api_key: value, base_url: null, created_at: stamp, updated_at: stamp,
});
rotate('synthetic-only');
const server = api.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;
test.after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});
const request = (url: string, body?: unknown, method = 'POST') => fetch(base + url, {
  // A socket idle across unrelated test cases may be closed as the next POST starts.
  method, headers: { Authorization: 'Bearer ' + api.signUserToken(owner), 'Content-Type': 'application/json', Connection: 'close' },
  body: JSON.stringify(body),
});
const conversation = () => store.createConversation(uid, '合成场景').id;
const draftText = '创建10月28日15点到17点的日程，合成活动';
const answerText = '请解释什么是万有引力';
const wire = JSON.stringify({
  intent: 'create', reply: '待确认', operations: [{
    type: 'create', data: { title: '合成活动', start_time: '2026-10-28T15:00:00', end_time: '2026-10-28T17:00:00', type: 'event' },
  }],
});
function mockModel(t: TestContext, generate = async (req: ProviderRequest) => req.responseMode === 'draft' ? wire : '合成回复') {
  return t.mock.method(workBuddyProvider, 'generate', generate);
}
const body = (text: string, conversationId = conversation(), requestId: string = randomUUID()) =>
  ({ text, conversationId, requestId, targetDate: '2026-10-22' });
async function settle(id: string) {
  for (let i = 0; i < 400; i++) {
    const row = store.getRequest(uid, id)!;
    if (!['queued', 'running'].includes(row.state)) return row;
    await wait(20);
  }
  throw new Error('queue did not settle');
}
async function send(input: ReturnType<typeof body>) {
  assert.equal((await request('/api/orbit/requests', input)).status, 202);
  return settle(input.requestId);
}
const messages = (cid: string, role = 'assistant') => queryAll<{ id: string; plan: string | null; content: string }>(
  'SELECT id,plan,content FROM ai_schedule_messages WHERE user_id=? AND conversation_id=? AND role=? ORDER BY rowid', [uid, cid, role],
);
const resultPlan = (row: Awaited<ReturnType<typeof send>>) => {
  assert.equal(row.state, 'completed');
  const result = JSON.parse(row.result!);
  assert.ok(result.requiresConfirmation && result.plan.id);
  return state.resolveAiPlan(uid, result.plan.id)!;
};
function first(connection: Database, sql: string, args: string[]) {
  const statement = connection.prepare(sql);
  try {
    statement.bind(args);
    if (statement.step()) return statement.getAsObject();
  } finally { statement.free(); }
}
// Observe the actual candidate chat file. Reject only one specified pre-decision publication.
// A rollback, journal cleanup and any subsequent error write must run normally.
function rejectPublication(t: TestContext, matches: (connection: Database) => boolean, limit = 1) {
  let rejected = 0;
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (rejected < limit && to === path.join(root, 'chat.db') && String(from).startsWith(to + '.pending-')) {
      const candidate = new SQL.Database(fs.readFileSync(from));
      try {
        if (matches(candidate)) {
          rejected++;
          throw new Error('synthetic-private-publication-fault');
        }
      } finally { candidate.close(); }
    }
    return rename(from, to);
  });
  return () => assert.equal(rejected, limit, 'expected the targeted file publication');
}
const rejectCompletion = (t: TestContext, id: string) => rejectPublication(t, candidate =>
  first(candidate, 'SELECT state FROM orbit_requests WHERE user_id=? AND id=?', [uid, id])?.state === 'completed');

for (const text of ['今天有什么日程', '今天天气怎么样', answerText, draftText]) {
  test(`completion and assistant message have a single commit for ${text}`, async t => {
    mockModel(t);
    const input = body(text);
    const { conversationId: cid, requestId: id } = input;
    const check = rejectCompletion(t, id);
    const failed = await send(input);
    check();
    assert.equal(failed.state, 'failed');
    assert.doesNotMatch(JSON.stringify(failed), /synthetic-private-publication-fault/);
    assert.equal(messages(cid, 'user').length, 1);
    assert.deepEqual(messages(cid), []);
    assert.equal(state.activeAiPlan(uid, cid), undefined);
    assert.ok(![...state.aiSchedulePlans.values()].some(plan => plan.conversationId === cid));
    assert.equal((await request('/api/orbit/requests/' + id + '/retry', {})).status, 200);
    const retried = await settle(id);
    assert.equal(retried.state, 'completed');
    assert.equal(store.requestExecution(retried).attempt, 2);
    assert.equal(messages(cid).length, 1);
    assert.equal(store.requestExecution(retried).responseMessageId, messages(cid)[0].id);
    assert.equal(messages(cid, 'user').length, 1);
    assert.equal((await send(input)).state, 'completed');
    assert.equal(messages(cid).length, 1);
    if (text === draftText) assert.equal(state.activeAiPlan(uid, cid)?.id, resultPlan(retried).id);
    assert.equal(getAllSchedules(uid).length, 0);
  });
}

test('an edit in chat and an unrelated topic leave the existing draft intact on delivery failure', async t => {
  mockModel(t);
  const cid = conversation();
  const original = resultPlan(await send(body(draftText, cid)));
  for (const text of ['改到下午五点', '取消计划', answerText]) {
    const input = body(text, cid);
    const check = rejectCompletion(t, input.requestId);
    assert.equal((await send(input)).state, 'failed');
    check();
    const plan = state.activeAiPlan(uid, cid)!;
    assert.equal(plan.id, original.id);
    assert.equal(plan.revision, original.revision);
    assert.deepEqual(plan.operations, original.operations);
    assert.equal(messages(cid).length, 1);
  }
  assert.equal((await send(body('改到下午五点', cid))).state, 'completed');
  const edited = state.activeAiPlan(uid, cid)!;
  assert.equal(edited.revision, 2);
  assert.match(edited.operations[0].data.start_time, /T17:00/);
  assert.equal(getAllSchedules(uid).length, 0);
});

test('resuming a plan rolls back suspension, activation and the conversation pointer together', async t => {
  mockModel(t);
  const cid = conversation();
  const firstPlan = resultPlan(await send(body(draftText, cid)));
  assert.equal((await request('/api/ai-chat/plans/' + firstPlan.id + '/suspend', { expectedRevision: 1 })).status, 200);
  const active = resultPlan(await send(body(draftText, cid)));
  const check = rejectPublication(t, candidate => {
    const plan = first(candidate, 'SELECT plan FROM ai_schedule_messages WHERE id=?', [firstPlan.historyMessageId!]);
    return !!plan && JSON.parse(String(plan.plan)).state === 'pending';
  });
  const resume = () => request('/api/ai-chat/plans/' + firstPlan.id + '/resume', { expectedRevision: 2 });
  assert.ok((await resume()).status >= 400);
  check();
  assert.equal(state.activeAiPlan(uid, cid)?.id, active.id);
  assert.equal(state.resolveAiPlan(uid, active.id)?.revision, 1);
  assert.equal(state.resolveAiPlan(uid, firstPlan.id)?.state, 'suspended');
  assert.equal((await resume()).status, 200);
  assert.equal(state.activeAiPlan(uid, cid)?.id, firstPlan.id);
  assert.equal(state.resolveAiPlan(uid, firstPlan.id)?.revision, 3);
  assert.equal(state.resolveAiPlan(uid, active.id)?.state, 'suspended');
});

test('legacy cancel checks a supplied revision and still accepts a legacy body for its current plan', async t => {
  mockModel(t);
  const cid = conversation();
  const plan = resultPlan(await send(body(draftText, cid)));
  assert.equal((await send(body('改到下午五点', cid))).state, 'completed');
  const url = '/api/ai-schedule/history/' + plan.historyMessageId;
  for (const expectedRevision of [1, null, '2', undefined]) {
    assert.equal((await request(url, { plan: null, expectedRevision, content: 'stale' }, 'PATCH')).status, 409);
    assert.equal(state.activeAiPlan(uid, cid)?.revision, 2);
    assert.notEqual(messages(cid)[0].content, 'stale');
  }
  assert.equal((await request(url, { plan: null, expectedRevision: 2 }, 'PATCH')).status, 200);
  assert.equal(state.resolveAiPlan(uid, plan.id)?.state, 'cancelled');
  const original = resultPlan(await send(body(draftText)));
  assert.equal((await request('/api/ai-schedule/history/' + original.historyMessageId, { plan: null }, 'PATCH')).status, 200);
  assert.equal(state.resolveAiPlan(uid, original.id)?.state, 'cancelled');
  assert.equal(getAllSchedules(uid).length, 0);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}

async function waitForProvider(signal: ReturnType<typeof deferred>, id: string) {
  const reached = await Promise.race([signal.promise.then(() => true), settle(id).then(() => false)]);
  assert.ok(reached, 'command settled without reaching the model');
}

test('a stopped command cannot publish into a new attempt or recreate steps after clear', async t => {
  const entered = deferred(), release = deferred(), next = deferred(), finish = deferred();
  let previous!: ProviderRequest;
  let calls = 0;
  mockModel(t, async req => {
    if (++calls === 1) {
      previous = req;
      entered.resolve();
      await release.promise;
      throw new Error('late-error');
    }
    next.resolve();
    await finish.promise;
    return '唯一的新回复';
  });
  const input = body(answerText);
  const { requestId: id, conversationId: cid } = input;
  const steps = () => queryAll('SELECT * FROM orbit_request_steps WHERE user_id=? AND request_id=?', [uid, id]);
  const late = () => {
    previous.onStep!({ id: 'late', label: 'late', state: 'completed', at: stamp });
    previous.onEvidence!({ tool: 'search', args: {}, data: 'late' });
  };
  try {
    queue.submitOrbitRequest(uid, input);
    await waitForProvider(entered, id);
    queue.cancelOrbitRequest(uid, id);
    late();
    const afterCancel = steps().length;
    assert.equal((await request('/api/ai-schedule/history?conversationId=' + cid, undefined, 'DELETE')).status, 200);
    late();
    const afterClear = steps().length;
    assert.equal(queue.submitOrbitRequest(uid, input).state, 'queued');
    release.resolve();
    const arrived = await Promise.race([next.promise.then(() => true), settle(id).then(() => false)]);
    assert.ok(arrived, 'the old catch must not replace the queued request');
    late();
    assert.equal(afterCancel, 0);
    assert.equal(afterClear, 0);
    assert.deepEqual(steps(), []);
    assert.deepEqual(store.requestExecution(store.getRequest(uid, id)!).evidence || [], []);
    finish.resolve();
    const completed = await settle(id);
    assert.equal(completed.state, 'completed');
    assert.equal(store.requestExecution(completed).attempt, 1);
    late();
    assert.deepEqual(steps(), []);
    assert.deepEqual(messages(cid).map(m => m.content), ['唯一的新回复']);
  } finally {
    release.resolve();
    finish.resolve();
    await settle(id);
  }
});

test('replay of an existing durable response is blocked after an older interrupted publication', async t => {
  const model = mockModel(t);
  const input = body(draftText);
  const plan = resultPlan(await send(input));
  const { requestId: id, conversationId: cid } = input;
  for (const legacy of ['failed', 'running', 'cancelled', 'queued']) {
    const meta = store.requestExecution(store.getRequest(uid, id)!);
    delete meta.responseMessageId;
    run('UPDATE orbit_requests SET state=?,result=NULL,execution_meta=? WHERE id=? AND user_id=?',
      [legacy, JSON.stringify(meta), id, uid]);
    if (legacy === 'running' || legacy === 'queued') queue.recoverOrbitQueue();
    const current = await settle(id);
    assert.ok(['interrupted', 'failed', 'cancelled'].includes(current.state));
    assert.throws(() => queue.retryOrbitRequest(uid, id), /核对|已有回复/);
    assert.deepEqual(store.getRequest(uid, id), current);
    assert.equal(messages(cid).length, 1);
    assert.equal(state.activeAiPlan(uid, cid)?.id, plan.id);
    assert.equal(model.mock.callCount(), 1);
    assert.equal(getAllSchedules(uid).length, 0);
  }
});

test('retry occupies the same bounded queue as a new submission, with idempotent replay still available', async () => {
  const cid = conversation(), blocked = body(answerText, cid);
  const pending = Array.from({ length: 20 }, () => body(answerText, cid));
  const release = deferred();
  const previous = queue.setOrbitWorker(async () => {
    await release.promise;
    throw new Error('synthetic stop');
  });
  try {
    queue.submitOrbitRequest(uid, blocked);
    queue.cancelOrbitRequest(uid, blocked.requestId);
    for (const item of pending) queue.submitOrbitRequest(uid, item);
    assert.equal(queue.submitOrbitRequest(uid, pending[5]).id, pending[5].requestId);
    assert.throws(() => queue.submitOrbitRequest(uid, body(answerText, cid)), /队列已满/);
    assert.throws(() => queue.retryOrbitRequest(uid, pending[5].requestId + '-missing'), /不存在/);
    // A full queue can exist without a live pump after a restart.
    run("UPDATE orbit_requests SET state='failed' WHERE id=? AND user_id=?", [pending[6].requestId, uid]);
    const extra = body(answerText, cid);
    queue.submitOrbitRequest(uid, extra);
    assert.throws(() => queue.retryOrbitRequest(uid, pending[6].requestId), /队列已满/);
    assert.equal(store.getRequest(uid, pending[6].requestId)?.state, 'failed');
    queue.cancelOrbitRequest(uid, extra.requestId);
    assert.equal(queue.retryOrbitRequest(uid, pending[6].requestId).state, 'queued');
  } finally {
    for (const row of queue.listOrbitRequests(uid, cid)) queue.cancelOrbitRequest(uid, row.id);
    release.resolve();
    queue.setOrbitWorker(previous);
    await wait(5);
  }
});

test('a connection change invalidates queued and in-flight generations even within the same millisecond', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 1000 });
  rotate('synthetic-first');
  const entered = deferred(), release = deferred();
  const model = mockModel(t, async () => {
    entered.resolve();
    await release.promise;
    return wire;
  });
  const cid = conversation(), one = body(draftText, cid), two = body(draftText, cid);
  queue.submitOrbitRequest(uid, one);
  await waitForProvider(entered, one.requestId);
  try {
    assert.equal(queue.submitOrbitRequest(uid, two).state, 'queued');
    rotate('synthetic-second');
  } finally { release.resolve(); }
  for (const item of [one, two]) {
    const failed = await settle(item.requestId);
    assert.equal(failed.state, 'failed');
    assert.equal(store.requestExecution(failed).errorInfo?.code, 'AUTH');
  }
  assert.equal(model.mock.callCount(), 1);
  assert.deepEqual(messages(cid), []);
  assert.equal(state.activeAiPlan(uid, cid), undefined);
});

test('a manual revision while generation is pending takes precedence over a delayed replacement', async t => {
  const entered = deferred(), release = deferred();
  let calls = 0;
  mockModel(t, async () => {
    if (++calls === 2) {
      entered.resolve();
      await release.promise;
    }
    return wire;
  });
  const cid = conversation();
  const plan = resultPlan(await send(body(draftText, cid)));
  const extra = body(draftText, cid);
  queue.submitOrbitRequest(uid, extra);
  try {
    await waitForProvider(entered, extra.requestId);
    assert.equal(state.activeAiPlan(uid, cid)?.id, plan.id);
    state.reviseAiPlan(state.resolveAiPlan(uid, plan.id)!, 0,
      { startTime: '2026-10-28T14:00:00', endTime: '2026-10-28T16:00:00' }, 1);
  } finally { release.resolve(); }
  assert.equal((await settle(extra.requestId)).state, 'failed');
  const current = state.activeAiPlan(uid, cid)!;
  assert.equal(current.id, plan.id);
  assert.equal(current.revision, 2);
  assert.equal(messages(cid).length, 1);
  assert.equal(getAllSchedules(uid).length, 0);
});

test('a timed-out provider cannot publish or append steps, even after returning normally', async t => {
  mockModel(t, async req => {
    req.controller!.abort();
    req.onStep!({ id: 'after-timeout', at: stamp, label: 'late', state: 'completed' });
    return wire;
  });
  const cid = conversation(), row = await send(body(draftText, cid));
  assert.equal(row.state, 'failed');
  assert.equal(store.requestExecution(row).errorInfo?.code, 'NETWORK');
  assert.deepEqual(queryAll('SELECT id FROM orbit_request_steps WHERE user_id=? AND request_id=?', [uid, row.id]), []);
  assert.deepEqual(messages(cid), []);
});

for (const boundary of ['prepared', 'committed']) {
  test(`restart after ${boundary} publication keeps one plan, one confirmation and no implicit replay`, () => {
    const folder = createTemporaryFixture('orbit-command-crash-');
    fs.writeFileSync(path.join(folder, '.synthetic-command'), boundary, { flag: 'wx' });
    const entry = fileURLToPath(new URL('./orbit-command-crash.fixture.ts', import.meta.url));
    for (const action of ['start', 'restart', 'legacy']) {
      const child = spawnSync(process.execPath, ['--import', 'tsx', entry, action, boundary], {
        env: { ...process.env, DATA_DIR: folder }, encoding: 'utf8', timeout: 60000,
      });
      assert.equal(child.status, action === 'start' ? (boundary === 'prepared' ? 86 : 87) : 0,
        String(child.error || '') + child.stderr + child.stdout);
      if (action !== 'start') assert.match(child.stdout, new RegExp('verified command recovery ' + action + ' ' + boundary));
    }
  });
}

test('worker cannot publish outside its synchronous finalizer or return an unpaired completion', async () => {
  const cid = conversation(), ids: string[] = [];
  const scenarios = ['early', 'mismatch', 'duplicate', 'thenable'];
  for (const scenario of scenarios) {
    const input = body(answerText, cid);
    const save = () => state.saveAiScheduleResponseHistory(uid, { intent: 'chat', reply: 'synthetic' }).id;
    const previous = queue.setOrbitWorker(async () => {
      const early = scenario === 'early' && save();
      return () => {
        const historyMessageId = early || save();
        if (scenario === 'duplicate') save();
        if (scenario === 'thenable') return { historyMessageId, then() { throw new Error('must not be called'); } };
        return { historyMessageId: scenario === 'mismatch' ? randomUUID() : historyMessageId };
      };
    });
    try {
      const row = await send(input);
      ids.push(row.id);
      assert.equal(row.state, 'failed', scenario);
      assert.equal(row.result, null);
      assert.deepEqual(messages(cid), [], scenario);
    } finally { queue.setOrbitWorker(previous); }
  }
  assert.equal(new Set(ids).size, scenarios.length);
});

test('a detached attempt cannot write history or query a private tool after it has completed', async t => {
  const after = deferred(), checked = deferred();
  let late: unknown, tool: unknown;
  mockModel(t, async req => {
    const calendar = req.tools!.find(item => item.name === 'calendar');
    void after.promise.then(async () => {
      try { state.saveAiScheduleResponseHistory(uid, { intent: 'chat', reply: 'late' }); }
      catch (reason) { late = reason; }
      try { await calendar!.execute({ date: '2026-10-22' }); }
      catch (reason) { tool = reason; }
      checked.resolve();
    });
    assert.ok(calendar);
    return wire;
  });
  const cid = conversation();
  const row = await send(body(draftText, cid));
  assert.equal(row.state, 'completed');
  after.resolve();
  await checked.promise;
  assert.ok(late instanceof Error);
  assert.ok(tool instanceof Error && /取消|结束|当前/.test(tool.message));
  assert.equal(messages(cid).length, 1);
  assert.equal(getAllSchedules(uid).length, 0);
});

for (const same of [true, false]) {
  test(`legacy HTTP and SSE remain bound to the observed generation after ID reuse, same conversation = ${same}`, { timeout: 20000 }, async t => {
    // Same user, id, timestamp, text, attempt and sometimes even conversation.
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const entered = deferred(), release = deferred();
    let calls = 0;
    mockModel(t, async () => {
      if (++calls === 1) { entered.resolve(); await release.promise; return '旧回复'; }
      return '新回复';
    });
    const original = body(answerText);
    const { requestId: id, conversationId: cid } = original;
    const replacement = body(answerText, same ? cid : conversation(), id);
    const waiting = request('/api/ai-chat', original);
    try {
      await Promise.race([entered.promise, waiting.then(() => assert.fail('unexpected early result'))]);
      const old = store.getRequest(uid, id)!;
      const response = await request('/api/orbit/requests/' + id + '/events', undefined, 'GET');
      assert.equal(response.status, 200);
      const stream = response.text();
      queue.cancelOrbitRequest(uid, id);
      store.clearConversationHistory(uid, cid);
      queue.submitOrbitRequest(uid, replacement);
      release.resolve();
      const latest = await settle(id);
      assert.equal(latest.state, 'completed');
      assert.equal(latest.created_at, old.created_at);
      assert.equal(JSON.parse(latest.result!).reply, '新回复');
      const legacy = await waiting;
      const events = (await stream).split('\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)));
      assert.deepEqual([legacy.status, events.map(event => event.state)], [404, ['running']]);
      assert.doesNotMatch(await legacy.text(), /新回复/);
      assert.equal(calls, 2);
    } finally { release.resolve(); }
  });
}

test('maintenance releases an admitted legacy HTTP wait and resumes its queued generation once', { timeout: 20000 }, async t => {
  const maintenance = await import('./runtime/maintenance.js');
  const entered = deferred(), release = deferred();
  const cid = conversation(), first = body(answerText, cid), queued = body(answerText, cid);
  const model = mockModel(t, async () => {
    entered.resolve();
    await release.promise;
    return '已恢复';
  });
  maintenance.coordinateMaintenance({ drainTimeoutMs: 4000 });
  const receipt = await request('/api/orbit/requests', first);
  assert.equal(receipt.status, 202);
  await waitForProvider(entered, first.requestId);
  const abort = new AbortController();
  const waiting = fetch(base + '/api/ai-chat', {
    method: 'POST', body: JSON.stringify(queued), signal: abort.signal,
    headers: { Authorization: 'Bearer ' + api.signUserToken(owner), 'Content-Type': 'application/json' },
  });
  try {
    for (let i = 0; i < 300 && !store.getRequest(uid, queued.requestId); i++) await wait(10);
    assert.equal(store.getRequest(uid, queued.requestId)?.state, 'queued');
    const entering = maintenance.enterMaintenance();
    release.resolve();
    await entering;
    assert.equal(maintenance.maintenanceStatus().activeWriters, 0);
    assert.equal(store.getRequest(uid, first.requestId)?.state, 'completed');
    assert.equal(store.getRequest(uid, queued.requestId)?.state, 'queued');
    assert.equal(model.mock.callCount(), 1);
    const legacy = await waiting;
    const result = await legacy.json();
    assert.equal(legacy.status, 503);
    assert.equal(result.code, 'ORBIT_MAINTENANCE');
    assert.equal(result.accepted, true);
    assert.equal(result.requestId, queued.requestId);
    await maintenance.exitMaintenance();
    assert.equal((await settle(queued.requestId)).state, 'completed');
    assert.equal((await request('/api/ai-chat', queued)).status, 200);
    assert.equal(model.mock.callCount(), 2);
  } finally {
    release.resolve();
    abort.abort();
    await waiting.catch(() => {});
    if (maintenance.maintenanceStatus().state === 'MAINTENANCE') await maintenance.exitMaintenance();
  }
});

for (const target of ['failed', 'partial']) {
  test(`a transient ${target} publication failure never calls the provider twice or detaches a running row`, async t => {
    const { AiExecutionError } = await import('./ai-execution.js');
    const model = mockModel(t, async req => {
      if (target === 'partial') {
        req.onEvidence!({ tool: 'search', args: { q: 'simple' }, data: 'synthetic' });
        throw new AiExecutionError('BUDGET', 'synthetic');
      }
      throw new AiExecutionError('MODEL_OUTPUT', 'synthetic');
    });
    const input = body(answerText);
    const check = rejectPublication(t, candidate =>
      first(candidate, 'SELECT state FROM orbit_requests WHERE user_id=? AND id=?', [uid, input.requestId])?.state === target);
    await request('/api/orbit/requests', input);
    for (let i = 0; i < 50 && store.getRequest(uid, input.requestId)?.state === 'running'; ++i) await wait(10);
    check();
    const row = store.getRequest(uid, input.requestId)!;
    assert.equal(row.state, target);
    assert.equal(store.requestExecution(row).attempt, 1);
    assert.equal(model.mock.callCount(), 1);
    if (target === 'partial') assert.equal(JSON.parse(row.result!).evidence[0].data, 'synthetic');
    assert.deepEqual(messages(input.conversationId), []);
  });
}

test('after an extended storage failure, the next resume reconciles abandoned work without regenerating it', async t => {
  const cid = conversation(), input = body(answerText, cid);
  let calls = 0;
  mockModel(t, async () => { if (++calls === 1) throw new Error('synthetic failure'); return 'explicit retry'; });
  const check = rejectPublication(t, candidate =>
    first(candidate, 'SELECT state FROM orbit_requests WHERE user_id=? AND id=?', [uid, input.requestId])?.state === 'failed', 2);
  assert.equal((await request('/api/orbit/requests', input)).status, 202);
  await wait(30);
  check();
  assert.equal(store.getRequest(uid, input.requestId)?.state, 'running');
  queue.resumeOrbitQueue();
  const item = queue.listOrbitRequests(uid, cid).find(r => r.id === input.requestId)!;
  assert.equal(item.state, 'interrupted');
  assert.deepEqual(messages(cid), []);
  assert.equal(calls, 1);
  queue.retryOrbitRequest(uid, input.requestId);
  assert.equal((await settle(input.requestId)).state, 'completed');
  assert.equal(calls, 2);
  assert.equal(messages(cid).length, 1);
});

const confirmPlan = (planId: string, expectedRevision?: number) =>
  request('/api/ai-chat/confirm', { planId, expectedRevision });
const planStatus = (planId: string) =>
  request('/api/operations/ai-plan/' + planId, undefined, 'GET').then(res => res.json());
const planAction = (planId: string, action: string, expectedRevision: number) =>
  request('/api/ai-chat/plans/' + planId + '/' + action, { expectedRevision });
async function reserveDraft(id: string, revision = 1) {
  const { prepareOperation, operationDigest } = await import('./operation-service.js');
  prepareOperation(uid, 'ai-plan', id, operationDigest(revision));
}

test('reserved draft after a failed decision accepts an edit under a new ID, then requires explicit confirmation', async t => {
  mockModel(t);
  const cid = conversation();
  const plan = resultPlan(await send(body(draftText, cid)));
  const count = getAllSchedules(uid).length;
  const check = rejectPublication(t, candidate =>
    first(candidate, "SELECT state FROM operation_results WHERE user_id=? AND scope='ai-plan' AND operation_id=?", [uid, plan.id])?.state === 'committed');
  const failed = await confirmPlan(plan.id, 1);
  assert.equal(failed.status, 500);
  check();
  assert.equal(getAllSchedules(uid).length, count);
  assert.equal(state.activeAiPlan(uid, cid)?.id, plan.id);
  const receipt = { operationId: plan.id, state: 'uncommitted' };
  assert.deepEqual(await planStatus(plan.id), receipt);

  const edit = await request('/api/ai-chat/plans/' + plan.id + '/operations/0', { expectedRevision: 1, title: '合成新名' }, 'PATCH');
  assert.equal(edit.status, 200);
  const { plan: next, planId } = await edit.json();
  assert.notEqual(next.id, plan.id);
  assert.equal(next.id, planId);
  assert.equal(next.revision, 2);
  const latest = state.activeAiPlan(uid, cid)!;
  assert.equal(latest.id, next.id);
  assert.equal(latest.historyMessageId, plan.historyMessageId);
  assert.equal(state.resolveAiPlan(uid, plan.id), undefined);
  assert.equal((await confirmPlan(plan.id, 1)).status, 404);
  assert.equal((await confirmPlan(plan.id, 2)).status, 409);
  assert.equal((await confirmPlan(next.id)).status, 409);
  assert.equal((await confirmPlan(next.id, 1)).status, 409);
  assert.equal(getAllSchedules(uid).length, count);
  const accepted = await confirmPlan(next.id, 2);
  assert.equal(accepted.status, 200);
  const result = await accepted.json();
  assert.deepEqual(await (await confirmPlan(next.id, 2)).json(), result);
  assert.equal(getAllSchedules(uid).length, count + 1);
  assert.equal(getAllSchedules(uid).filter(item => item.title === '合成新名').length, 1);
  assert.deepEqual(await planStatus(plan.id), receipt);
  assert.doesNotMatch(await failed.text(), /synthetic-private|chat\.db|\.pending-/);
});

test('reserved retry draft keeps one parent link through a rolled-back edit, a chat edit and suspension', async t => {
  mockModel(t);
  const cid = conversation();
  const parent = resultPlan(await send(body(draftText, cid)));
  parent.state = 'failed';
  parent.result = { changed: false, changedDetails: { failures: [{ index: 0 }] } };
  state.persistAiPlan(parent);
  const child = state.retryFailedPlan(parent);
  await reserveDraft(child.id);
  const count = getAllSchedules(uid).length;
  const retryId = () => state.retryFailedPlan(state.resolveAiPlan(uid, parent.id)!).id;
  const input = body('改到下午五点', cid);
  const check = rejectCompletion(t, input.requestId);
  assert.equal((await send(input)).state, 'failed');
  check();
  assert.equal(retryId(), child.id);
  assert.equal(state.activeAiPlan(uid, cid)?.id, child.id);
  const row = await send(body('改到下午五点', cid));
  assert.equal(row.state, 'completed');
  const edited = state.activeAiPlan(uid, cid)!;
  assert.notEqual(edited.id, child.id);
  assert.equal(JSON.parse(row.result!).activePlanId, edited.id);
  assert.equal(retryId(), edited.id);
  assert.equal(edited.revision, 2);
  assert.equal((await planStatus(child.id)).state, 'uncommitted');

  await reserveDraft(edited.id, 2);
  const suspended = (await (await planAction(edited.id, 'suspend', 2)).json()).plan;
  assert.notEqual(suspended.id, edited.id);
  assert.equal(suspended.state, 'suspended');
  assert.equal(retryId(), suspended.id);
  assert.equal(state.activeAiPlan(uid, cid), undefined);
  const resumed = (await (await planAction(suspended.id, 'resume', 3)).json()).plan;
  assert.equal(resumed.id, suspended.id);
  assert.equal(resumed.revision, 4);
  assert.equal(state.activeAiPlan(uid, cid)?.id, resumed.id);
  assert.equal(retryId(), resumed.id);
  assert.equal(messages(cid).filter(m => m.plan).length, 2);
  assert.equal(getAllSchedules(uid).length, count);
  assert.equal((await confirmPlan(resumed.id, 4)).status, 200);
  assert.equal(retryId(), resumed.id);
  assert.equal(getAllSchedules(uid).length, count + 1);
});

test('reserved draft cancellation is terminal and same-revision retries preserve the operation', async t => {
  mockModel(t);
  const cancelled = resultPlan(await send(body(draftText)));
  await reserveDraft(cancelled.id);
  const end = (await (await planAction(cancelled.id, 'cancel', 1)).json()).plan;
  assert.equal(end.id, cancelled.id);
  assert.equal(end.state, 'cancelled');
  assert.equal((await confirmPlan(cancelled.id, 1)).status, 409);
  assert.equal((await planStatus(cancelled.id)).state, 'uncommitted');
  const retry = resultPlan(await send(body(draftText)));
  await reserveDraft(retry.id);
  const count = getAllSchedules(uid).length;
  assert.equal((await confirmPlan(retry.id, 1)).status, 200);
  assert.equal((await confirmPlan(retry.id, 1)).status, 200);
  assert.equal((await planStatus(retry.id)).state, 'committed');
  assert.equal(getAllSchedules(uid).length, count + 1);
});

test('historical suspended plan without a conversation cannot report a fictitious resume', async t => {
  mockModel(t);
  const original = resultPlan(await send(body(draftText)));
  assert.equal((await planAction(original.id, 'suspend', 1)).status, 200);
  run('UPDATE ai_schedule_messages SET conversation_id=NULL WHERE id=? AND user_id=?', [original.historyMessageId, uid]);
  assert.equal((await planAction(original.id, 'resume', 2)).status, 400);
  assert.equal(state.resolveAiPlan(uid, original.id)?.revision, 2);
  assert.equal(state.resolveAiPlan(uid, original.id)?.state, 'suspended');
});

test('an explicitly null revision cannot replay a committed receipt as revision one', async t => {
  mockModel(t);
  const original = resultPlan(await send(body(draftText)));
  const invalid = () => request('/api/ai-chat/confirm', { planId: original.id, expectedRevision: null });
  assert.equal((await invalid()).status, 409);
  const result = await confirmPlan(original.id);
  assert.equal(result.status, 200);
  assert.equal((await invalid()).status, 409);
  assert.deepEqual(await (await confirmPlan(original.id, 1)).json(), await result.json());
});

test('a missing retry message never copies items whose execution status belongs to the old child', async t => {
  mockModel(t);
  const cid = conversation();
  const parent = resultPlan(await send(body(draftText, cid)));
  parent.state = 'failed';
  parent.result = { changed: false, changedDetails: { failures: [{ index: 0 }] } };
  state.persistAiPlan(parent);
  const child = state.retryFailedPlan(parent);
  assert.equal((await confirmPlan(child.id, 1)).status, 200);
  const count = getAllSchedules(uid).length;
  run('DELETE FROM ai_schedule_messages WHERE id=? AND user_id=?', [child.historyMessageId, uid]);
  assert.equal((await planAction(parent.id, 'retry', 1)).status, 400);
  assert.equal((await planStatus(child.id)).state, 'committed');
  assert.equal(state.activeAiPlan(uid, cid), undefined);
  assert.equal(messages(cid).filter(m => m.plan).length, 1);
  assert.equal(getAllSchedules(uid).length, count);
});

for (const phase of ['location', 'forecast']) {
  test(`stopping a weather command cancels ${phase} without publishing or retrying`, async t => {
    const { clearWeatherCaches } = await import('./weather-service.js');
    clearWeatherCaches();
    const entered = deferred(), release = deferred();
    const signals: AbortSignal[] = [];
    const model = mockModel(t);
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
      assert.ok(init.signal);
      signals.push(init.signal);
      if (url.hostname === 'geocoding-api.open-meteo.com' && phase === 'forecast') {
        return Response.json({ results: [{ id: 1, name: '北京', latitude: 39.91, longitude: 116.39, timezone: 'Asia/Shanghai' }] });
      }
      assert.equal(url.hostname, phase === 'forecast' ? 'api.open-meteo.com' : 'geocoding-api.open-meteo.com');
      entered.resolve();
      await release.promise;
      return Response.json({ results: [] });
    });
    const input = body('北京明天天气怎么样？');
    queue.submitOrbitRequest(uid, input);
    try {
      await waitForProvider(entered, input.requestId);
      queue.cancelOrbitRequest(uid, input.requestId);
      await wait(0);
      assert.equal(signals.at(-1)?.aborted, true);
      assert.equal((await settle(input.requestId)).state, 'cancelled');
    } finally { release.resolve(); }
    await wait(0);
    assert.equal(signals.length, phase === 'forecast' ? 2 : 1);
    assert.equal(model.mock.callCount(), 0);
    assert.deepEqual(messages(input.conversationId), []);
    assert.equal(state.activeAiPlan(uid, input.conversationId), undefined);
  });
}

test('closing the authenticated location lookup stops the in-flight search', async t => {
  const local = globalThis.fetch;
  const entered = deferred(), release = deferred();
  const controller = new AbortController();
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.hostname, 'geocoding-api.open-meteo.com');
    signals.push(init.signal!);
    entered.resolve();
    await release.promise;
    return Response.json({ results: [] });
  });
  const endpoint = base + '/api/weather/locations?q=fixture-close';
  assert.equal((await local(endpoint)).status, 401);
  assert.equal(signals.length, 0);
  const work = local(endpoint, { signal: controller.signal, headers: {
    Authorization: 'Bearer ' + api.signUserToken(owner), Connection: 'close',
  } });
  try {
    assert.equal(await Promise.race([entered.promise.then(() => true), work.then(() => false)]), true);
    controller.abort();
    await assert.rejects(work, { name: 'AbortError' });
    for (let i = 0; i < 100 && !signals[0].aborted; ++i) await wait(10);
    assert.ok(signals[0].aborted);
    assert.equal(signals.length, 1);
  } finally {
    controller.abort();
    release.resolve();
    await work.catch(() => {});
  }
});
