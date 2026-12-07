import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { referenceCny } from '../src/utils/ai-pricing.js';

process.env.NODE_ENV = 'test';
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ai-pricing-'));
process.env.DATA_DIR = directory;
const db = await import('./db.js');
const { queryOne, run } = await import('./database/connection.js');
const { createAuth } = await import('./auth.js');
const { saveAiConnection, deleteAiConnection } = await import('./ai-connection-store.js');
const { setByokAddressResolverForTests, setByokTransportForTests } = await import('./ai-byok-transport.js');
const { invokeAi } = await import('./ai-service.js');
const { saveModelPricing, getAiModelPricing, saveUsdToCnyRate } = await import('./ai-pricing-store.js');
const { matchAiPricingPreset } = await import('./ai-pricing-catalog.js');
const { beginAiUsage, getAiUsageEvents, getAiUsageSummary, pruneAiUsageEvents, reportedAiCost, usageMonth } = await import('./ai-usage.js');
const { createHomeRouter } = await import('./routes/home.js');
await db.initDb();
test.beforeEach(() => setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]));
test.afterEach(() => {
  setByokAddressResolverForTests(undefined);
  setByokTransportForTests(undefined);
});
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));

const modelId = 'gpt-4.1';
const key = 'synthetic-ledger-key';
const validUsage = { prompt_tokens: 120, completion_tokens: 42 };
const price = (connectionId: string, inputPer1m = 2, outputPer1m = 8, rest: object = {}) => ({
  connectionId, modelId, pricingMode: 'custom', currency: 'USD', inputPer1m, outputPer1m, ...rest,
});
function user() {
  const id = randomUUID(), time = new Date().toISOString();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0,
    created_at: time, updated_at: time });
  return id;
}
function connection(userId: string, body: object = {}) {
  return saveAiConnection(userId, { providerType: 'openai_compatible', baseUrl: 'https://api.example.invalid/v1',
    name: '合成连接', apiKey: key, models: [modelId], defaultModel: modelId, ...body });
}
function closeTo(actual: number | null, expected: number) {
  assert.notEqual(actual, null);
  assert.ok(Math.abs(actual! - expected) < 1e-12, `${actual} ≉ ${expected}`);
}
const eventRequest = (userId: string, connectionId: string, model = modelId) => ({ userId, connectionId, model, feature: 'chat' as const });

test('gateway freezes pricing before a pending call and changing price preserves old rows and sums', async () => {
  const id = user(), conn = await connection(id);
  saveModelPricing(id, price(conn.id));
  let editWhileWaiting = false;
  setByokTransportForTests(async () => {
    if (editWhileWaiting) saveModelPricing(id, price(conn.id, 25, 100));
    return { choices: [{ message: { content: 'Synthetic reply' } }], usage: { ...validUsage, cost_usd: .00021 } };
  });
  const invoke = () => invokeAi({ userId: id, feature: 'chat', target: { connectionId: conn.id, modelId },
    instructions: 'Synthetic test', input: [{ type: 'text', text: 'Hello' }] });
  assert.match(await invoke(), /Synthetic reply/);
  const [first] = getAiUsageEvents(id);
  assert.equal(first.pricingSnapshot.inputPer1m, 2);
  assert.equal(first.costStatus, 'provider_reported');
  closeTo(first.estimatedCost, .000576);
  closeTo(first.providerReportedCost, .00021);
  const oldSums = getAiUsageSummary(id);
  saveModelPricing(id, price(conn.id, 10, 30));
  assert.deepEqual(getAiUsageSummary(id), oldSums);
  assert.deepEqual(getAiUsageEvents(id), [first]);
  editWhileWaiting = true;
  await invoke();
  const events = getAiUsageEvents(id);
  const next = events.find(event => event.id !== first.id)!;
  assert.deepEqual(events.find(event => event.id === first.id), first);
  assert.equal(next.pricingSnapshot.inputPer1m, 10);
  assert.equal(next.pricingSnapshot.outputPer1m, 30);
  closeTo(next.estimatedCost, .00246);
  closeTo(getAiUsageSummary(id).summary.estimated.USD, .003036);
  assert.throws(() => run('UPDATE orbit_ai_usage_events SET estimated_cost=5 WHERE id=?', [first.id]), /immutable/i);
});

