import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { ProviderRequest } from './ai-provider-contract.js';

Object.assign(process.env, {
  NODE_ENV: 'test', APP_ENV: 'development', DATA_DIR: createTemporaryFixture('orbit-price-boundaries-'),
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', APP_TIMEZONE: 'Asia/Shanghai',
  BACKUP_ENCRYPTION_KEY: 'synthetic-fixture-only', ORBIT_CHATGPT_OWNER_ID: '',
});
const db = await import('./db.js');
const { queryAll, run } = await import('./database/connection.js');
const { saveAiConnection } = await import('./ai-connection-store.js');
const { setByokAddressResolverForTests } = await import('./ai-byok-transport.js');
const { inspectAiRoutingRollback } = await import('./ai-routing-rollback.js');
const { getAiModelPricing, saveModelPricing, deleteModelPricing } = await import('./ai-pricing-store.js');
const { getAiUsage, beginAiUsage, getAiUsageSummary, getAiUsageEvents } = await import('./ai-usage.js');
const { blockPersistenceUntilRestart, DurabilityUnknown, recoverPersistence } = await import('./persistence.js');

await db.initDb();
test.beforeEach(() => setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]));
test.afterEach(() => setByokAddressResolverForTests(undefined));

const stamp = new Date().toISOString();
function account(role: 'user' | 'admin' = 'user') {
  const id = randomUUID();
  db.createUser({ id, email: id + '@example.invalid', disabled: 0, password_hash: 'fixture',
    role, created_at: stamp, updated_at: stamp });
  return id;
}
function personal(uid: string, value: string) {
  db.upsertUserApiKey({ id: randomUUID(), user_id: uid, api_key: value, base_url: null, created_at: stamp, updated_at: stamp });
}
function offer(modelId: string, connectionId = 'workbuddy') {
  return { modelId, connectionId, pricingMode: 'custom', currency: 'USD', inputPer1m: 2, outputPer1m: 8 };
}
function seed(uid: string, model: string, id = 'chatgpt') {
  run(`INSERT INTO ai_model_pricing (user_id, connection_id, model_id, pricing_mode, updated_at)
    VALUES (?,?,?,'free',?)`, [uid, id, model, stamp]);
}
function stored(uid: string) {
  return queryAll<{ model_id: string }>('SELECT model_id FROM ai_model_pricing WHERE user_id=? ORDER BY model_id', [uid])
    .map(row => row.model_id);
}
const usage = { prompt_tokens: 1000, completion_tokens: 500 };

test('all pricing targets apply the same model checks to the caller’s own connections', async () => {
  const uid = account(), other = account(), key = randomUUID();
  const connection = await saveAiConnection(uid, {
    providerType: 'openai_compatible', baseUrl: 'https://example.invalid/v1', apiKey: key, models: ['safe'],
  });
  const attempt = 'prefix-' + key;
  for (const id of ['workbuddy', 'chatgpt', connection.id]) {
    assert.throws(() => saveModelPricing(uid, offer(attempt, id)), /模型 ID 不得包含凭据/);
    assert.throws(() => deleteModelPricing(uid, offer(attempt, id)), /模型 ID 不得包含凭据/);
    saveModelPricing(uid, offer('normal-id', id));
  }
  assert.throws(() => saveModelPricing(other, offer('normal-id', connection.id)), { status: 404 });
  saveModelPricing(other, offer(attempt));
  assert.deepEqual(stored(uid), Array(3).fill('normal-id'));
  assert.deepEqual(stored(other), [attempt]);
});

test('short historical markers only reject an exact match', () => {
  const uid = account();
  personal(uid, 'a');
  saveModelPricing(uid, offer('llama'));
  assert.throws(() => saveModelPricing(uid, offer('a')), /模型 ID 不得包含凭据/);
  personal(uid, 'b');
  assert.deepEqual(stored(uid), ['llama']);
});

