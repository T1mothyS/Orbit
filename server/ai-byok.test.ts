import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = createTemporaryFixture('orbit-byok-test-');
const db = await import('./db.js');
const reminders = await import('./reminder-store.js');
const schedules = await import('./schedule-store.js');
const activity = await import('./activity-store.js');
const { normalizeByokBaseUrl, requestByok, resolveByokAddress, setByokAddressResolverForTests, setByokTransportForTests } = await import('./ai-byok-transport.js');
const { byokStatus, byokModels, saveByok, createByokProvider } = await import('./ai-provider-byok.js');
const { getAiUsage } = await import('./ai-usage.js');
const { createAiProvidersRouter } = await import('./routes/ai-providers.js');
const { createAuth } = await import('./auth.js');
const { recommendHome } = await import('./home.js');
const orbit = await import('./orbit-store.js');
const { queryOne, run } = await import('./database/connection.js');

await db.initDb();
await reminders.initReminderDb();
await schedules.initScheduleDb();
await activity.initActivityDb();

test.beforeEach(() => setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]));
test.afterEach(() => setByokAddressResolverForTests(undefined));

const synthetic = 'sk-synthetic-credential-value';
const owner = () => {
  const id = randomUUID(), now = new Date().toISOString();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: now, updated_at: now });
  return id;
};

test('public HTTPS policy rejects unsuitable URLs and mixed DNS answers before dialing', async () => {
  for (const url of [
    'http://api.example.invalid', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://169.254.169.254/v1',
    'https://[::1]/v1', 'https://[fc00::1]/v1', 'https://[::ffff:127.0.0.1]/v1',
    'https://example.invalid/v1?token=synthetic', 'https://user@api.example.invalid/v1',
  ]) assert.throws(() => normalizeByokBaseUrl(url), /HTTPS 公网/);
  const url = new URL('https://api.example.invalid/v1/models');
  const publicDns = { address: '8.8.8.8', family: 4 };
  assert.deepEqual(await resolveByokAddress(url, async () => [publicDns]), publicDns);
  await assert.rejects(resolveByokAddress(url, async () => [publicDns, { address: '10.0.0.1', family: 4 }]), /公网/);
});

