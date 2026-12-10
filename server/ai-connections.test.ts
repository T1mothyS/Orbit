import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import initSqlJs from 'sql.js';

process.env.NODE_ENV = 'test';
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ai-connections-'));
process.env.DATA_DIR = directory;
process.env.BACKUP_ENCRYPTION_KEY = 'synthetic-ai-connections-backup';
const db = await import('./db.js');
const { queryAll, run } = await import('./database/connection.js');
const { createAuth } = await import('./auth.js');
const { createAiProvidersRouter } = await import('./routes/ai-providers.js');
const { saveAiConnection, listSavedConnections } = await import('./ai-connection-store.js');
const { invokeAi, getAiRouting } = await import('./ai-service.js');
const { setByokAddressResolverForTests, setByokTransportForTests } = await import('./ai-byok-transport.js');
const { loadSecret, saveSecret } = await import('./orbit-credential-vault.js');
const orbit = await import('./orbit-store.js');
await db.initDb();
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));
test.beforeEach(() => setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]));
test.afterEach(() => { setByokTransportForTests(undefined); setByokAddressResolverForTests(undefined); });

function user() {
  const id = randomUUID(), now = new Date().toISOString();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: now, updated_at: now });
  return id;
}
const key = 'synthetic-credential-private';
const config = (overrides: Record<string, unknown> = {}) => ({
  providerType: 'openai_compatible', name: '合成连接', baseUrl: 'https://api.example.invalid/v1',
  apiKey: key, models: ['model-a'], defaultModel: 'model-a', ...overrides,
});