test('official and proxy models price independently, with original currencies and account-local exchange rate', async () => {
  const id = user();
  const official = await connection(id, { providerType: 'openai', name: '官方', baseUrl: 'https://api.openai.com/v1' });
  const proxy = await connection(id, { name: '中转' });
  assert.equal(matchAiPricingPreset('openai_compatible', 'https://proxy.example.invalid/v1', modelId), undefined);
  assert.equal(matchAiPricingPreset('openai', 'https://api.openai.com/v1', 'gpt-4.1-2025-04-14')?.modelId, modelId);
  assert.equal(matchAiPricingPreset('openai', 'https://api.openai.com/v1', 'gpt-4.1-2030-05-14'), undefined);
  assert.equal(matchAiPricingPreset('openai_compatible', 'https://api.deepseek.com/v1', 'deepseek-v4-pro')?.currency, 'CNY');
  assert.equal(matchAiPricingPreset('gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-pro'), undefined);
  assert.equal(matchAiPricingPreset('anthropic', 'https://api.anthropic.com/v1', 'claude-sonnet-4-5'), undefined);
  saveModelPricing(id, price(proxy.id, 5, 25, { currency: 'CNY' }));
  beginAiUsage(eventRequest(id, official.id), 'openai')(validUsage, .001);
  beginAiUsage(eventRequest(id, proxy.id), 'openai_compatible')(validUsage, { currency: 'CNY', amount: .002 });
  saveUsdToCnyRate(id, 7.75);
  const { summary, exchangeRate, byConnectionModel, rows } = getAiUsageSummary(id);
  assert.equal(exchangeRate, 7.75);
  assert.equal(getAiUsageSummary(user()).exchangeRate, 7.2);
  closeTo(summary.estimated.USD, .000576);
  closeTo(summary.estimated.CNY, .00165);
  closeTo(referenceCny(summary.estimated, exchangeRate), .006114);
  assert.deepEqual(summary.providerReported, { USD: .001, CNY: .002 });
  assert.equal(byConnectionModel.find(row => row.connectionId === proxy.id)?.estimated.USD, null);
  assert.equal(byConnectionModel.find(row => row.connectionId === official.id)?.estimated.CNY, null);
  assert.equal(rows.find(row => row.provider === 'openai_compatible')?.cost_reports, 0);
});