test('official Gemini directory and generations use CONNECT without sending the API Key to the proxy', async () => {
  const previous = process.env.ORBIT_GEMINI_PROXY_URL;
  const connections: Array<{ target?: string; authorization?: string; proxyAuthorization?: string }> = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => {
    connections.push({ target: req.url, authorization: req.headers.authorization, proxyAuthorization: req.headers['proxy-authorization'] });
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const address = proxy.address();
  assert.ok(address && typeof address !== 'string');
  try {
    process.env.ORBIT_GEMINI_PROXY_URL = `http://proxy-user:proxy-password@127.0.0.1:${address.port}`;
    const userId = owner();
    await saveByok(userId, 'gemini', { apiKey: synthetic });
    await assert.rejects(byokModels(userId, 'gemini', true), /无法安全连接模型服务/);
    await assert.rejects(createByokProvider('gemini').generate({
      userId, model: 'gemini-synthetic', instructions: 'Reply OK.', input: [{ type: 'text', text: 'OK?' }],
    }), /无法安全连接模型服务/);

    setByokAddressResolverForTests(async () => [{ address: '127.0.0.1', family: 4 }]);
    for (const url of ['https://api.example.invalid/v1/models',
      'https://generativelanguage.googleapis.com/v1beta/openai/models?unexpected=1']) {
      await assert.rejects(requestByok(new URL(url), synthetic, AbortSignal.timeout(1000)), /允许的 HTTPS 公网/);
    }
    assert.deepEqual(connections, Array.from({ length: 2 }, () => ({
      target: 'generativelanguage.googleapis.com:443',
      authorization: undefined,
      proxyAuthorization: 'Basic ' + Buffer.from('proxy-user:proxy-password').toString('base64'),
    })));
  } finally {
    setByokAddressResolverForTests(undefined);
    if (previous === undefined) delete process.env.ORBIT_GEMINI_PROXY_URL;
    else process.env.ORBIT_GEMINI_PROXY_URL = previous;
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
});

test('authenticated connection endpoints isolate owners, encrypt keys and persist a refreshed model directory', async () => {
  const current = owner(), other = owner();
  const auth = createAuth({ secret: randomUUID(), isProduction: false, getUserById: db.getUserById });
  const app = express();
  app.use(express.json());
  app.use(createAiProvidersRouter(auth));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const route = 'http://127.0.0.1:' + address.port + '/api/orbit/byok/openai_compatible';
  const headers = (id: string) => ({ Authorization: 'Bearer ' + auth.signUserToken(db.getUserById(id)!), 'Content-Type': 'application/json' });
  try {
    assert.equal((await fetch(route)).status, 401);
    setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]);
    const config = { name: '合成网关', baseUrl: 'https://api.example.invalid/v1/', apiKey: synthetic, models: ['manual-model'] };
    const save = await fetch(route, { method: 'PUT', headers: headers(current), body: JSON.stringify(config) });
    assert.equal(save.status, 200);
    const payload = await save.text();
    assert.doesNotMatch(payload, /synthetic-credential-value/);
    assert.equal(JSON.parse(payload).defaultModel, 'manual-model');
    assert.equal(byokStatus(other, 'openai_compatible').connected, false);
    assert.equal((await fetch(route + '/models', { headers: headers(other) })).status, 400);
    const files = fs.readdirSync(path.join(process.env.DATA_DIR!, '.orbit-secrets')).filter(name => name.endsWith('.enc'));
    assert.ok(files.length);
    for (const file of files) assert.equal(fs.readFileSync(path.join(process.env.DATA_DIR!, '.orbit-secrets', file)).includes(synthetic), false);
    setByokTransportForTests(async (url, key) => {
      assert.equal(url.href, 'https://api.example.invalid/v1/models');
      assert.equal(key, synthetic);
      return { data: [{ id: 'cloud-model' }, { id: synthetic }, { id: 'plain' }] };
    });
    assert.equal((await fetch(route + '/models', { method: 'POST', headers: headers(current) })).status, 200);
    assert.deepEqual((await byokModels(current, 'openai_compatible')).map(model => model.id), ['cloud-model', 'plain', 'manual-model']);
    const changed = await fetch(route, { method: 'PUT', headers: headers(current), body: JSON.stringify({ ...config, apiKey: '', baseUrl: 'https://new.example.invalid/v1' }) });
    assert.equal(changed.status, 400);
    assert.equal((await fetch(route, { method: 'DELETE', headers: headers(other) })).status, 200);
    assert.equal(byokStatus(current, 'openai_compatible').connected, true);
    assert.equal((await fetch(route, { method: 'DELETE', headers: headers(current) })).status, 200);
    assert.equal(byokStatus(current, 'openai_compatible').connected, false);
  } finally {
    server.close();
    setByokAddressResolverForTests(undefined);
    setByokTransportForTests(undefined);
  }
});