test('reads hide matching legacy prices without writing and rollback checks fail closed', () => {
  const uid = account(), key = randomUUID();
  personal(uid, key);
  const before = inspectAiRoutingRollback();
  saveModelPricing(uid, offer('regular'));
  seed(uid, key);
  seed(uid, 'old-' + key);
  assert.deepEqual(getAiModelPricing(uid).map(v => v.modelId), ['regular']);
  assert.equal(stored(uid).length, 3);
  const blocked = inspectAiRoutingRollback();
  assert.equal(blocked.compatible, false);
  assert.equal(blocked.unsafePricing, before.unsafePricing + 2);
  assert.ok(!JSON.stringify(blocked).includes(key));
  db.deleteUserApiKey(uid);
  assert.deepEqual(stored(uid), ['regular']);
  assert.equal(inspectAiRoutingRollback().unsafePricing, before.unsafePricing);
});

test('a newly matched future rule is retired without rerating an immutable previous request', () => {
  const uid = account(), key = randomUUID();
  saveModelPricing(uid, offer(key));
  saveModelPricing(uid, offer('unrelated'));
  beginAiUsage({ userId: uid, model: key, feature: 'chat' }, 'workbuddy')(usage);
  const [event] = getAiUsageEvents(uid);
  assert.equal(event.estimatedCost, .006);
  personal(uid, key);
  assert.deepEqual(stored(uid), ['unrelated']);
  personal(uid, randomUUID());
  assert.deepEqual(getAiUsageEvents(uid), [event]);
  assert.equal(getAiUsageSummary(uid).summary.estimated.USD, .006);
});

test('changing the shared source cleans only dependent accounts, atomically with their rules', () => {
  const admin = account('admin'), uid = account(), own = account(), other = account(), key = randomUUID();
  personal(admin, key);
  for (const member of [uid, own]) db.updateUserAdminApiSharing(member, 1);
  personal(own, randomUUID());
  for (const member of [uid, own, other]) {
    seed(member, key);
    seed(member, 'independent');
  }
  run(`CREATE TRIGGER hold_ai_price BEFORE DELETE ON ai_model_pricing
    BEGIN SELECT RAISE(ABORT, 'simulated price removal failure'); END`);
  try {
    assert.throws(() => personal(admin, randomUUID()), /simulated price removal failure/);
    assert.equal(db.getUserApiKey(admin)?.api_key, key);
    assert.equal(stored(uid).length, 2);
  } finally { run('DROP TRIGGER hold_ai_price'); }
  personal(admin, randomUUID());
  assert.deepEqual(stored(uid), ['independent']);
  for (const member of [own, other]) assert.deepEqual(stored(member), [key, 'independent'].sort());
});

test('a completion belongs to the user, source, model and price captured at dispatch', () => {
  const uid = account(), other = account();
  saveModelPricing(uid, offer('original'));
  const request: Pick<ProviderRequest, 'userId' | 'model' | 'feature' | 'usageSource' | 'connectionName'> = {
    userId: uid, model: 'original', feature: 'chat', usageSource: 'orbit', connectionName: 'Before',
  };
  const finish = beginAiUsage(request, 'workbuddy');
  Object.assign(request, { userId: other, model: 'replaced', feature: 'home', usageSource: 'home', connectionName: 'After' });
  saveModelPricing(uid, { ...offer('original'), inputPer1m: 500 });
  finish(usage);
  finish(usage, 10);
  const events = getAiUsageEvents(uid);
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.feature, 'chat');
  assert.equal(event.connectionName, 'Before');
  assert.equal(event.modelId, 'original');
  assert.equal(event.pricingSnapshot.modelId, 'original');
  assert.equal(event.pricingSnapshot.inputPer1m, 2);
  assert.equal(event.estimatedCost, .006);
  assert.deepEqual(getAiUsage(uid).map(row => [row.source, row.model, row.requests]), [['orbit', 'original', 1]]);
  assert.deepEqual(getAiUsageEvents(other), []);
  assert.deepEqual(getAiUsage(other), []);
  assert.equal(getAiUsageSummary(other).summary.requests, 0);
});

