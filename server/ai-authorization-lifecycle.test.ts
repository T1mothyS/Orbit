import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { ProviderRequest } from './ai-provider-contract.js';

Object.assign(process.env, {
  DATA_DIR: createTemporaryFixture('orbit-authorization-'), NODE_ENV: 'test', APP_ENV: 'development',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', ORBIT_CHATGPT_OWNER_ID: '',
  SMTP_PASS: '', IMAP_PASS: '', BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
const db = await import('./db.js');
const store = await import('./orbit-store.js');
const queue = await import('./orbit-queue.js');
const { executeOrbitChat } = await import('./ai-chat-command.js');
const { queryAll, run } = await import('./database/connection.js');
const { saveAiConnection, deleteAiConnection } = await import('./ai-connection-store.js');
const { saveAiRouting, invokeAi, connectionVersion } = await import('./ai-service.js');
const { setByokTransportForTests, setByokAddressResolverForTests } = await import('./ai-byok-transport.js');
const { workBuddyProvider } = await import('./ai-provider-workbuddy.js');
const { chatGPTProvider } = await import('./ai-provider-chatgpt.js');

await db.initDb();
await (await import('./schedule-store.js')).initScheduleDb();
await (await import('./reminder-store.js')).initReminderDb();
await (await import('./activity-store.js')).initActivityDb();

const stamp = new Date().toISOString();
const prompt = '请解释什么是万有引力';
const model = 'fixture-model';
const blocked = { code: 'AUTH', stage: 'connection' };
const success = { choices: [{ message: { content: 'fixture answer' } }] };

test.beforeEach(() => {
  test.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected HTTP'); });
  setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]);
  setByokTransportForTests(async () => { throw new Error('unexpected provider call'); });
});
test.afterEach(() => {
  test.mock.restoreAll();
  setByokAddressResolverForTests(undefined);
  setByokTransportForTests(undefined);
});

function account(role: 'admin' | 'user' = 'user') {
  const id = randomUUID();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role, disabled: 0,
    created_at: stamp, updated_at: stamp });
  return id;
}
function personal(uid: string) {
  db.upsertUserApiKey({ id: randomUUID(), user_id: uid, api_key: randomUUID(), base_url: null,
    created_at: stamp, updated_at: stamp });
}
async function connect(uid: string, providerType = 'openai_compatible') {
  const { id } = await saveAiConnection(uid, { providerType, apiKey: randomUUID(), models: [model], defaultModel: model,
    baseUrl: 'https://example.invalid/v1' });
  return { connectionId: id, modelId: model };
}
const input = (uid: string, text = prompt) => ({
  conversationId: store.createConversation(uid).id, requestId: randomUUID(), text, model, targetDate: '2026-10-22',
});
const invoke = (userId: string, target: { connectionId: string; modelId: string }, extra: Partial<ProviderRequest> = {}) =>
  invokeAi({ userId, feature: 'chat', target, instructions: 'only test', input: [{ type: 'text', text: 'test' }], ...extra });

async function settled(uid: string, id: string) {
  for (let i = 0; i < 600; i++) {
    const row = store.getRequest(uid, id)!;
    if (!['queued', 'running'].includes(row.state) && !queue.hasOrbitWorker(uid)) return row;
    await wait(10);
  }
  throw new Error('queue stalled');
}

function checkFailed(uid: string, id: string, attempt = 1) {
  const row = store.getRequest(uid, id)!;
  const meta = store.requestExecution(row);
  assert.equal(row.state, 'failed');
  assert.equal(row.result, null);
  assert.equal(meta.attempt, attempt);
  assert.equal(meta.errorInfo?.code, 'AUTH');
  assert.equal(meta.responseMessageId, undefined);
  assert.equal(queryAll("SELECT id FROM ai_schedule_messages WHERE user_id=? AND conversation_id=? AND role='assistant'",
    [uid, row.conversation_id]).length, 0);
}

const admin = account('admin');
personal(admin);
function transportSpy(t: TestContext) {
  const calls: string[] = [];
  for (const provider of [workBuddyProvider, chatGPTProvider]) {
    t.mock.method(provider, 'generate', async (r: ProviderRequest) => {
      calls.push(provider.id + '/' + r.model);
      return 'fixture answer';
    });
  }
  setByokTransportForTests(async () => { calls.push('api'); return success; });
  return calls;
}