test('REST supports same-provider connections, rules out credential theft and enforces ownership and deletion', async () => {
  const owner = user(), other = user();
  const auth = createAuth({ secret: randomUUID(), isProduction: false, getUserById: db.getUserById });
  const app = express();
  app.use(express.json(), createAiProvidersRouter(auth));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/orbit/`;
  const call = async (id: string, route: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) => {
    const response = await fetch(base + route, { method, headers: {
      Authorization: 'Bearer ' + auth.signUserToken(db.getUserById(id)!), 'Content-Type': 'application/json', ...extra,
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    assert.doesNotMatch(text, /synthetic-credential-private/);
    return { status: response.status, body: JSON.parse(text) };
  };
  try {
    const first = await call(owner, 'ai-connections', 'POST', config());
    const second = await call(owner, 'ai-connections', 'POST', config({ name: '合成连接二', baseUrl: 'https://second.example.invalid/v1' }));
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.notEqual(first.body.connection.id, second.body.connection.id);
    assert.equal((await call(owner, 'ai-connections')).body.connections.filter((item: any) => !item.builtin).length, 2);
    assert.equal((await call(other, 'ai-connections')).body.connections.filter((item: any) => !item.builtin).length, 0);
    const id = first.body.connection.id;
    const route = 'ai-connections/' + id;
    for (const [suffix, method] of [['/models', 'GET'], ['/models', 'POST'], ['/test', 'POST'], ['', 'PUT'], ['', 'DELETE']]) {
      assert.equal((await call(other, route + suffix, method)).status, 404);
    }
    await assert.rejects(invokeAi({ userId: other, feature: 'chat', target: { connectionId: id, modelId: 'model-a' },
      instructions: '', input: [{ type: 'text', text: 'hello' }] }), /不存在/);
    assert.equal((await call(owner, route, 'PUT', { baseUrl: 'https://other.example.invalid/v1' })).status, 400);
    assert.equal((await call(owner, route, 'PUT', { name: key })).status, 400);
    assert.equal((await call(owner, route, 'PUT', { models: [key] })).status, 400);
    for (const baseUrl of ['http://api.example.invalid/v1', 'https://127.0.0.1/v1', 'https://user@api.example.invalid/v1', 'https://api.example.invalid/v1?key=sensitive']) {
      assert.equal((await call(owner, 'ai-connections', 'POST', config({ baseUrl }))).status, 400);
    }
    assert.equal((await call(owner, 'ai-connections', 'POST', config(), { Forwarded: 'for=192.0.2.1' })).status, 400);
    setByokAddressResolverForTests(async () => [{ address: '10.0.0.1', family: 4 }]);
    assert.equal((await call(owner, 'ai-connections', 'POST', config())).status, 502);
    setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]);
    const selected = { connectionId: id, modelId: 'model-a' };
    assert.equal((await call(owner, 'ai-routing', 'PUT', { default: selected, overrides: { weekly_insights: selected } })).status, 200);

    setByokTransportForTests(async (_url, incoming) => {
      assert.equal(incoming, key);
      return { choices: [{ message: { content: key } }] };
    });
    assert.equal((await call(owner, route + '/test', 'POST')).status, 200);
    assert.deepEqual(queryAll('SELECT source FROM orbit_ai_usage_connections_monthly WHERE user_id=?', [owner]), [{ source: 'test' }]);
    assert.deepEqual(queryAll('SELECT source FROM orbit_ai_usage_monthly WHERE user_id=?', [owner]), [{ source: 'test' }]);
    const deleted = await call(owner, route, 'DELETE');
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body.cleared, ['default', 'weekly_insights']);
    assert.equal(loadSecret('ai-conn', owner + ':' + id), undefined);
    assert.deepEqual(getAiRouting(owner), { default: null, overrides: {} });
    const secondId = second.body.connection.id;
    assert.ok(loadSecret('ai-conn', owner + ':' + secondId));
    await (await import('./schedule-store.js')).initScheduleDb();
    await (await import('./reminder-store.js')).initReminderDb();
    await (await import('./activity-store.js')).initActivityDb();
    const { changeAccountData } = await import('./admin-account-service.js');
    const operator = user();
    db.updateUserRole(operator, 'admin');
    const removal = changeAccountData(operator, owner, 'delete', owner + '@example.invalid', randomUUID());
    assert.equal(removal.success, true);
    assert.deepEqual(listSavedConnections(owner), []);
    assert.equal(loadSecret('ai-conn', owner + ':' + secondId), undefined);
    assert.ok(!fs.readFileSync(path.join(directory, 'chat.db')).includes(key));
  } finally { server.close(); server.closeAllConnections(); }
});

test('Anthropic uses Messages with native auth, image blocks, bounded tools and token reports', async () => {
  const id = user();
  const connection = await saveAiConnection(id, config({ providerType: 'anthropic', baseUrl: 'https://claude.example.invalid/v1' }));
  const input = { userId: id, feature: 'chat' as const, target: { connectionId: connection.id, modelId: 'model-a' },
    instructions: 'Only read records.', input: [{ type: 'image' as const, mime: 'image/png', data: 'YQ==' }],
    tools: [{ name: 'lookup', description: 'Read a record', schema: { type: 'object' },
      execute: async (args: unknown) => { assert.deepEqual(args, { id: 'example' }); return { found: true }; } }] };
  let calls = 0;
  setByokTransportForTests(async (url, incoming, _signal, body: any, headers) => {
    assert.equal(url.pathname, '/v1/messages');
    assert.equal(incoming, key);
    assert.deepEqual(headers, { 'x-api-key': key, 'anthropic-version': '2023-06-01' });
    assert.equal(body.system, input.instructions);
    assert.equal(body.max_tokens, 4096);
    assert.equal(body.messages[0].content[0].source.media_type, 'image/png');
    if (++calls === 1) {
      assert.equal(body.tools[0].input_schema.type, 'object');
      return { content: [{ type: 'tool_use', id: 'tool-1', name: 'lookup', input: { id: 'example' } }],
        usage: { input_tokens: 4, output_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 } };
    }
    assert.equal(body.messages.at(-1).content[0].type, 'tool_result');
    return { content: [{ type: 'text', text: '回复 ' + key }], usage: { input_tokens: 8, output_tokens: 4 } };
  });
  assert.match(await invokeAi(input), /凭据已隐藏/);
  assert.deepEqual(queryAll(`SELECT requests,input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens
    FROM orbit_ai_usage_connections_monthly WHERE user_id=? AND connection_id=?`, [id, connection.id]),
  [{ requests: 2, input_tokens: 12, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 }]);
  for (const [status, code] of [[401, 'AUTH'], [403, 'AUTH'], [429, 'NETWORK'], [500, 'NETWORK'], [404, 'PARAMETER']] as const) {
    setByokTransportForTests(async () => { throw Object.assign(new Error(key), { status }); });
    await assert.rejects(invokeAi(input), (error: any) => error.code === code && !error.message.includes(key));
  }
});

test('an existing chat.db is backed up before relying on legacy vault entries and old preferences', async () => {
  const id = user();
  const time = new Date().toISOString();
  db.upsertUserApiKey({ id: randomUUID(), user_id: id, api_key: key, base_url: null, created_at: time, updated_at: time });
  for (const slot of ['openai', 'openai_compatible']) {
    saveSecret('byok-' + slot, id, { key, baseUrl: 'https://legacy.example.invalid/v1', name: '旧连接 ' + slot,
      models: ['legacy-model'], defaultModel: 'legacy-model', directory: [['directory-model', '旧目录']], version: 'old-' + slot });
  }
  orbit.setAiSelection(id, { provider: 'openai', models: { openai: 'legacy-model' } });
  orbit.setHomePreferences(id, { enabled: true, useContext: false,
    selection: { provider: 'openai_compatible', models: { openai_compatible: 'legacy-model' } } });
  run('DROP TABLE ai_connections');
  run('DROP TABLE orbit_ai_usage_connections_monthly');
  run('ALTER TABLE orbit_preferences DROP COLUMN ai_routing');
  const before = fs.readFileSync(path.join(directory, 'chat.db'));
  await db.initDb();
  const snapshots = fs.readdirSync(path.join(directory, 'migration-backups')).filter(name => name.startsWith('ai-connections-'));
  assert.equal(snapshots.length, 1);
  const snapshot = fs.readFileSync(path.join(directory, 'migration-backups', snapshots[0], 'chat.db'));
  assert.deepEqual(snapshot, before);
  assert.ok(!snapshot.includes(key));
  const SQL = await initSqlJs();
  const rollback = new SQL.Database(snapshot);
  const schema = rollback.prepare("SELECT name FROM sqlite_master WHERE name='ai_connections'");
  assert.equal(schema.step(), false);
  schema.free();
  const oldSelection = rollback.prepare('SELECT ai_selection FROM orbit_preferences WHERE user_id=?');
  oldSelection.bind([id]);
  assert.equal(oldSelection.step(), true);
  assert.match(String(oldSelection.getAsObject().ai_selection), /legacy-model/);
  oldSelection.free();
  rollback.close();
  assert.equal(db.getUserApiKey(id)?.api_key, key);
  const connections = listSavedConnections(id);
  assert.equal(connections.length, 2);
  assert.deepEqual(listSavedConnections(id), connections);
  const routing = getAiRouting(id);
  assert.notEqual(routing.default?.connectionId, routing.overrides.home?.connectionId);
  setByokTransportForTests(async (_url, received) => {
    assert.equal(received, key);
    return { choices: [{ message: { content: '旧配置可用' } }] };
  });
  assert.equal(await invokeAi({ userId: id, feature: 'home', instructions: '', input: [{ type: 'text', text: 'test' }] }), '旧配置可用');
});