for (const table of ['orbit_ai_usage_events', 'orbit_ai_usage_monthly', 'orbit_ai_usage_connections_monthly']) {
  test('a rejected insert rolls back all usage projections without duplicating dispatch — ' + table, async t => {
    const uid = account();
    const warn = t.mock.method(console, 'warn', () => {});
    run(`CREATE TRIGGER reject_projection BEFORE INSERT ON ${table}
      BEGIN SELECT RAISE(ABORT, 'synthetic rollback'); END`);
    const request = { userId: uid, model: 'unpriced' };
    const finish = beginAiUsage(request, 'workbuddy');
    try { finish(usage); }
    finally { run('DROP TRIGGER reject_projection'); }
    finish(usage);
    assert.equal(warn.mock.callCount(), 1);
    assert.ok(!JSON.stringify(warn.mock.calls[0].arguments).includes(uid));
    await db.initDb();
    assert.deepEqual(getAiUsageEvents(uid), []);
    assert.deepEqual(getAiUsage(uid), []);
    assert.equal(getAiUsageSummary(uid).summary.requests, 0);
    beginAiUsage(request, 'workbuddy')(usage);
    assert.equal(getAiUsageEvents(uid).length, 1);
    assert.equal(getAiUsage(uid)[0].requests, 1);
    assert.equal(getAiUsageSummary(uid).summary.requests, 1);
  });
}

test('a storage hold takes priority over best-effort usage collection', async () => {
  const uid = account(), request = { userId: uid, model: 'regular' };
  const finish = beginAiUsage(request, 'workbuddy');
  try {
    blockPersistenceUntilRestart();
    assert.throws(() => finish(usage), DurabilityUnknown);
    assert.throws(() => beginAiUsage(request, 'workbuddy'), DurabilityUnknown);
  } finally {
    recoverPersistence(process.env.DATA_DIR!);
    await db.initDb();
  }
  assert.deepEqual(getAiUsageEvents(uid), []);
});

test('a held store at the final usage check cannot become a network error or a dispatch', async () => {
  const { requestByok, setByokTransportForTests } = await import('./ai-byok-transport.js');
  const uid = account();
  let calls = 0;
  setByokTransportForTests(async () => { calls++; return {}; });
  try {
    blockPersistenceUntilRestart();
    const check = () => beginAiUsage({ userId: uid, model: 'regular' }, 'openai_compatible');
    await assert.rejects(requestByok(new URL('https://example.invalid/v1/chat/completions'), 'fixture',
      new AbortController().signal, {}, undefined, check), DurabilityUnknown);
    assert.equal(calls, 0);
  } finally {
    setByokTransportForTests(undefined);
    recoverPersistence(process.env.DATA_DIR!);
    await db.initDb();
  }
  assert.deepEqual(getAiUsageEvents(uid), []);
});