for (const scenario of ['account', 'disabled', 'deleted', 'rotate', 'reenabled', 'shared-again', 'personal',
  'shared-withdrawn', 'source-disabled', 'legacy-unbound', 'unrelated', 'local'] as const) {
  test(`recovered queue checks the accepted authority without rebinding on retry — ${scenario}`, async t => {
    const calls = transportSpy(t);
    const uid = account();
    const api = ['disabled', 'deleted', 'rotate', 'reenabled', 'unrelated'].includes(scenario);
    const target = api ? await connect(uid) : { connectionId: 'workbuddy', modelId: model };
    const id = target.connectionId;
    if (!api && scenario !== 'local') {
      db.updateUserAdminApiSharing(uid, 1);
      if (scenario === 'personal') personal(uid);
    }
    // The application worker is intentionally not registered until the database reopens.
    const body = { ...input(uid, scenario === 'local' ? '今天有什么安排' : prompt), connectionId: id };
    const first = queue.submitOrbitRequest(uid, body);
    assert.equal(first.state, 'queued');
    assert.throws(() => queue.submitOrbitRequest(uid, { ...body, model: 'other' }), queue.OrbitRequestConflict);
    switch (scenario) {
      case 'account': db.updateUserDisabled(uid, 1); db.updateUserDisabled(uid, 0); break;
      case 'disabled': await saveAiConnection(uid, { enabled: false }, id); break;
      case 'deleted': deleteAiConnection(uid, id); break;
      case 'rotate': await saveAiConnection(uid, { apiKey: randomUUID() }, id); break;
      case 'reenabled':
        await saveAiConnection(uid, { enabled: false }, id);
        await saveAiConnection(uid, { enabled: true }, id);
        break;
      case 'shared-again': personal(uid); db.deleteUserApiKey(uid); break;
      case 'personal': db.deleteUserApiKey(uid); break;
      case 'shared-withdrawn':
        db.updateUserAdminApiSharing(uid, 0);
        db.updateUserAdminApiSharing(uid, 1);
        break;
      case 'source-disabled': db.updateUserDisabled(admin, 1); db.updateUserDisabled(admin, 0); break;
      case 'legacy-unbound':
        run("UPDATE orbit_requests SET execution_meta=json_remove(execution_meta,'$.providerCredentialVersion','$.authorization') WHERE user_id=?", [uid]);
        break;
      case 'unrelated':
        await saveAiConnection(uid, { name: 'renamed' }, id);
        saveAiRouting(uid, { default: await connect(uid), overrides: {} });
        break;
    }
    await db.initDb();
    const previous = queue.setOrbitWorker(executeOrbitChat);
    try {
      queue.recoverOrbitQueue();
      const row = await settled(uid, first.id);
      if (scenario === 'unrelated' || scenario === 'local') {
        assert.equal(row.state, 'completed');
        assert.deepEqual(calls, scenario === 'local' ? [] : ['api']);
        return;
      }
      checkFailed(uid, first.id);
      assert.equal(queue.submitOrbitRequest(uid, body).state, 'failed');
      queue.retryOrbitRequest(uid, first.id);
      await settled(uid, first.id);
      checkFailed(uid, first.id, 2);
      assert.deepEqual(calls, []);
    } finally { queue.setOrbitWorker(previous); }
  });
}

for (const provider of ['openai_compatible', 'anthropic']) {
  test(`${provider} checks a withdrawal before tools, steps and another round`, async () => {
    const uid = account(), target = await connect(uid, provider);
    const calls: string[] = [];
    setByokTransportForTests(async () => {
      calls.push('sent');
      await saveAiConnection(uid, { apiKey: randomUUID() }, target.connectionId);
      return provider === 'anthropic'
        ? { content: [{ type: 'tool_use', id: 'call', name: 'local', input: {} }] }
        : { choices: [{ message: { tool_calls: [{ id: 'call', function: { name: 'local', arguments: '{}' } }] } }] };
    });
    await assert.rejects(invoke(uid, target, {
      tools: [{ name: 'local', description: 'count', schema: {}, execute: async () => { calls.push('tool'); return {}; } }],
      onStep: () => calls.push('step'), onEvidence: () => calls.push('evidence'),
    }), blocked);
    assert.deepEqual(calls, ['sent']);
  });
}

