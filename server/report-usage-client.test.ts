import assert from 'node:assert/strict';
import test from 'node:test';
import { readReportUsage } from '../src/services/usage-summary.js';

const month = '2026-10';
const signal = new AbortController().signal;
const unknown = { USD: null, CNY: null };
const summary = {
  requests: 3, tokenReports: 2, inputTokens: 15, outputTokens: 3, totalTokens: 12,
  cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, missingTokenRequests: 1,
  unknownCostRequests: 1, freeRequests: 1, unpricedRequests: 0, providerReported: { USD: 0, CNY: null }, estimated: unknown,
};
const counts = [{ feature: 'legacy_unassigned', requests: 3 }];
const bill = { summary, month, exchangeRate: 7.2, byFeature: counts };
const actual = [{ feature: 'home', requests: 2 }, { feature: 'weekly_insights', requests: 1 }];
const read = (body: unknown, status = 200) => readReportUsage(async () => Response.json(body, { status }), month, signal);

test('the current month belongs to the account and old single-bucket totals remain readable', async () => {
  const result = await readReportUsage(async (path, init) => {
    assert.equal(path, '/api/orbit/ai-usage');
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    return Response.json(bill);
  }, undefined, signal);
  assert.deepEqual(result.features, counts);
  assert.deepEqual(result.summary, summary);
  assert.equal(result.month, month);
});

test('report usage selects the requested month and preserves distinct call counts for combined costs', async () => {
  const result = await readReportUsage(async path => {
    assert.equal(path, '/api/orbit/ai-usage?month=2026-10');
    return Response.json({ ...bill, featureRequests: actual, byConnectionModel: [], rows: [] });
  }, month, signal);
  assert.deepEqual(result.features, actual);
  assert.equal(result.summary.providerReported.USD, 0);
  assert.equal(result.summary.estimated.USD, null);
  assert.equal(result.summary.totalTokens, 12);
});

test('report usage rejects mismatched months and partial or rejected successes', async () => {
  for (const status of [202, 206]) await assert.rejects(read(bill, status), /AI 用量/);
  for (const change of [{ month: undefined }, { month: '2026-11' }, { success: false }, { exchangeRate: 0 }, { summary: {} }]) {
    await assert.rejects(read({ ...bill, ...change }), /AI 用量/);
  }
  let calls = 0;
  await assert.rejects(readReportUsage(async () => { calls++; return Response.json(bill); }, '2026-13', signal));
  assert.equal(calls, 0);
});

test('an incomplete or duplicate feature breakdown cannot appear as no calls', async () => {
  for (const featureRequests of [null, {}, [], [null], [actual[0]], [...actual, actual[0]],
    [...actual, { ...actual[0], requests: 0 }], [{ feature: 'chat', requests: '3' }]]) {
    await assert.rejects(read({ ...bill, featureRequests }), /AI 用量/);
  }
  for (const byFeature of [undefined, null, [], [{ feature: ' ', requests: 3 }]]) {
    await assert.rejects(read({ ...bill, byFeature }), /AI 用量/);
  }
});

test('unreported token and cost fields use null while invalid counts and incomplete amounts fail closed', async () => {
  for (const patch of [{ estimated: {} }, { estimated: { USD: -1, CNY: null } }, { providerReported: null },
    { totalTokens: '12' }, { missingTokenRequests: 2 }, { freeRequests: -1 }, { providerReports: 0.5 }]) {
    await assert.rejects(read({ ...bill, summary: { ...summary, ...patch } }), /AI 用量/);
  }
});

test('a cancelled monthly selection cannot fetch an account default or a replacement month', async () => {
  const cancelled = new AbortController();
  cancelled.abort();
  let calls = 0;
  await assert.rejects(readReportUsage(async () => { calls++; return Response.json(bill); }, month, cancelled.signal),
    { name: 'AbortError' });
  assert.equal(calls, 0);
});

test('monthly reference exchange rate must be inside the supported interval, including its endpoints', async () => {
  for (const exchangeRate of [.01, 101, '7.2', null]) await assert.rejects(read({ ...bill, exchangeRate }), /AI 用量/);
  for (const exchangeRate of [.1, 100]) assert.equal((await read({ ...bill, exchangeRate })).exchangeRate, exchangeRate);
});

test('reported and estimated coverage are individually bounded and can overlap', async () => {
  const amounts = { USD: 1, CNY: null };
  const both = { ...summary, providerReported: amounts, estimated: amounts, freeRequests: 0, unknownCostRequests: 0,
    providerReports: 3, estimatedReports: 3 };
  const billWithBoth = await read({ ...bill, summary: both });
  assert.deepEqual(billWithBoth.summary, both);
  for (const field of ['providerReports', 'estimatedReports']) {
    await assert.rejects(read({ ...bill, summary: { ...both, [field]: 4 } }), /AI 用量/);
  }
});

test('late completion of the previous month is discarded even when the transport ignored cancellation', async () => {
  const old = new AbortController();
  let respond!: (response: Response) => void;
  const pending = readReportUsage(() => new Promise(resolve => { respond = resolve; }), month, old.signal);
  old.abort();
  const current = await readReportUsage(async () => Response.json({ ...bill, month: '2026-11' }), '2026-11', signal);
  respond(Response.json(bill));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(current.month, '2026-11');
});