for (const providerType of ['openai_compatible', 'anthropic']) {
  test('each upstream call snapshots its own display name and pricing — ' + providerType, async () => {
    const { invokeAi } = await import('./ai-service.js');
    const { setByokTransportForTests } = await import('./ai-byok-transport.js');
    const userId = account(), modelId = 'example';
    const { id } = await saveAiConnection(userId, { name: 'Before', models: [modelId], providerType,
      baseUrl: 'https://example.invalid/v1', apiKey: randomUUID() });
    const price = offer(modelId, id);
    saveModelPricing(userId, price);
    let dispatches = 0, tools = 0;
    setByokTransportForTests(async () => {
      const first = ++dispatches === 1;
      if (providerType === 'anthropic') {
        return { usage: { input_tokens: 1000, output_tokens: 500 },
          content: [first ? { type: 'tool_use', id: 'call-1', name: 'lookup', input: {} } : { type: 'text', text: 'done' }] };
      }
      return { usage, choices: [{ message: first ? {
        tool_calls: [{ id: 'call-1', function: { name: 'lookup', arguments: '{}' } }],
      } : { content: 'done' } }] };
    });
    try {
      assert.equal(await invokeAi({ userId, target: { connectionId: id, modelId }, feature: 'chat',
        input: [{ type: 'text', text: 'example' }], instructions: 'fixture',
        tools: [{ name: 'lookup', description: 'fixture', schema: { type: 'object' }, execute: async () => {
          tools++;
          await saveAiConnection(userId, { name: 'After' }, id);
          saveModelPricing(userId, { ...price, inputPer1m: 20 });
          return { ok: true };
        } }] }), 'done');
      assert.equal(dispatches, 2);
      assert.equal(tools, 1);
      const events = getAiUsageEvents(userId).sort((a, b) => a.pricingSnapshot.inputPer1m! - b.pricingSnapshot.inputPer1m!);
      assert.deepEqual(events.map(event => [event.connectionName, event.pricingSnapshot.inputPer1m, event.estimatedCost]),
        [['Before', 2, .006], ['After', 20, .024]]);
      const summary = getAiUsageSummary(userId);
      assert.equal(summary.byConnectionModel[0].connectionName, 'After');
      assert.equal(summary.summary.requests, 2);
      assert.equal(summary.summary.estimated.USD, .03);
    } finally { setByokTransportForTests(undefined); }
  });
}

test('legacy partial counts keep positive sides without inventing a measured zero or pairing different requests', async () => {
  const userId = account(), month = '2026-03';
  function legacy(model: string, count: number, reports: number, input: number, output: number) {
    run(`INSERT INTO orbit_ai_usage_monthly
      (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
      VALUES (?,?,'orbit','workbuddy',?,?,?,?,?,0,0)`, [userId, month, model, count, reports, input, output]);
  }
  legacy('partial', 2, 0, 100, 50);
  run(`INSERT INTO orbit_ai_usage_connections_monthly
    (user_id,month,connection_id,source,provider,model,requests,token_reports,input_tokens,output_tokens)
    VALUES (?,?,'workbuddy','orbit','workbuddy','partial',1,0,100,0)`, [userId, month]);
  legacy('unknown', 1, 0, 0, 0);
  legacy('both-sides', 2, 0, 10, 7);
  const saved = getAiUsage(userId, month);
  await db.initDb();
  const { summary, byConnectionModel, rows, byFeature } = getAiUsageSummary(userId, month);
  assert.deepEqual(rows, saved);
  assert.equal(summary.requests, 5);
  assert.equal(summary.tokenReports, 0);
  assert.equal(summary.missingTokenRequests, 5);
  assert.equal(summary.inputTokens, 110);
  assert.equal(summary.outputTokens, 57);
  assert.equal(summary.totalTokens, null);
  assert.equal(byFeature[0].inputTokens, 110);
  assert.equal(byFeature[0].outputTokens, 57);
  const sides = (id: string, connectionId: string | null) => {
    const row = byConnectionModel.find(v => v.modelId === id && v.connectionId === connectionId)!;
    return [row.inputTokens, row.outputTokens, row.totalTokens];
  };
  assert.deepEqual(sides('partial', 'workbuddy'), [100, null, null]);
  assert.deepEqual(sides('partial', null), [null, 50, null]);
  assert.deepEqual(sides('unknown', null), [null, null, null]);
  assert.deepEqual(sides('both-sides', null), [10, 7, null]);
  assert.deepEqual(getAiUsageEvents(userId, month), []);
  assert.deepEqual(getAiUsage(userId, month), saved);
});