test('a late response after disabling and re-enabling the account is not usable', async () => {
  const uid = account(), target = await connect(uid);
  setByokTransportForTests(async () => {
    db.updateUserDisabled(uid, 1);
    db.updateUserDisabled(uid, 0);
    return success;
  });
  await assert.rejects(invoke(uid, target), blocked);
});

test('WorkBuddy discards a late result even when sharing is immediately restored', async t => {
  const uid = account();
  db.updateUserAdminApiSharing(uid, 1);
  t.mock.method(workBuddyProvider, 'generate', async () => {
    db.updateUserAdminApiSharing(uid, 0);
    db.updateUserAdminApiSharing(uid, 1);
    return 'stale';
  });
  await assert.rejects(invoke(uid, { connectionId: 'workbuddy', modelId: model }), blocked);
});

test('retrying within one model connection cannot silently follow a changed default', async () => {
  const uid = account(), target = await connect(uid);
  const version = connectionVersion(uid, target.connectionId);
  setByokTransportForTests(async () => {
    saveAiRouting(uid, { default: await connect(uid), overrides: {} });
    return success;
  });
  assert.equal(await invoke(uid, target, { credentialVersion: version }), 'fixture answer');
});

test('authorization survives independent shared-grant changes when the personal key is in use', async t => {
  const uid = account();
  personal(uid);
  t.mock.method(workBuddyProvider, 'generate', async () => {
    db.updateUserAdminApiSharing(uid, 1);
    db.updateUserAdminApiSharing(uid, 0);
    db.updateUserDisabled(admin, 1);
    db.updateUserDisabled(admin, 0);
    return 'ok';
  });
  assert.equal(await invoke(uid, { connectionId: 'workbuddy', modelId: model }), 'ok');
});

test('cancellation still wins over a later account revocation and a stale model reply', async t => {
  const uid = account(), body = input(uid);
  personal(uid);
  t.mock.method(workBuddyProvider, 'generate', async () => {
    queue.cancelOrbitRequest(uid, body.requestId);
    db.updateUserDisabled(uid, 1);
    db.updateUserDisabled(uid, 0);
    return 'too late';
  });
  const prior = queue.setOrbitWorker(executeOrbitChat);
  try {
    queue.submitOrbitRequest(uid, body);
    assert.equal((await settled(uid, body.requestId)).state, 'cancelled');
    assert.equal(queryAll("SELECT id FROM ai_schedule_messages WHERE user_id=? AND role='assistant'", [uid]).length, 0);
  } finally { queue.setOrbitWorker(prior); }
});

test('late callbacks cannot invoke tools, publish progress or return data after the adapter settles', async t => {
  const uid = account(), calls: string[] = [];
  personal(uid);
  let captured!: ProviderRequest;
  t.mock.method(workBuddyProvider, 'generate', async (request: ProviderRequest) => {
    captured = request;
    await request.tools![0].execute({});
    return 'done';
  });
  await invoke(uid, { connectionId: 'workbuddy', modelId: model }, {
    tools: [{ name: 'fixture', description: 'test', schema: {}, execute: async () => { calls.push('tool'); return {}; } }],
    onEvidence: () => calls.push('evidence'), onWebCitation: () => calls.push('citation'),
    onWebSource: () => calls.push('source'), onStep: () => calls.push('step'),
  });
  await assert.rejects(captured.tools![0].execute({}), { code: 'CANCELLED' });
  captured.onStep!({ id: 'late', label: 'test', state: 'running', at: stamp });
  captured.onWebCitation!({ marker: 'x', title: 'x', url: 'https://example.invalid/' });
  captured.onEvidence!({ tool: 'fixture', args: {}, data: 'late' });
  assert.deepEqual(calls, ['tool']);
});

test('a cleared account cannot regain usage from an earlier response', async () => {
  const { withPersistenceTransaction } = await import('./persistence.js');
  const uid = account();
  const target = await connect(uid);
  const clear = () => withPersistenceTransaction(() => db.clearUserData(uid));
  setByokTransportForTests(async () => {
    clear();
    return { ...success, usage: { prompt_tokens: 8, completion_tokens: 3 } };
  });
  await assert.rejects(invoke(uid, target), blocked);
  for (const table of ['orbit_ai_usage_monthly', 'orbit_ai_usage_connections_monthly', 'orbit_ai_usage_events']) {
    assert.equal(queryAll('SELECT * FROM ' + table + ' WHERE user_id=?', [uid]).length, 0, table);
  }
});

