import assert from 'node:assert/strict';
import test from 'node:test';
import { homePreferencesApi } from '../src/services/home-preferences.js';
import { accountRequest } from '../src/services/session.js';

const homePath = '/api/home/preferences';
const chosen = { provider: 'workbuddy' as const, models: { workbuddy: 'first', gemini: 'backup' } };
const prefs = { enabled: false, useContext: true, selection: chosen };

test('home switch updates require confirmation of both switches and all remembered choices', async () => {
  const next = { ...prefs, enabled: true };
  for (const result of [
    { ...next, enabled: false }, { ...next, useContext: false }, { ...next, selection: null },
    { ...next, selection: { ...chosen, provider: 'gemini' } },
    { ...next, selection: { ...chosen, models: { workbuddy: 'first' } } },
    { ...next, selection: { ...chosen, models: { workbuddy: 'first', gemini: 'different' } } },
    { ...next, selection: undefined }, { ...next, error: '失败' }, { ...next, success: false }, { success: true },
  ]) {
    const calls: string[] = [];
    const api = homePreferencesApi(async (path, init) => {
      assert.equal(path, homePath);
      calls.push(init.method!);
      if (init.method === 'GET') return Response.json(prefs, { headers: { 'X-Orbit-Home-Revision': 'v1' } });
      assert.deepEqual(JSON.parse(String(init.body)), { ...next, expectedRevision: 'v1' });
      return Response.json(result);
    });
    await assert.rejects(api.save(await api.read(), { enabled: true }), { kind: 'invalid' });
    assert.deepEqual(calls, ['GET', 'PUT']);
  }
});

test('old home choices survive an upgrade, but an unavailable or newly unified route blocks legacy writes', async () => {
  for (const state of ['old', 'legacy', 'changed', 'error', 'custom']) {
    const writes: unknown[] = [];
    const selection = { provider: 'workbuddy' as const, models: { workbuddy: 'second' } };
    const expected = { ...prefs, selection: { ...selection, models: { gemini: 'backup', workbuddy: 'second' } } };
    const api = homePreferencesApi(async (path, init) => {
      if (path === '/api/orbit/ai-connections') {
        if (state === 'error') throw new TypeError('offline');
        if (state === 'old') return new Response(null, { status: 404 });
        return Response.json({ connections: state !== 'custom' ? [{
          id: 'workbuddy', enabled: true, connected: true, providerType: 'workbuddy', name: 'WorkBuddy',
          baseUrl: '', builtin: true, configuredModels: [], defaultModel: '', modelCount: 0,
        }] : [{
          id: 'local', enabled: true, connected: true, providerType: 'openai', name: 'custom',
          baseUrl: '', builtin: false, configuredModels: [], defaultModel: '', modelCount: 0,
        }] });
      }
      if (path === '/api/orbit/ai-routing') {
        if (state === 'old' || state === 'error') return new Response(null, { status: 404 });
        return Response.json({ default: null, configured: state === 'changed', overrides: {} });
      }
      if (path.endsWith('/providers')) return Response.json({ providers: [{ id: 'workbuddy', connected: true }] });
      assert.equal(path, homePath);
      if (init.method === 'GET') return Response.json(prefs);
      writes.push(JSON.parse(String(init.body)));
      return Response.json(expected);
    });
    const result = api.save(await api.read(), { selection });
    if (state === 'old' || state === 'legacy') {
      assert.deepEqual(await result, expected);
      assert.deepEqual(writes, [expected]);
    } else {
      await assert.rejects(result, { status: state === 'error' ? 0 : 409 });
      assert.deepEqual(writes, []);
    }
  }
});

test('a token change while reading a home response body cannot confirm a write or start a second one', async () => {
  for (const phase of ['GET', 'PUT']) {
    let owner = 'first';
    const attempts: string[] = [];
    const api = homePreferencesApi(accountRequest(owner, new AbortController().signal, async (_input, init) => {
      const method = init!.method!;
      attempts.push(method);
      const res = Response.json({ ...prefs, enabled: method === 'PUT' });
      const read = res.json.bind(res);
      res.json = async () => {
        const result = await read();
        if (method === phase) owner = 'other';
        return result;
      };
      return res;
    }, () => owner));
    await assert.rejects(async () => api.save(await api.read(), { enabled: true }), { name: 'AbortError' });
    assert.deepEqual(attempts, phase === 'GET' ? ['GET'] : ['GET', 'PUT']);
  }
});

test('clearing an old home model cannot bypass an already configured route', async () => {
  const calls: string[] = [];
  const api = homePreferencesApi(async (path, init) => {
    calls.push(init.method!);
    if (path === homePath) return Response.json(prefs);
    if (path === '/api/orbit/ai-connections') return new Response(null, { status: 405 });
    return Response.json({ configured: true, default: null, overrides: {} });
  });
  await assert.rejects(api.save(await api.read(), { selection: null }), { status: 409 });
  assert.deepEqual(calls, ['GET', 'GET', 'GET']);
});

test('a stale home picker cannot submit a revoked slot or a conflicting route', async () => {
  const gemini = { id: 'slot', legacySlot: 'gemini', enabled: true, connected: true, providerType: 'gemini', name: 'Gemini',
    baseUrl: '', builtin: false, configuredModels: [], defaultModel: '', modelCount: 0 };
  const selection = { provider: 'gemini' as const, models: { gemini: 'choice' } };
  for (const mode of ['active', 'disabled', 'removed', 'offline', 'old-removed', 'partial', 'inconsistent']) {
    const attempts: string[] = [];
    const api = homePreferencesApi(async (path, init) => {
      if (path === homePath) {
        if (init.method === 'GET') return Response.json({ ...prefs, selection: null });
        attempts.push(init.method!);
        return Response.json({ ...prefs, selection });
      }
      if (mode === 'old-removed' && !path.endsWith('/providers')) return new Response(null, { status: 404 });
      if (path.endsWith('/providers')) return Response.json({ providers: [] });
      if (path.endsWith('/ai-connections')) return Response.json({
        connections: mode === 'removed' || mode === 'partial' ? [] : [
          { ...gemini, enabled: mode !== 'disabled', connected: mode !== 'offline' },
        ],
      });
      assert.equal(path, '/api/orbit/ai-routing');
      if (mode === 'partial') return new Response(null, { status: 404 });
      const overrides = mode === 'inconsistent' ? { ai_import: { connectionId: 'slot', modelId: 'a' } } : {};
      return Response.json({ configured: false, default: null, overrides });
    });
    const save = api.save(await api.read(), { selection });
    if (mode === 'active') {
      assert.deepEqual((await save).selection, selection);
      assert.deepEqual(attempts, ['PUT']);
    } else {
      await assert.rejects(save, { status: 409 });
      assert.deepEqual(attempts, []);
    }
  }
});