test('one effective feature keys the event and both ledgers even if the adapter also supplied an old source', () => {
  const cases = [
    ['weekly_insights', 'orbit', 'weekly_insights', 'weekly_insights'],
    ['chat', 'home', 'chat', 'orbit'],
    ['home', 'test', 'test', 'test'],
    ['ai_import', 'probe', 'probe', 'probe'],
    ['capability_probe', undefined, 'probe', 'probe'],
    ['connection_test', 'orbit', 'test', 'test'],
    [undefined, 'chat', 'chat', 'orbit'],
    [undefined, 'home', 'home', 'home'],
  ] as const;
  for (const [feature, usageSource, expected, source] of cases) {
    const userId = account();
    beginAiUsage({ userId, model: 'ledger', feature, usageSource }, 'workbuddy')(usage, .125);
    const { summary, byFeature, byConnectionModel, legacyReportedOnly, rows } = getAiUsageSummary(userId);
    assert.deepEqual([summary.requests, summary.inputTokens, summary.outputTokens, summary.tokenReports,
      summary.totalTokens, summary.providerReported.USD, legacyReportedOnly.USD], [1, 1000, 500, 1, 1500, .125, null]);
    assert.deepEqual(byConnectionModel.map(r => r.connectionId), ['workbuddy']);
    assert.deepEqual(byFeature.map(r => r.feature), [expected]);
    assert.deepEqual(getAiUsageEvents(userId).map(r => r.feature), [expected]);
    assert.deepEqual(rows.map(r => r.source), [source]);
  }
});

test('legacy chat aliases share one reconciliation without hiding an unassigned request', () => {
  const userId = account();
  const request = { userId, model: 'aliases' };
  beginAiUsage(request, 'workbuddy')(usage, .125);
  const { month } = getAiUsageSummary(userId);
  run(`INSERT INTO orbit_ai_usage_monthly
    (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
    VALUES (?,?,'chat','workbuddy','aliases',1,1,17,7,1,.5)`, [userId, month]);
  const { summary, rows, byConnectionModel, legacyReportedOnly } = getAiUsageSummary(userId, month);
  assert.deepEqual(rows.map(r => r.source), ['chat', 'orbit']);
  assert.equal(summary.requests, 2);
  assert.equal(summary.totalTokens, 1524);
  assert.equal(summary.providerReported.USD, .625);
  assert.equal(legacyReportedOnly.USD, .5);
  assert.equal(byConnectionModel.find(r => r.connectionId === null)?.totalTokens, 24);
});

test('old unassigned mixed reports keep their sides without counting partial tokens as complete', () => {
  const userId = account(), month = '2026-03';
  run(`INSERT INTO orbit_ai_usage_monthly
    (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
    VALUES (?,?,'orbit','workbuddy','unknown',2,1,70,20,0,0)`, [userId, month]);
  const { summary } = getAiUsageSummary(userId, month);
  assert.deepEqual([summary.requests, summary.tokenReports, summary.inputTokens, summary.outputTokens, summary.totalTokens],
    [2, 1, 70, 20, null]);
});

test('a known complete older subtotal survives the first incomplete dispatch and later complete receipts', async () => {
  for (const firstIncomplete of [true, false]) {
    const userId = account(), month = '2026-03', now = new Date('2026-03-08T00:00Z');
    run(`INSERT INTO orbit_ai_usage_monthly
      (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
      VALUES (?,?,'orbit','workbuddy','assigned',1,1,70,20,0,0)`, [userId, month]);
    run(`INSERT INTO orbit_ai_usage_connections_monthly
      (user_id,month,connection_id,source,provider,model,requests,token_reports,input_tokens,output_tokens,
       cache_read_input_tokens,cache_creation_input_tokens)
      VALUES (?,?,'workbuddy','chat','workbuddy','assigned',1,1,70,20,3,7)`, [userId, month]);
    const request = { userId, model: 'assigned' };
    const finish = () => beginAiUsage(request, 'workbuddy', now);
    assert.equal(getAiUsageSummary(userId, month).summary.totalTokens, 100);
    const partial = { input_tokens: 900, cache_read_input_tokens: 80 };
    for (const data of firstIncomplete ? [partial, usage] : [usage, partial]) finish()(data);
    finish()({ output_tokens: 90 });
    finish()(undefined, null, 'error');
    await db.initDb();
    const { summary, rows } = getAiUsageSummary(userId, month);
    assert.deepEqual([summary.requests, summary.tokenReports, summary.inputTokens, summary.outputTokens, summary.totalTokens,
      summary.missingTokenRequests], [5, 2, 1970, 610, 1600, 3]);
    assert.deepEqual(rows.map(r => [r.requests, r.token_reports]), [[4, 2]]);
  }
});

