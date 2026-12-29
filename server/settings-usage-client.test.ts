import assert from 'node:assert/strict';
import test from 'node:test';
import { readSettingsUsage, readUsageEvents } from '../src/services/settings-usage.js';

const month = '2026-10';
const signal = new AbortController().signal;
const amounts = { USD: null, CNY: null };
const tokens = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null };
const summary = {
  ...tokens, totalTokens: null, requests: 1, tokenReports: 0, missingTokenRequests: 1, unknownCostRequests: 1,
  freeRequests: 0, unpricedRequests: 0, providerReported: amounts, estimated: amounts,
};
const connection = {
  ...summary, connectionId: null, connectionName: '旧版未分配连接', providerType: 'workbuddy', modelId: 'sample', deleted: false,
};
const bill = { month, summary, exchangeRate: 7.2, byConnectionModel: [connection] };
const read = (body: unknown, status = 200) => readSettingsUsage(async () => Response.json(body, { status }), month, signal);

test('settings retain older monthly rows without inventing an event ledger', async () => {
  const row = { source: 'chat', provider: 'workbuddy', model: 'old', requests: 1, cost_reports: 1, cost_usd: 0.5 };
  assert.deepEqual(await read({ rows: [row] }), { month, rows: [row] });
  assert.deepEqual((await read({ rows: [] })).rows, []);
  await assert.rejects(read({ rows: [row, row] }), /AI 用量/);
  for (const change of [{ cost_reports: 2 }, { cost_usd: null }, { requests: -1 }, { model: {} }]) {
    await assert.rejects(read({ rows: [{ ...row, ...change }] }), /AI 用量/);
  }
  for (const change of [{ summary: null }, { byFeature: [] }, { month: '2026-09' }]) {
    await assert.rejects(read({ rows: [], ...change }), /AI 用量/);
  }
});

test('settings totals must agree with unique connection and model rows, including unassigned groups', async () => {
  assert.deepEqual((await read(bill)).byConnectionModel, [connection]);
  for (const change of [{ byConnectionModel: [] }, { byConnectionModel: [null] }, { month: '2026-09' },
    { byConnectionModel: [{ ...connection, connectionName: {} }] }, { byConnectionModel: [{ ...connection, estimated: {} }] },
    { byConnectionModel: [connection, connection], summary: { ...summary, requests: 2, missingTokenRequests: 2 } }]) {
    await assert.rejects(read({ ...bill, ...change }), /AI 用量/);
  }
  await assert.rejects(read(bill, 206), /AI 用量/);
});

const event = {
  ...tokens, id: 'observed', createdAt: '2026-09-30T17:00:00.000Z', connectionName: '示例', modelId: 'example',
  feature: 'chat', status: 'ok', costStatus: 'unknown', providerReportedCost: null, providerReportedCurrency: null,
  estimatedCost: null, estimatedCurrency: null, pricingSnapshot: {
    mode: 'unknown', currency: null, inputRule: 'cache_included', reasoningRule: 'output_price', inputPer1m: null,
    outputPer1m: null, reasoningPer1m: null, cacheReadPer1m: null, cacheWritePer1m: null,
  },
};

test('events follow the account month even where an instant belongs to the previous UTC month', async () => {
  assert.deepEqual(await readUsageEvents(async (url, init) => {
    assert.equal(url, '/api/orbit/ai-usage/events?month=2026-10&limit=50');
    assert.equal(init.method, 'GET');
    return Response.json({ events: [event] });
  }, month, signal), [event]);
  assert.deepEqual(await readUsageEvents(async () => Response.json({ events: [] }), month, signal), []);
});

test('missing snapshots, invalid instants, duplicates and partial lists cannot confirm event history', async () => {
  const history = (value: unknown, status = 200) => readUsageEvents(async () => Response.json(value, { status }), month, signal);
  for (const events of [null, undefined, {}, [null], [event, event], [{ ...event, pricingSnapshot: null }],
    [{ ...event, pricingSnapshot: { ...event.pricingSnapshot, updatedAt: {} } }],
    [{ ...event, createdAt: '2026-02-30T08:00:00Z' }], [{ ...event, status: 'missing' }],
    Array.from({ length: 51 }, (_, i) => ({ ...event, id: String(i) }))]) {
    await assert.rejects(history({ events }), /请求明细/);
  }
  await assert.rejects(history({ events: [] }, 206), /请求明细/);
  await assert.rejects(history({ events: [], month: '2026-11' }), /请求明细/);
});

test('event display keeps reported zero and rejects amounts and currencies that do not belong together', async () => {
  const history = (patch: Record<string, unknown>) =>
    readUsageEvents(async () => Response.json({ events: [{ ...event, ...patch }] }), month, signal);
  const reported = { providerReportedCost: 0, providerReportedCurrency: 'CNY', costStatus: 'provider_reported' };
  assert.equal((await history(reported))[0].providerReportedCost, 0);
  for (const change of [{ estimatedCost: 0.01 }, { estimatedCurrency: 'USD' }, { providerReportedCost: 0 },
    { providerReportedCurrency: 'USD' }, { costStatus: 'estimated' }, { costStatus: 'provider_reported' }]) {
    await assert.rejects(history(change), /请求明细/);
  }
});

test('a free price snapshot requires a zero estimate and can still have an independent provider charge', async () => {
  const free = { ...event, costStatus: 'free', estimatedCost: 0, estimatedCurrency: 'CNY',
    providerReportedCost: 0.2, providerReportedCurrency: 'USD',
    pricingSnapshot: { ...event.pricingSnapshot, mode: 'free', currency: 'CNY' } };
  const history = (patch: Record<string, unknown>) =>
    readUsageEvents(async () => Response.json({ events: [{ ...free, ...patch }] }), month, signal);
  assert.deepEqual(await history({}), [free]);
  for (const change of [{ estimatedCost: null, estimatedCurrency: null }, { estimatedCurrency: 'USD' },
    { estimatedCost: 1 }, { costStatus: 'provider_reported' }, { pricingSnapshot: event.pricingSnapshot }]) {
    await assert.rejects(history(change), /请求明细/);
  }
});