test('a cleared account refuses a delayed first connection on the same login', async () => {
  const uid = account();
  const { withPersistenceTransaction } = await import('./persistence.js');
  setByokAddressResolverForTests(async () => {
    withPersistenceTransaction(() => db.clearUserData(uid));
    return [{ address: '8.8.8.8', family: 4 }];
  });
  await assert.rejects(connect(uid), { status: 403 });
  assert.equal(queryAll('SELECT id FROM ai_connections WHERE user_id=?', [uid]).length, 0);
});

test('a withdrawn directory lookup cannot update persisted models, even if the account is already enabled again', async () => {
  const uid = account(), target = await connect(uid);
  const { connectionModels } = await import('./ai-service.js');
  setByokTransportForTests(async () => {
    db.updateUserDisabled(uid, 1);
    db.updateUserDisabled(uid, 0);
    return { data: [{ id: 'late-model' }] };
  });
  await assert.rejects(connectionModels(uid, target.connectionId, true), blocked);
  assert.ok(!JSON.stringify(queryAll('SELECT directory_models_json FROM ai_connections WHERE user_id=?', [uid])).includes('late-model'));
});

test('a stale WorkBuddy catalogue cannot be returned even if the SDK finishes normally', async t => {
  const { modelService, getAvailableModels, resolveCodeBuddyCredential } = await import('./ai-credentials.js');
  const uid = account();
  db.updateUserAdminApiSharing(uid, 1);
  const saved = resolveCodeBuddyCredential(uid)!;
  t.mock.method(modelService, 'load', async () => {
    db.updateUserAdminApiSharing(uid, 0);
    db.updateUserAdminApiSharing(uid, 1);
    return [{ modelId: model }];
  });
  await assert.rejects(getAvailableModels(uid, saved), blocked);
});

test('clearing data retires the shared session but does not change login or sharing eligibility', async t => {
  const { withPersistenceTransaction } = await import('./persistence.js');
  const uid = account();
  db.updateUserAdminApiSharing(uid, 1);
  const previous = db.getUserById(uid);
  t.mock.method(workBuddyProvider, 'generate', async () => {
    withPersistenceTransaction(() => db.clearUserData(uid));
    return 'old session';
  });
  await assert.rejects(invoke(uid, { connectionId: 'workbuddy', modelId: model }), blocked);
  assert.deepEqual(db.getUserById(uid), previous);
});

test('migration backs up old and partially upgraded grant columns and reopens idempotently', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = process.env.DATA_DIR!;
  const uid = account();
  const target = await connect(uid);
  const auth = db.getUserById(uid)?.auth_version;
  const credentialVersion = connectionVersion(uid, target.connectionId);
  const backups = path.join(dir, 'migration-backups');
  const snapshots = () => !fs.existsSync(backups) ? [] :
    fs.readdirSync(backups).filter(name => name.startsWith('ai-authorization-'));
  const fields = ['workbuddy_generation', 'ai_generation', 'chatgpt_generation'];
  for (const mode of ['all', ...fields]) {
    const before = snapshots();
    for (const field of fields) {
      if (mode === 'all' || mode === field) run('ALTER TABLE users DROP COLUMN ' + field);
    }
    const bytes = fs.readFileSync(path.join(dir, 'chat.db'));
    await db.initDb();
    await db.initDb();
    const fresh = snapshots().filter(name => !before.includes(name));
    assert.equal(fresh.length, 1, mode);
    assert.ok(fs.readFileSync(path.join(backups, fresh[0], 'chat.db')).equals(bytes));
    assert.equal(db.getUserById(uid)?.auth_version, auth);
    assert.equal(connectionVersion(uid, target.connectionId), credentialVersion);
    assert.deepEqual(queryAll('SELECT ai_generation,workbuddy_generation,chatgpt_generation FROM users WHERE id=?', [uid]),
      [{ ai_generation: 0, workbuddy_generation: 0, chatgpt_generation: 0 }]);
  }
});

