import assert from 'node:assert/strict';
import test from 'node:test';
import { readSourceOptions } from '../src/services/ai-selection.js';
import { readExperienceModels } from '../src/services/experience-sessions.js';

const source = { id: 'trip', name: '合成来源', connected: true, enabled: true, legacySlot: 'gemini', providerType: 'gemini', builtin: false };
const routing = { configured: true, overrides: { experience: { connectionId: 'trip', modelId: 'one' } }, default: null };
const connections = [source, { ...source, id: 'second', legacySlot: undefined, connected: false }];
const pair = (options: unknown, config: unknown, status: [number, number] = [200, 200]) => readSourceOptions(async (path, init) => {
  assert.equal(init.method, 'GET');
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal);
  if (path === '/api/orbit/ai-connections') return Response.json(options, { status: status[0] });
  assert.equal(path, '/api/orbit/ai-routing');
  return Response.json(config, { status: status[1] });
}, new AbortController().signal);

test('experience picker accepts available legacy sources without requiring catalogue fields', async () => {
  assert.deepEqual(await pair({ connections }, routing), { connections: [source], routing });
  for (const value of [{}, { connections: [source, source] }, { connections: [null] },
    { connections, error: 'failed' }, { connections: [{ ...source, id: ' / ' }] }]) {
    await assert.rejects(pair(value, routing));
  }
  for (const value of [{}, { ...routing, success: false }, { ...routing, overrides: { experience: {} } }]) {
    await assert.rejects(pair({ connections }, value));
  }
  for (const code of [202, 206, 503]) {
    await assert.rejects(pair({ connections }, routing, [code, 200]));
    await assert.rejects(pair({ connections }, routing, [200, code]));
  }
});

test('experience catalogue rejects incomplete rows and keeps legacy labels and order', async () => {
  const models = [{ id: 'x', name: '甲' }, { modelId: 'y', displayName: '乙' }];
  const read = (value: unknown, status = 200) => readExperienceModels(async (path, init) => {
    assert.equal(path, '/api/library/experience-sessions/models/trip');
    assert.equal(init.method, 'GET');
    assert.ok(init.signal);
    return Response.json(value, { status });
  }, 'trip', new AbortController().signal);
  assert.deepEqual(await read({ models }), [{ id: 'x', name: '甲' }, { id: 'y', name: '乙' }]);
  assert.deepEqual(await read({ models: [] }), []);
  for (const code of [202, 206, 503]) await assert.rejects(read({ models }, code));
  for (const value of [{}, { models: [models[0], null] }, { models: [...models, models[0]] },
    { models: [{ id: ' ' }] }, { success: false, models }]) await assert.rejects(read(value));
});