test('two new one-sided reports and a failed call do not become a single complete report', () => {
  const userId = account(), request = { userId, model: 'separate' };
  beginAiUsage(request, 'workbuddy')({ input_tokens: 55 });
  beginAiUsage(request, 'workbuddy')({ output_tokens: 90 });
  beginAiUsage(request, 'workbuddy')(undefined, null, 'error');
  const { summary, rows, byConnectionModel } = getAiUsageSummary(userId);
  assert.deepEqual([summary.requests, summary.tokenReports, summary.inputTokens, summary.outputTokens, summary.totalTokens,
    summary.missingTokenRequests], [3, 0, 55, 90, null, 3]);
  assert.deepEqual(rows.map(r => [r.requests, r.token_reports]), [[2, 0]]);
  assert.deepEqual(byConnectionModel.map(r => r.connectionId), ['workbuddy']);
});

test('unassigned legacy aliases retain the known complete subtotal alongside separate partial rows', () => {
  const userId = account(), month = '2026-02';
  run(`INSERT INTO orbit_ai_usage_monthly
      (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
    VALUES (?,?,'chat','workbuddy','aliases',1,1,10,20,1,.125),
           (?,?,'orbit','workbuddy','aliases',1,0,45,0,0,0)`, [userId, month, userId, month]);
  const { summary, byConnectionModel, byFeature } = getAiUsageSummary(userId, month);
  for (const row of [summary, byConnectionModel[0], byFeature[0]]) {
    assert.deepEqual([row.requests, row.tokenReports, row.inputTokens, row.outputTokens, row.totalTokens],
      [2, 1, 55, 20, 30]);
  }
  assert.equal(summary.providerReported.USD, .125);
});

test('an older cross-feature adapter cannot count one compatible dispatch twice, even after a new write', async () => {
  const userId = account(), request = { userId, model: 'prior', feature: 'weekly_insights' as const };
  beginAiUsage(request, 'workbuddy')(usage, .125);
  const { month } = getAiUsageSummary(userId);
  // Recreate the paired projections from the previous writer, without touching the event.
  run("UPDATE orbit_ai_usage_monthly SET source='orbit' WHERE user_id=?", [userId]);
  const legacyBefore = getAiUsage(userId);
  await db.initDb();
  for (const count of [1, 2]) {
    if (count === 2) beginAiUsage(request, 'workbuddy')(usage, .125);
    const { summary, byFeature, byConnectionModel, legacyReportedOnly, rows } = getAiUsageSummary(userId, month);
    assert.deepEqual([summary.requests, summary.tokenReports, summary.totalTokens, summary.providerReported.USD],
      [count, count, 1500 * count, .125 * count]);
    assert.deepEqual(byFeature.map(r => r.feature), ['weekly_insights']);
    assert.deepEqual(byConnectionModel.map(r => r.connectionId), ['workbuddy']);
    assert.equal(legacyReportedOnly.USD, null);
    assert.deepEqual(rows.filter(row => row.source === 'orbit'), legacyBefore);
  }
  // An older residual has no provable feature. Preserve its value, avoid assigning it to chat.
  run(`INSERT INTO orbit_ai_usage_monthly
    (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
    VALUES (?,?,'home','workbuddy','prior',1,1,5,25,1,.5)`, [userId, month]);
  beginAiUsage({ userId, model: 'another', feature: 'home' }, 'workbuddy')(usage, .25);
  const before = getAiUsage(userId);
  const { summary, byFeature, byConnectionModel, legacyReportedOnly } = getAiUsageSummary(userId, month);
  assert.deepEqual([summary.requests, summary.totalTokens, summary.providerReported.USD, legacyReportedOnly.USD],
    [4, 4530, 1, .5]);
  assert.deepEqual(byFeature.map(r => [r.feature, r.requests]).sort(),
    [['home', 1], ['legacy_unassigned', 1], ['weekly_insights', 2]]);
  assert.deepEqual(byConnectionModel.filter(r => !r.connectionId).map(r => [r.modelId, r.requests, r.totalTokens]),
    [['prior', 1, 30]]);
  assert.deepEqual(getAiUsage(userId), before);
  assert.equal(getAiUsageEvents(userId).length, 3);
});