test('an older reader cannot mistake the grant marker for the raw connection version on queued, failed or continued work', async () => {
  const uid = account(), { connectionId } = await connect(uid);
  const row = queue.submitOrbitRequest(uid, { ...input(uid), connectionId });
  const marker = store.requestExecution(row).providerCredentialVersion;
  assert.match(marker!, /^orbit-grant-v1:[a-f0-9]{64}$/);
  assert.notEqual(marker, connectionVersion(uid, connectionId));
  const { inspectAiExecutionRollback } = await import('./ai-execution-rollback.js');
  assert.ok(inspectAiExecutionRollback().active > 0);
  db.updateUserDisabled(uid, 1);
  db.updateUserDisabled(uid, 0);
  const previous = queue.setOrbitWorker(executeOrbitChat);
  try {
    queue.recoverOrbitQueue();
    const failed = await settled(uid, row.id);
    checkFailed(uid, row.id);
    assert.equal(store.requestExecution(failed).providerCredentialVersion, marker);
    const prior = inspectAiExecutionRollback();
    const legacy = JSON.stringify({ ...store.requestExecution(failed), providerCredentialVersion: connectionVersion(uid, connectionId) });
    run("UPDATE orbit_requests SET execution_meta=? WHERE user_id=? AND id=?", [legacy, uid, row.id]);
    const next = inspectAiExecutionRollback();
    assert.equal(next.legacyReplayable, prior.legacyReplayable + 1);
    assert.equal(next.compatible, false);
    assert.ok(!JSON.stringify(next).includes(uid));
  } finally { queue.setOrbitWorker(previous); }
});

test('the queue never persists a credential in a builtin model field, even before login', async t => {
  const uid = account(), key = randomUUID();
  const calls = transportSpy(t);
  await saveAiConnection(uid, { providerType: 'openai_compatible', apiKey: key, models: [model],
    baseUrl: 'https://example.invalid/v1' });
  for (const connectionId of [undefined, 'workbuddy']) {
    const body = { ...input(uid), model: 'model-' + key, connectionId };
    assert.throws(() => queue.submitOrbitRequest(uid, body), /模型 ID 不得包含凭据/);
    assert.equal(store.getRequest(uid, body.requestId), undefined);
  }
  assert.deepEqual(calls, []);
});

test('old unbound local work cannot publish for a disabled account', async () => {
  const uid = account();
  const body = input(uid, '今天有什么安排');
  const row = queue.submitOrbitRequest(uid, body);
  run("UPDATE orbit_requests SET execution_meta=json_remove(execution_meta,'$.providerCredentialVersion') WHERE user_id=?", [uid]);
  db.updateUserDisabled(uid, 1);
  const previous = queue.setOrbitWorker(executeOrbitChat);
  try {
    queue.recoverOrbitQueue();
    await settled(uid, row.id);
    checkFailed(uid, row.id);
  } finally { queue.setOrbitWorker(previous); }
});

test('a historical model field is never repeated in a failure log', async () => {
  const { allLogs } = await import('./log-service.js');
  const uid = account(), oldModel = randomUUID();
  const row = queue.submitOrbitRequest(uid, input(uid));
  run("UPDATE orbit_requests SET body=json_set(body,'$.model',?) WHERE user_id=?", [oldModel, uid]);
  db.upsertUserApiKey({ id: randomUUID(), user_id: uid, api_key: oldModel, base_url: null, created_at: stamp, updated_at: stamp });
  const previous = queue.setOrbitWorker(executeOrbitChat);
  try {
    queue.recoverOrbitQueue();
    await settled(uid, row.id);
    checkFailed(uid, row.id);
    const logs = JSON.stringify(allLogs());
    assert.ok(logs.includes(row.id));
    assert.ok(!logs.includes(oldModel));
  } finally { queue.setOrbitWorker(previous); }
});

test('a cached catalogue is still checked when the caller resumes after revocation', async () => {
  const uid = account(), { connectionId } = await connect(uid);
  const { connectionModels } = await import('./ai-service.js');
  const stale = connectionModels(uid, connectionId);
  db.updateUserDisabled(uid, 1);
  db.updateUserDisabled(uid, 0);
  await assert.rejects(stale, blocked);
  assert.deepEqual((await connectionModels(uid, connectionId)).map(entry => entry.id), [model]);
  const abort = new AbortController();
  const cancelled = connectionModels(uid, connectionId, false, abort.signal);
  abort.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
});