test('OpenAI, Gemini and Anthropic charge cache and reasoning only once', async () => {
  const id = user();
  const compatible = await connection(id);
  const gemini = await connection(id, { providerType: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' });
  const claude = await connection(id, { providerType: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' });
  const rates = { cacheReadPer1m: 1, cacheWritePer1m: 3, reasoningPer1m: 4 };
  for (const [conn, provider] of [[compatible, 'openai_compatible'], [gemini, 'gemini']] as const) {
    saveModelPricing(id, price(conn.id, 2, 8, rates));
    beginAiUsage(eventRequest(id, conn.id), provider)({ prompt_tokens: 100, completion_tokens: 100,
      prompt_tokens_details: { cached_tokens: 20 }, completion_tokens_details: { reasoning_tokens: 30 } });
    const event = getAiUsageEvents(id).find(row => row.connectionId === conn.id)!;
    closeTo(event.estimatedCost, .00086);
    assert.equal(event.pricingSnapshot.ratedInputTokens, 80);
    assert.equal(event.pricingSnapshot.ratedOutputTokens, 70);
  }
  saveModelPricing(id, price(claude.id, 2, 8, rates));
  beginAiUsage(eventRequest(id, claude.id), 'anthropic')({
    input_tokens: 100, output_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 30,
  });
  const event = getAiUsageEvents(id).find(row => row.connectionId === claude.id)!;
  closeTo(event.estimatedCost, .00111);
  assert.equal(event.pricingSnapshot.ratedInputTokens, 100);
  assert.equal(getAiUsageSummary(id).summary.totalTokens, 650);
  const defaultModel = 'fallback-costs';
  saveModelPricing(id, { ...price(claude.id), modelId: defaultModel });
  beginAiUsage(eventRequest(id, claude.id, defaultModel), 'anthropic')({
    input_tokens: 100, output_tokens: 100, cache_read_input_tokens: 20,
    cache_creation: { ephemeral_5m_input_tokens: 30 }, output_tokens_details: { reasoning_tokens: 20 },
  });
  const fallback = getAiUsageEvents(id).find(row => row.modelId === defaultModel)!;
  closeTo(fallback.estimatedCost, .0011);
  assert.equal(fallback.pricingSnapshot.cacheWriteRule, 'input_price');
  assert.equal(fallback.pricingSnapshot.reasoningRule, 'output_price');
  const sonnet = 'claude-sonnet-4-6';
  beginAiUsage(eventRequest(id, claude.id, sonnet), 'anthropic')({
    input_tokens: 100, output_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 30,
    cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 10 },
  });
  const spans = getAiUsageEvents(id).find(row => row.modelId === sonnet)!;
  closeTo(spans.estimatedCost, .001941);
  assert.equal(spans.pricingSnapshot.cacheWriteLongPer1m, 6);
  assert.equal(spans.pricingSnapshot.ratedCacheWriteLongTokens, 10);
  const haiku = 'claude-haiku-5-5';
  beginAiUsage(eventRequest(id, claude.id, haiku), 'anthropic')({
    input_tokens: 99_990, output_tokens: 100, cache_read_input_tokens: 11,
  });
  const longPrompt = getAiUsageEvents(id).find(row => row.modelId === haiku)!;
  assert.equal(longPrompt.pricingSnapshot.gap, 'unsupported_tier');
  assert.equal(longPrompt.estimatedCost, null);
});

test('missing, unpriced, free and actual reporting remain distinct', async () => {
  const id = user(), conn = await connection(id);
  saveModelPricing(id, price(conn.id));
  const missing = beginAiUsage(eventRequest(id, conn.id), 'openai_compatible');
  missing({ prompt_tokens: 120 });
  missing(validUsage);
  beginAiUsage(eventRequest(id, conn.id, 'unpriced'), 'openai_compatible')(validUsage);
  beginAiUsage(eventRequest(id, conn.id, 'actual-only'), 'openai_compatible')(undefined, { currency: 'CNY', amount: .2 }, 'partial');
  saveModelPricing(id, { ...price(conn.id), modelId: 'free', pricingMode: 'free', currency: 'CNY' });
  beginAiUsage(eventRequest(id, conn.id, 'free'), 'openai_compatible')();
  beginAiUsage(eventRequest(id, conn.id, 'invalid'), 'openai_compatible')(undefined, null, 'error');
  const byModel = new Map(getAiUsageEvents(id).map(row => [row.modelId, row]));
  assert.equal(byModel.size, 5);
  const initial = byModel.get(modelId)!;
  assert.equal(initial.inputTokens, 120);
  assert.equal(initial.outputTokens, null);
  assert.equal(initial.estimatedCost, null);
  assert.equal(initial.estimatedCurrency, null);
  assert.equal(initial.costStatus, 'unknown');
  assert.equal(initial.pricingSnapshot.gap, 'missing_tokens');
  assert.equal(byModel.get('unpriced')?.pricingSnapshot.gap, 'unpriced');
  assert.equal(byModel.get('actual-only')?.costStatus, 'provider_reported');
  assert.equal(byModel.get('actual-only')?.estimatedCost, null);
  assert.equal(byModel.get('free')?.costStatus, 'free');
  assert.equal(byModel.get('free')?.estimatedCost, 0);
  assert.equal(byModel.get('invalid')?.status, 'error');
  assert.equal(reportedAiCost({ cost: .2, currency: 'EUR' }, 'USD'), null);
  const { summary, rows } = getAiUsageSummary(id);
  assert.equal(summary.requests, 5);
  assert.equal(rows.reduce((sum, row) => sum + row.requests, 0), 4);
  assert.deepEqual(summary.estimated, { USD: null, CNY: 0 });
  assert.deepEqual(summary.providerReported, { USD: null, CNY: .2 });
  assert.equal(summary.unknownCostRequests, 3);
  assert.equal(summary.missingTokenRequests, 4);
});

test('180-day pruning preserves frozen monthly costs and connection deletion preserves history; account deletion clears it', async () => {
  const id = user(), conn = await connection(id);
  const request = eventRequest(id, conn.id);
  saveModelPricing(id, price(conn.id));
  const now = new Date(), older = new Date(now.getTime() - 181 * 86_400_000);
  beginAiUsage(request, 'openai_compatible', now)(validUsage);
  beginAiUsage(request, 'openai_compatible', older)(validUsage);
  const month = usageMonth(id, older), oldAggregate = getAiUsageSummary(id, month);
  assert.ok(queryOne('SELECT 1 FROM orbit_ai_usage_events WHERE user_id=? AND month=?', [id, month]));
  pruneAiUsageEvents(now);
  assert.equal(queryOne('SELECT 1 FROM orbit_ai_usage_events WHERE user_id=? AND month=?', [id, month]), undefined);
  assert.deepEqual(getAiUsageSummary(id, month), oldAggregate);
  const [latest] = getAiUsageEvents(id);
  assert.equal(latest.connectionName, '合成连接');
  deleteAiConnection(id, conn.id);
  assert.deepEqual(getAiModelPricing(id), []);
  assert.deepEqual(getAiUsageEvents(id), [latest]);
  const [historical] = getAiUsageSummary(id).byConnectionModel;
  assert.equal(historical.deleted, true);
  assert.equal(historical.connectionName, '合成连接');
  closeTo(historical.estimated.USD, .000576);
  assert.equal(db.deleteUser(id), true);
  for (const table of ['ai_model_pricing', 'orbit_ai_usage_events', 'orbit_ai_usage_connections_monthly', 'orbit_ai_usage_monthly']) {
    assert.equal(queryOne(`SELECT 1 FROM ${table} WHERE user_id=?`, [id]), undefined);
  }
});

test('renaming a connection updates its monthly display name without rewriting the saved usage name', async () => {
  const id = user(), conn = await connection(id);
  beginAiUsage(eventRequest(id, conn.id), 'openai_compatible')(validUsage);
  const [original] = getAiUsageEvents(id);
  await saveAiConnection(id, { name: '重命名连接' }, conn.id);
  const [renamed] = getAiUsageSummary(id).byConnectionModel;
  assert.equal(renamed.connectionName, '重命名连接');
  assert.equal(renamed.deleted, false);
  assert.equal(original.connectionName, '合成连接');
  assert.deepEqual(getAiUsageEvents(id), [original]);

  deleteAiConnection(id, conn.id);
  const [deleted] = getAiUsageSummary(id).byConnectionModel;
  assert.equal(deleted.connectionName, original.connectionName);
  assert.equal(deleted.deleted, true);
  assert.deepEqual(getAiUsageEvents(id), [original]);
});

test('all six REST operations honor authentication and isolate prices, events and accounts', async () => {
  const id = user(), other = user(), conn = await connection(id);
  const auth = createAuth({ secret: randomUUID(), isProduction: false, getUserById: db.getUserById });
  const app = express();
  app.use(express.json(), createHomeRouter(auth));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const call = async (route: string, userId?: string, method = 'GET', body?: unknown) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/orbit/` + route, {
        method, headers: { 'Content-Type': 'application/json',
          ...(userId && { Authorization: 'Bearer ' + auth.signUserToken(db.getUserById(userId)!) }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      const text = await response.text();
      assert.ok(!text.includes(key));
      return { status: response.status, body: JSON.parse(text) };
    };
    for (const [route, method] of [['ai-usage', 'GET'], ['ai-usage/events', 'GET'], ['ai-pricing', 'GET'],
      ['ai-pricing', 'PUT'], ['ai-pricing', 'DELETE'], ['ai-pricing/rate', 'PUT']]) {
      assert.equal((await call(route, undefined, method)).status, 401);
    }
    assert.equal((await call('ai-pricing', other, 'PUT', price(conn.id))).status, 404);
    assert.equal((await call('ai-pricing', other, 'DELETE', price(conn.id))).status, 404);
    assert.equal((await call('ai-pricing', id, 'PUT', { ...price(conn.id), modelId: key })).status, 400);
    assert.equal((await call('ai-pricing', id, 'PUT', price(conn.id, -1))).status, 400);
    assert.equal((await call('ai-pricing', id, 'PUT', price(conn.id))).status, 200);
    assert.equal((await call('ai-pricing/rate', id, 'PUT', { usdToCnyRate: .09 })).status, 400);
    assert.equal((await call('ai-pricing/rate', id, 'PUT', { usdToCnyRate: 7.75 })).status, 200);
    beginAiUsage(eventRequest(id, conn.id), 'openai_compatible')(validUsage);
    assert.equal((await call('ai-usage?month=2026-00', id)).status, 400);
    assert.equal((await call('ai-usage/events?limit=101', id)).status, 400);
    assert.equal((await call('ai-usage', id)).body.summary.requests, 1);
    assert.equal((await call('ai-usage/events', id)).body.events.length, 1);
    assert.deepEqual((await call('ai-usage/events', other)).body.events, []);
    assert.deepEqual((await call('ai-pricing', other)).body.overrides, []);
    assert.equal((await call('ai-pricing', other)).body.usdToCnyRate, 7.2);
    assert.equal((await call('ai-pricing', id, 'DELETE', price(conn.id))).status, 200);
    assert.deepEqual((await call('ai-pricing', id)).body.overrides, []);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test('an existing Phase D layout receives a byte-identical private backup before migration and keeps legacy totals', async () => {
  const id = user(), month = usageMonth(id);
  run(`INSERT INTO orbit_ai_usage_monthly(user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
    VALUES (?,?,'orbit','workbuddy','legacy-model',2,1,12,5,1,.125)`, [id, month]);
  run(`INSERT INTO orbit_ai_usage_connections_monthly(user_id,month,connection_id,source,provider,model,requests,token_reports,input_tokens,output_tokens)
    VALUES (?,?,'workbuddy','orbit','workbuddy','legacy-model',2,1,12,5)`, [id, month]);
  run('DROP TABLE orbit_ai_usage_events');
  run('DROP TABLE ai_model_pricing');
  run('ALTER TABLE orbit_preferences DROP COLUMN ai_pricing_preferences');
  run('ALTER TABLE orbit_ai_usage_connections_monthly DROP COLUMN provider_cost_usd');
  const before = fs.readFileSync(path.join(directory, 'chat.db'));
  await db.initDb();
  await db.initDb();
  const root = path.join(directory, 'migration-backups');
  const names = fs.readdirSync(root).filter(name => name.startsWith('ai-cost-ledger-'));
  assert.equal(names.length, 1);
  const migration = path.join(root, names[0], 'chat.db');
  assert.equal(fs.statSync(migration).mode & 0o777, 0o600);
  assert.deepEqual(fs.readFileSync(migration), before);
  assert.deepEqual(getAiUsageSummary(id).rows, [{ source: 'orbit', provider: 'workbuddy', model: 'legacy-model',
    requests: 2, token_reports: 1, input_tokens: 12, output_tokens: 5, cost_reports: 1, cost_usd: .125 }]);
  const summary = getAiUsageSummary(id);
  assert.equal(summary.summary.requests, 2);
  assert.equal(summary.summary.unknownCostRequests, 1);
  assert.deepEqual(summary.legacyReportedOnly, { USD: .125, CNY: null });
  assert.deepEqual(summary.summary.estimated, { USD: null, CNY: null });
  assert.deepEqual(getAiUsageEvents(id), []);
});