test('balanced feature counts with an impossible receipt total cannot duplicate the old USD charge', () => {
  const userId = account(), model = 'balanced';
  beginAiUsage({ userId, model, feature: 'weekly_insights' }, 'workbuddy')(usage, .125);
  const { month } = getAiUsageSummary(userId);
  run("UPDATE orbit_ai_usage_monthly SET source='orbit' WHERE user_id=?", [userId]);
  run(`INSERT INTO orbit_ai_usage_monthly
    (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
    VALUES (?,?,'weekly_insights','workbuddy',?,1,1,1000,500,0,0)`, [userId, month, model]);
  const { summary, legacyReportedOnly, byFeature } = getAiUsageSummary(userId);
  assert.deepEqual([summary.requests, summary.totalTokens, summary.providerReported.USD, legacyReportedOnly.USD],
    [2, 3000, .125, null]);
  assert.deepEqual(byFeature.map(f => f.feature).sort(), ['legacy_unassigned', 'weekly_insights']);
});

test('a deleted connection keeps a known monthly snapshot if its first feature row predates names', () => {
  const userId = account();
  const id = 'removed', model = 'kept-name';
  beginAiUsage({ userId, model, connectionId: id, feature: 'home', connectionName: 'Prior label' }, 'openai_compatible')(usage);
  beginAiUsage({ userId, model, connectionId: id, feature: 'chat', connectionName: 'Ignored' }, 'openai_compatible')(usage);
  run("UPDATE orbit_ai_usage_connections_monthly SET connection_name_snapshot=NULL WHERE source='chat' AND user_id=?", [userId]);
  const { byConnectionModel } = getAiUsageSummary(userId);
  assert.deepEqual(byConnectionModel.map(r => [r.connectionName, r.deleted, r.requests]), [['Prior label', true, 2]]);
});

test('a nonzero old amount with no remaining USD reports is inconsistent even when counts balance', () => {
  const userId = account(), model = 'price-residual';
  beginAiUsage({ userId, model, feature: 'weekly_insights' }, 'workbuddy')(usage, .125);
  const { month } = getAiUsageSummary(userId);
  run("UPDATE orbit_ai_usage_monthly SET source='orbit' WHERE user_id=?", [userId]);
  run(`INSERT INTO orbit_ai_usage_monthly
    (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
    VALUES (?,?,'weekly_insights','workbuddy',?,1,1,1000,500,1,.25)`, [userId, month, model]);
  const { summary, legacyReportedOnly } = getAiUsageSummary(userId);
  assert.deepEqual([summary.requests, summary.providerReported.USD, legacyReportedOnly.USD], [2, .375, .25]);
});