test('BYOK model refresh and connection test stop upstream work when the client disconnects', { timeout: 5_000 }, async t => {
  const userId = owner();
  await saveByok(userId, 'openai', { apiKey: synthetic, models: ['synth'], defaultModel: 'synth' });
  const auth = createAuth({ secret: randomUUID(), isProduction: false, getUserById: db.getUserById });
  const app = express();
  app.use(createAiProvidersRouter(auth));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/orbit/byok/openai`;
  const headers = { Authorization: 'Bearer ' + auth.signUserToken(db.getUserById(userId)!) };
  try {
    for (const [route, upstream] of [['models', '/v1/models'], ['test', '/v1/chat/completions']]) {
      const observed = new EventEmitter();
      const started = once(observed, 'started', { signal: t.signal });
      setByokTransportForTests((url, _key, signal) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => { observed.emit('stopped'); reject(signal.reason); }, { once: true });
        observed.emit('started', url.pathname);
      }));
      const client = new AbortController();
      const cancelled = assert.rejects(fetch(`${base}/${route}`, { method: 'POST', headers, signal: client.signal }), { name: 'AbortError' });
      assert.deepEqual(await started, [upstream]);
      const stopped = once(observed, 'stopped', { signal: t.signal });
      client.abort();
      await Promise.all([cancelled, stopped]);
    }
    assert.deepEqual(getAiUsage(userId), []);
  } finally {
    server.close();
    server.closeAllConnections();
    setByokTransportForTests(undefined);
  }
});

test('all three transports use account credentials, support text, images and allowlisted tools, and ledger each completion', async () => {
  for (const [provider, hostname] of [
    ['openai', 'api.openai.com'], ['gemini', 'generativelanguage.googleapis.com'], ['openai_compatible', 'api.example.invalid'],
  ] as const) {
    const userId = owner(), other = owner();
    await saveByok(userId, provider, { apiKey: synthetic, name: '合成提供商', baseUrl: 'https://api.example.invalid/v1', models: ['synth'] });
    let requests = 0, calls = 0;
    setByokTransportForTests(async (url, key, _signal, data) => {
      assert.equal(url.hostname, hostname);
      assert.equal(key, synthetic);
      const request = data as { messages: Array<{ role: string; content: unknown }> };
      assert.match(JSON.stringify(request.messages), /image_url/);
      if (++requests === 1) return { usage: { prompt_tokens: 9, completion_tokens: 3, cost_usd: .001 }, choices: [{ message: { tool_calls: [
        { id: 'call-1', function: { name: 'lookup', arguments: '{"id":"known"}' } },
      ] } }] };
      assert.equal(request.messages.at(-1)?.role, 'tool');
      return { usage: { prompt_tokens: 13, completion_tokens: 4 }, choices: [{ message: { content: '合成回复 ' + synthetic } }] };
    });
    try {
      const adapter = createByokProvider(provider);
      const payload = { userId, model: 'synth', instructions: 'Only lookup.', tools: [{ name: 'lookup', description: '', schema: {},
        execute: async (args: unknown) => { calls++; assert.deepEqual(args, { id: 'known' }); return { title: '记录' }; } }],
        input: [{ type: 'text' as const, text: 'example' }, { type: 'image' as const, data: 'YQ==', mime: 'image/png' }] };
      await assert.rejects(adapter.generate({ ...payload, userId: other }), /先在设置中连接/);
      assert.match(await adapter.generate(payload), /凭据已隐藏/);
      assert.equal(calls, 1);
      assert.deepEqual(getAiUsage(userId).map(row => [row.provider, row.requests, row.input_tokens, row.output_tokens, row.cost_reports]),
        [[provider, 2, 22, 7, 1]]);
      assert.deepEqual(getAiUsage(other), []);
    } finally { setByokTransportForTests(undefined); }
  }
});

test('Home falls back to rules on a compatible service error and WorkBuddy ciphertext remains readable', async () => {
  const id = owner();
  const now = new Date(), date = now.toISOString();
  const upcoming = new Date(now.getTime() + 45 * 60_000).toISOString();
  schedules.createSchedule({ id: randomUUID(), user_id: id, calendar_id: 'personal', title: '合成检查', type: 'event',
    start_time: upcoming, end_time: upcoming, all_day: false, category: 'work', priority: 'high', is_completed: false,
    is_repeated: false, reminders: [], is_high_risk: false });
  await saveByok(id, 'openai_compatible', { apiKey: synthetic, name: '合成连接', baseUrl: 'https://api.example.invalid/v1', models: ['synth'] });
  orbit.setHomePreferences(id, { enabled: true, useContext: false, selection: { provider: 'openai_compatible', models: { openai_compatible: 'synth' } } });
  setByokTransportForTests(async () => { throw new Error('synthetic transport unavailable'); });
  const result = await recommendHome(id, false, now);
  setByokTransportForTests(undefined);
  assert.equal(result.status, 'error');
  assert.equal(result.items[0].title, '合成检查');
  run('INSERT INTO user_api_keys (id,user_id,api_key,base_url,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    [randomUUID(), id, synthetic, null, date, date]);
  assert.equal(db.getUserApiKey(id)?.api_key, synthetic);
  await db.initDb();
  assert.equal(db.getUserApiKey(id)?.api_key, synthetic);
  assert.match(queryOne<{ api_key: string }>('SELECT api_key FROM user_api_keys WHERE user_id=?', [id])!.api_key, /^orbit-key:v1:/);
  assert.equal(fs.readFileSync(path.join(process.env.DATA_DIR!, 'chat.db')).includes(synthetic), false);
});

test('queued requests do not send private input after the compatible connection changes', async () => {
  const userId = owner(), id = orbit.ensureDefaultConversation(userId);
  const queue = await import('./orbit-queue.js');
  const { finishChatReply } = await import('./ai-chat-state.js');
  const config = { name: '合成服务', baseUrl: 'https://api.example.invalid/v1', apiKey: synthetic, models: ['synth'] };
  await saveByok(userId, 'openai_compatible', config);
  let start!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const observed: string[] = [];
  const prior = queue.setOrbitWorker(async ({ body }) => {
    observed.push(body.text);
    start();
    await gate;
    return () => finishChatReply(userId, { success: true, intent: 'chat', reply: '合成回复' });
  });
  try {
    const payload = { conversationId: id, provider: 'openai_compatible', model: 'synth', requestId: randomUUID() };
    queue.submitOrbitRequest(userId, { ...payload, text: '第一条合成请求' });
    await started;
    const second = queue.submitOrbitRequest(userId, { ...payload, requestId: randomUUID(), text: '后续合成请求' });
    await saveByok(userId, 'openai_compatible', { ...config, apiKey: 'sk-synthetic-second-value', baseUrl: 'https://next.example.invalid/v1' });
    release();
    for (let tries = 0; tries < 100 && orbit.getRequest(userId, second.id)?.state !== 'failed'; tries++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const first = orbit.getRequest(userId, payload.requestId)!;
    assert.equal(first.state, 'failed');
    assert.equal(orbit.requestExecution(first).errorInfo?.code, 'AUTH');
    const row = orbit.getRequest(userId, second.id);
    assert.equal(row?.state, 'failed');
    assert.equal(orbit.requestExecution(row!).errorInfo?.code, 'AUTH');
    assert.deepEqual(observed, ['第一条合成请求']);
  } finally {
    release();
    queue.setOrbitWorker(prior);
  }
});

test('Gemini Unix CONNECT stays private and does not fall back to direct transport', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gem-'));
  const socket = path.join(dir, 'p');
  const previous = process.env.ORBIT_GEMINI_PROXY_URL;
  const proxy = http.createServer();
  const targets: unknown[] = [];
  proxy.on('connect', (req, stream) => {
    targets.push([req.url, req.headers.authorization, req.headers['proxy-authorization']]);
    stream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  proxy.listen(socket);
  await once(proxy, 'listening');
  try {
    process.env.ORBIT_GEMINI_PROXY_URL = 'unix://' + socket;
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    await assert.rejects(requestByok(url, synthetic, AbortSignal.timeout(3000), {}));
    assert.deepEqual(targets, [['generativelanguage.googleapis.com:443', undefined, undefined]]);
    process.env.ORBIT_GEMINI_PROXY_URL = 'unix:///invalid/../socket';
    await assert.rejects(requestByok(url, synthetic, AbortSignal.timeout(3000)));
    assert.equal(targets.length, 1);
  } finally {
    if (previous === undefined) delete process.env.ORBIT_GEMINI_PROXY_URL;
    else process.env.ORBIT_GEMINI_PROXY_URL = previous;
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only official Gemini generation receives the extended budget and cancellation remains immediate', async () => {
  const { isOfficialGemini, defaultAiEndpoint } = await import('./ai-provider-catalog.js');
  const { deadline } = await import('./ai-provider-byok.js');
  const base = defaultAiEndpoint('gemini');
  assert.ok(isOfficialGemini('gemini', base));
  assert.ok(!isOfficialGemini('gemini', base + '/unexpected'));
  assert.ok(!isOfficialGemini('openai', base));
  const controller = new AbortController();
  const signal = deadline(controller.signal, 120_000);
  controller.abort();
  assert.ok(signal.aborted);
});
