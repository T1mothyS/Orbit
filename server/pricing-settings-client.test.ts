import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPricing, matchesPricing, readPricingSettings, savePricingChange, type PricingChange } from '../src/services/pricing-settings.js';
import { emptyRates } from '../src/utils/ai-pricing.js';

const sample = { id: 'x', providerType: 'gemini', connected: false, name: '合成', defaultModel: '' };
const custom = { connectionId: 'x', modelId: 'm', currency: 'CNY', pricingMode: 'custom',
  ...emptyRates, inputPer1m: 0, outputPer1m: 1 };
const pricing = { connections: [sample], overrides: [custom], usdToCnyRate: 7, catalog: { asOf: '2026-01-01' } };
const read = (body: unknown, status = 200) => readPricingSettings(async (path, init) => {
  assert.equal(path, '/api/orbit/ai-pricing');
  assert.equal(init.method, 'GET');
  return Response.json(body, { status });
}, new AbortController().signal);

test('pricing reads only the fields needed for display, including older catalogs and empty model defaults', async () => {
  assert.deepEqual(await read({ ...pricing, connections: [{ ...sample, builtin: true }] }), pricing);
  const previous = { ...custom, ...emptyRates, connectionId: 'previous', pricingMode: 'free' };
  const value = { ...pricing, overrides: [custom, previous] };
  assert.deepEqual(await read(value), value);
});

test('incomplete pricing, duplicate entries or rejected success cannot enable the editor', async () => {
  for (const status of [202, 206]) await assert.rejects(read(pricing, status), /价格与汇率/);
  for (const change of [{ connections: [sample, sample] }, { connections: [null] },
    { connections: [{ ...sample, id: 'invalid target' }] }, { connections: [{ ...sample, id: 'x'.repeat(81) }] },
    { connections: [{ ...sample, name: {} }] }, { connections: [{ ...sample, providerType: 'n/a' }] },
    { overrides: undefined }, { overrides: [custom, custom] }, { overrides: [null] }, { usdToCnyRate: .05 },
    { usdToCnyRate: 101 }, { catalog: { asOf: '2026-02-29' } }, { success: false }]) {
    await assert.rejects(read({ ...pricing, ...change }), /价格与汇率/);
  }
  for (const change of [{ pricingMode: 'free' }, { inputPer1m: null }, { outputPer1m: -1 }, { currency: 'GBP' },
    { cacheReadPer1m: '1' }, { modelId: 'a b' }, { connectionId: null }, { connectionId: 'a b' }]) {
    await assert.rejects(read({ ...pricing, overrides: [{ ...custom, ...change }] }), /价格与汇率/);
  }
});

test('a pricing read cancelled before receipt cannot replace the selected draft', async () => {
  const controller = new AbortController();
  await assert.rejects(readPricingSettings(async () => {
    controller.abort();
    return Response.json(pricing);
  }, controller.signal), { name: 'AbortError' });
});

test('pricing cannot target a different saved model by trimming a malformed default', async () => {
  for (const defaultModel of [' m ', 'bad name', 'x'.repeat(201), '', 'm']) {
    const result = await read({ ...pricing, connections: [{ ...sample, defaultModel }] });
    assert.equal(result.connections[0].defaultModel, defaultModel === 'm' ? 'm' : '');
    assert.deepEqual(result.overrides, [custom]);
    assert.equal(result.usdToCnyRate, pricing.usdToCnyRate);
  }
});

test('pricing confirms the requested operation and never resends a write with an uncertain result', async () => {
  const changes: PricingChange[] = [
    { kind: 'rate', usdToCnyRate: 8.25 },
    { kind: 'model', pricing: { ...custom, currency: 'CNY', pricingMode: 'custom' } },
    { kind: 'reset', connectionId: 'x', modelId: 'm' },
  ];
  for (const change of changes) {
    const expected = change.kind === 'rate' ? { usdToCnyRate: 8.25 } : change.kind === 'model'
      ? { pricing: custom } : { deleted: true };
    const initial = await read(pricing);
    const saved = await savePricingChange(async (path, init) => {
      assert.equal(path, change.kind === 'rate' ? '/api/orbit/ai-pricing/rate' : '/api/orbit/ai-pricing');
      assert.equal(init.method, change.kind === 'reset' ? 'DELETE' : 'PUT');
      assert.deepEqual(JSON.parse(String(init.body)), change.kind === 'rate' ? expected : change.kind === 'model'
        ? custom : { connectionId: 'x', modelId: 'm' });
      return Response.json(expected);
    }, change);
    assert.deepEqual(saved, change);
    assert.ok(matchesPricing(applyPricing(initial, saved), change));
    for (const status of [202, 206, 503]) {
      let writes = 0;
      await assert.rejects(savePricingChange(async () => {
        writes++;
        return Response.json(expected, { status });
      }, change), { name: 'UnknownWrite' });
      assert.equal(writes, 1);
    }
    await assert.rejects(savePricingChange(async () => Response.json({ error: '未接受修改' }, { status: 400 }), change),
      { message: '未接受修改' });
    await assert.rejects(savePricingChange(async () => { throw new TypeError('offline'); }, change), { name: 'UnknownWrite' });
  }
});

test('model price comparison checks the exact target, currency and every rate', async () => {
  const change: PricingChange = { kind: 'model', pricing: { ...custom, currency: 'CNY', pricingMode: 'custom' } };
  for (const patch of [{ connectionId: 'y' }, { modelId: 'm2' }, { currency: 'USD' }, { inputPer1m: 1 },
    { outputPer1m: 2 }, { cacheWritePer1m: 0 }, { cacheReadPer1m: 0 }, { reasoningPer1m: 0 }]) {
    const wrong = { ...custom, ...patch };
    await assert.rejects(savePricingChange(async () => Response.json({ pricing: wrong }), change), { name: 'UnknownWrite' });
    assert.equal(matchesPricing(await read({ ...pricing, overrides: [wrong] }), change), false);
  }
  assert.ok(matchesPricing(await read({ ...pricing, overrides: [{ ...custom, updatedAt: '2026-01-01' }] }), change));
});