for (const mode of ['one', 'with-older', 'several', 'mixed'] as const) {
  test('Phase D USD follows the only eligible feature or an indivisible group — ' + mode, () => {
    const userId = account(), month = '2026-02';
    const older = (source: string, cost: number | null) =>
      run(`INSERT INTO orbit_ai_usage_monthly
        (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
        VALUES (?,?,?,'workbuddy','older',1,1,5,3,?,?)`, [userId, month, source, Number(cost !== null), cost ?? 0]);
    const phaseD = (source: string) =>
      run(`INSERT INTO orbit_ai_usage_connections_monthly
        (user_id,month,connection_id,source,provider,model,requests,token_reports,input_tokens,output_tokens)
        VALUES (?,?,'workbuddy',?,'workbuddy','older',1,1,5,3)`, [userId, month, source]);
    older('orbit', .125);
    phaseD('weekly_insights');
    if (mode === 'with-older') older('home', .25);
    if (mode === 'several' || mode === 'mixed') {
      older('experience', null);
      phaseD('home');
    }
    if (mode === 'mixed') {
      const now = new Date('2026-02-05T00:00Z');
      beginAiUsage({ userId, model: 'older', feature: 'weekly_insights' }, 'workbuddy', now)(usage, .5);
      beginAiUsage({ userId, model: 'older', feature: 'proactive' }, 'workbuddy', now)(usage, .75);
    }
    const raw = getAiUsage(userId, month);
    const result = getAiUsageSummary(userId, month);
    const { summary, byFeature, legacyReportedOnly } = result;
    const count = mode === 'one' ? 1 : mode === 'mixed' ? 4 : 2;
    const unknown = mode === 'mixed' || mode === 'several' ? 1 : 0;
    const expectedUsd = mode === 'with-older' ? .375 : .125;
    assert.deepEqual(result.rows, raw);
    assert.deepEqual([summary.requests, summary.totalTokens, summary.unknownCostRequests, summary.providerReported.USD,
      legacyReportedOnly.USD], [count, mode === 'mixed' ? 3016 : 8 * count, unknown, expectedUsd + (mode === 'mixed' ? 1.25 : 0), expectedUsd]);
    assert.equal(byFeature.reduce((n, r) => n + (r.providerReported.USD ?? 0), 0), summary.providerReported.USD);
    assert.equal(byFeature.reduce((n, r) => n + r.unknownCostRequests, 0), unknown);
    assert.equal(byFeature.reduce((n, r) => n + r.requests, 0), count);
    assert.equal(byFeature.reduce((n, r) => n + (r.totalTokens ?? 0), 0), summary.totalTokens);
    assert.ok(byFeature.every(r => r.unknownCostRequests >= 0 && r.unknownCostRequests <= r.requests));
    if (mode === 'one') {
      assert.deepEqual(byFeature.map(r => [r.feature, r.requests, r.providerReported.USD]), [['weekly_insights', 1, .125]]);
    } else {
      const grouped = byFeature.find(r => r.feature === 'legacy_unassigned')!;
      assert.equal(grouped.requests, mode === 'mixed' ? 3 : 2);
      assert.equal(grouped.providerReported.USD, expectedUsd + (mode === 'mixed' ? .5 : 0));
      assert.ok('featureRequests' in result && Array.isArray(result.featureRequests));
      const entries = Object.fromEntries(result.featureRequests.map(r => [r.feature, r.requests]));
      assert.deepEqual(entries, mode === 'mixed' ? { weekly_insights: 2, home: 1, proactive: 1 } :
        mode === 'with-older' ? { weekly_insights: 1, legacy_unassigned: 1 } : { weekly_insights: 1, home: 1 });
    }
  });
}

test('a single missing-side residual cannot contain both input and output from different features', () => {
  const userId = account(), month = '2026-02';
  run(`INSERT INTO orbit_ai_usage_monthly
    (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
    VALUES (?,?,'orbit','workbuddy','split',2,1,55,5,0,0),
           (?,?,'home','workbuddy','split',1,1,10,4,0,0)`, [userId, month, userId, month]);
  run(`INSERT INTO orbit_ai_usage_connections_monthly
    (user_id,month,connection_id,source,provider,model,requests,token_reports,input_tokens,output_tokens)
    VALUES (?,?,'workbuddy','chat','workbuddy','split',1,1,10,4)`, [userId, month]);
  const { summary, byFeature } = getAiUsageSummary(userId, month);
  assert.deepEqual([summary.requests, summary.tokenReports, summary.inputTokens, summary.outputTokens], [3, 2, 65, 9]);
  assert.deepEqual(byFeature.map(r => [r.feature, r.requests]).sort(), [['chat', 1], ['legacy_unassigned', 2]]);
});
