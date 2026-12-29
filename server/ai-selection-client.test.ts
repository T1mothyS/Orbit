import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { selectionApi, SetupReadPending } from '../src/services/ai-selection.js';
import { accountRequest } from '../src/services/session.js';
import type { JsonFetcher } from '../src/services/json-client.js';

const connections = '/api/orbit/ai-connections', routing = '/api/orbit/ai-routing';
const catalog = { connections: [] };
const snapshot = { configured: false, default: null, overrides: {}, revision: 'sample' };
const valid = (path: string) => Response.json(path === connections ? catalog : snapshot);
const missing = () => Response.json({ error: '旧版服务' }, { status: 404 });

for (const absent of [connections, routing]) {
  const other = absent === connections ? routing : connections;
  for (const first of [absent, other]) test('missing ' + absent + ' cannot mask a fault, first reply ' + first, async () => {
    for (const [reply, expected] of [
      ...[401, 403, 409, 429, 500, 503].map(status => [() => Response.json({ error: '暂时拒绝' }, { status }), { status }] as const),
      [() => { throw new TypeError('offline'); }, { kind: 'network' }],
      [() => new Response('bad json', { headers: { 'Content-Type': 'application/json' } }), { kind: 'invalid' }],
      [() => Response.json({}), { kind: 'invalid' }],
      [() => Response.json(other === connections ? { connections: [null] } : { ...snapshot, default: {} }), { kind: 'invalid' }],
      [() => Response.json({ ...catalog, ...snapshot, success: false }), { kind: 'invalid' }],
    ] as const) {
      const calls: string[] = [];
      const fetcher: JsonFetcher = async (path, init) => {
        calls.push(path);
        assert.equal(init.method, 'GET');
        assert.equal(init.redirect, 'error');
        assert.equal(init.mode, 'same-origin');
        if (path !== first) await nextTurn();
        return path === absent ? missing() : reply();
      };
      await assert.rejects(selectionApi(fetcher).sources(), expected);
      assert.deepEqual(calls.sort(), [connections, routing]);
    }
  });

  test('a supported peer and one legacy response can still fall back: ' + absent, async () => {
    for (const legacy of [
      ...[404, 405, 501].map(status => () => new Response('missing', { status })),
      () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html; charset=UTF-8' } }),
    ]) {
      const api = selectionApi(async path => path === absent ? legacy() : valid(path));
      assert.equal(await api.sources(), null);
      await assert.rejects(api.json(absent, 'PUT', {}));
    }
  });
}

test('selection reads distinguish an empty current setup from old and invalid replies', async () => {
  assert.deepEqual(await selectionApi(async path => valid(path)).sources(), { connections: [], routing: snapshot });
  assert.equal(await selectionApi(async () => missing()).sources(), null);
  for (const bad of [new Response(null, { status: 204 }), new Response('bad gateway'), Response.json({ error: '错误' })]) {
    const api = selectionApi(async path => path === routing ? missing() : bad);
    await assert.rejects(api.sources(), { kind: 'invalid' });
  }
});

test('changing the account during the second metadata read prevents fallback and later writes', async () => {
  let owner = 'first';
  const calls: string[] = [];
  const bound = accountRequest(owner, new AbortController().signal, async input => {
    calls.push(String(input));
    if (input === routing) { await nextTurn(); owner = 'second'; }
    return missing();
  }, () => owner);
  const api = selectionApi(bound);
  await assert.rejects(api.sources(), { name: 'AbortError' });
  await assert.rejects(api.json('/api/orbit/preferences', 'PATCH', {}), { name: 'AbortError' });
  assert.deepEqual(calls.sort(), [connections, routing]);
});

test('a routing PUT must confirm the chosen model and every override, with or without a revision', async () => {
  const target = { connectionId: 'current', modelId: 'chosen' };
  const previous = { ...target, modelId: 'earlier' };
  const overrides = { home: previous };
  for (const revision of [undefined, 'v2']) {
    const body = { default: target, overrides, ...(revision ? { expectedRevision: revision } : {}) };
    for (const [result, accepted] of [
      [{ default: target, overrides }, true],
      [{ default: target, overrides, unavailable: ['experience'] }, false],
      [{}, false],
      [{ success: true }, false],
      [{ default: previous, overrides }, false],
      [{ default: target, overrides: {} }, false],
      [{ default: target, overrides: { home: target } }, false],
      [{ default: target, overrides: { ...overrides, ai_import: previous } }, false],
      [{ default: target, overrides, unavailable: ['default'] }, false],
    ] as const) {
      const calls: string[] = [];
      const api = selectionApi(async (path, init) => {
        assert.equal(path, routing);
        calls.push(init.method!);
        if (init.method === 'GET') return Response.json({ configured: true, default: previous, overrides, revision });
        assert.deepEqual(JSON.parse(String(init.body)), body);
        return Response.json(result);
      });
      const save = api.saveDefault(target, await api.routing());
      if (accepted) await save;
      else await assert.rejects(save, { kind: 'invalid' });
      assert.deepEqual(calls, ['GET', 'PUT']);
    }
  }
});

test('a default change only clears the default block and preserves other blocked features in any order', async () => {
  const target = { connectionId: 'current', modelId: 'chosen' };
  const before = { ...snapshot, configured: true, unavailable: ['default', 'experience', 'home'] };
  for (const [unavailable, accepted] of [
    [['home', 'experience'], true], [['experience', 'home'], true],
    [['home', 'home'], false], [['home', 'ai_import'], false], [['home'], false],
    [before.unavailable, false], [undefined, false], [null, false], [[null], false], [['home', ' '], false],
  ] as const) {
    const api = selectionApi(async (_, init) => Response.json(init.method === 'GET'
      ? before : { default: target, overrides: {}, unavailable }));
    const save = api.saveDefault(target, await api.routing());
    if (accepted) await save;
    else await assert.rejects(save, { kind: 'invalid' });
  }
  for (const bad of [
    { unavailable: ['home', 'home'] }, { unavailable: [''] }, { unavailable: [null] },
    { default: target }, { overrides: { home: target } },
  ]) {
    const api = selectionApi(async () => Response.json({ ...before, ...bad }));
    await assert.rejects(api.routing(), { kind: 'invalid' });
  }
});

test('legacy preferences require explicit acknowledgement and never retry by themselves', async () => {
  const value = { provider: 'workbuddy' as const, models: { workbuddy: 'sample' } };
  for (const success of [true, undefined, false, 'yes']) {
    const calls: string[] = [];
    const api = selectionApi(async (path, init) => {
      calls.push(init.method + ' ' + path);
      if (path.endsWith('/providers')) return Response.json({ providers: [{ id: 'workbuddy', connected: true }] });
      if (init.method === 'GET') return Response.json({ aiSelection: value });
      assert.deepEqual(JSON.parse(String(init.body)), { aiSelection: value });
      return Response.json({ success });
    });
    assert.deepEqual((await api.legacy()).saved, value);
    if (success === true) await api.saveLegacy(value);
    else await assert.rejects(api.saveLegacy(value), { kind: 'invalid' });
    assert.deepEqual(calls, ['GET /api/orbit/providers', 'GET /api/orbit/preferences', 'PATCH /api/orbit/preferences']);
  }
});

test('feature routing only accepts a complete acknowledgement of the revised selection', async () => {
  const home = { connectionId: 'workbuddy', modelId: 'existing' };
  const chosen = { connectionId: 'workbuddy', modelId: 'new' };
  const overrides = { home, ai_import: chosen };
  const expected = { default: null, overrides, unavailable: ['experience', 'default'] };
  const start = { ...snapshot, configured: true, overrides: { home }, unavailable: ['default', 'experience', 'ai_import'] };
  for (const received of [
    { ...expected, default: chosen }, { ...expected, default: undefined },
    { ...expected, overrides: { ai_import: chosen } }, { ...expected, overrides: { home, ai_import: home } },
    { ...expected, overrides: { home, email_import: chosen } }, { ...expected, overrides: { ...overrides, proactive: home } },
    { ...expected, unavailable: ['default'] }, { ...expected, unavailable: ['default', 'ai_import'] },
    { ...expected, unavailable: ['default', 'default'] }, { ...expected, success: false }, {}, { error: '保存失败' },
  ]) {
    let writes = 0;
    const api = selectionApi(async (path, init) => {
      assert.equal(path, routing);
      if (init.method === 'GET') return Response.json(start);
      assert.equal(init.method, 'PUT');
      assert.deepEqual(JSON.parse(String(init.body)), { default: null, overrides, expectedRevision: snapshot.revision });
      writes++;
      return Response.json(received);
    });
    await assert.rejects(api.saveFeature('ai_import', chosen, await api.routing()), { kind: 'invalid' });
    assert.equal(writes, 1);
  }
  const api = selectionApi(async (_, init) => Response.json(init.method === 'GET' ? start : expected));
  assert.deepEqual(await api.saveFeature('ai_import', chosen, await api.routing()), {
    default: null, overrides, unavailable: ['default', 'experience'],
  });
});

test('following the default explicitly unblocks only the requested feature and needs a current revision', async () => {
  const target = { connectionId: 'workbuddy', modelId: 'default' };
  for (const revision of [undefined, 'v2']) for (const blocked of [false, true]) {
    const unavailable = blocked ? ['home', 'experience'] : ['experience'];
    const previous = { configured: true, revision, default: target, unavailable, overrides: blocked ? {} : { home: target } };
    const writes: unknown[] = [];
    const api = selectionApi(async (_, init) => {
      if (init.method === 'GET') return Response.json(previous);
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ default: target, overrides: {}, unavailable: ['experience'] });
    });
    const saving = api.saveFeature('home', null, await api.routing());
    if (blocked && !revision) {
      await assert.rejects(saving, { status: 409 });
      assert.deepEqual(writes, []);
    } else {
      assert.deepEqual(await saving, { default: target, overrides: {}, unavailable: ['experience'] });
      assert.deepEqual(writes, [{ default: target, overrides: {}, ...(revision ? { expectedRevision: revision } : {}),
        ...(blocked ? { followDefault: 'home' } : {}) }]);
    }
  }
});

test('a denied feature write retains the explicit status and never retries', async () => {
  for (const status of [401, 403, 409, 429, 503]) {
    let hits = 0;
    const api = selectionApi(async (path, init) => {
      hits++;
      assert.equal(path, routing);
      if (init.method === 'GET') return Response.json(snapshot);
      return Response.json({ error: '合成拒绝' }, { status });
    });
    const current = await api.routing();
    await assert.rejects(api.saveFeature('experience', { connectionId: 'fixture', modelId: 'new' }, current),
      { status, message: '合成拒绝' });
    assert.equal(hits, 2);
  }
});

test('model capability choices accept the small legacy list without trusting it as a full connection snapshot', async () => {
  const item = { id: 'local', name: 'service', providerType: 'gemini', legacySlot: 'gemini',
    enabled: true, connected: true, builtin: false };
  const api = selectionApi(async path => Response.json(path === connections ? { connections: [item] } : snapshot));
  assert.deepEqual(await api.options(), [item]);
  await assert.rejects(api.connections(), { kind: 'invalid' });
  await assert.rejects(api.sources(), { kind: 'invalid' });
  for (const list of [null, [null], [item, item], [{ ...item, enabled: 1 }], [{ ...item, legacySlot: 'openai' }]]) {
    await assert.rejects(selectionApi(async () => Response.json({ connections: list })).options(), { kind: 'invalid' });
  }
});

test('only an explicit verification confirms a capability for this request', async () => {
  for (const [receipt, success] of [
    [{ verified: false }, false], [{ verified: true, error: 'failed' }, false],
    [{ verified: true, success: false }, false], [{ verified: 'yes' }, false], [{}, false], [{ verified: true }, true],
  ] as const) {
    const calls: unknown[] = [];
    const api = selectionApi(async (path, init) => {
      assert.equal(path, '/api/orbit/providers/probe');
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      calls.push(JSON.parse(String(init.body)));
      return Response.json(receipt);
    });
    const checking = api.probe('connection', 'chosen', 'tools');
    if (success) await checking;
    else await assert.rejects(checking, { kind: 'invalid' });
    assert.deepEqual(calls, [{ connectionId: 'connection', model: 'chosen', capability: 'tools' }]);
  }
});

test('a connection change invalidates an in-flight model catalogue and a completed verification', async () => {
  let token = 'one';
  const call = (controller?: AbortController) => selectionApi(accountRequest(token, new AbortController().signal, async () => {
    const res = Response.json({ models: [{ id: 'sample' }], verified: true });
    const read = res.json.bind(res);
    res.json = async () => {
      const result = await read();
      if (controller) controller.abort();
      else token = 'other';
      return result;
    };
    return res;
  }, () => token));
  const owner = new AbortController();
  await assert.rejects(call(owner).catalog('/api/models', owner.signal), { name: 'AbortError' });
  await assert.rejects(call().probe('connection', 'chosen', 'images'), { name: 'AbortError' });
});

test('a missing endpoint must not hide a configured route, blocked slot or custom connection', async () => {
  const custom = { id: 'custom', providerType: 'gemini', name: 'new', enabled: true, connected: true,
    builtin: false, defaultModel: '', baseUrl: '', modelCount: 0, configuredModels: [] };
  for (const [available, result] of [
    [routing, { ...snapshot, configured: true }],
    [routing, { ...snapshot, unavailable: ['default'] }],
    [connections, { connections: [custom] }],
  ] as const) {
    const calls: string[] = [];
    const api = selectionApi(async (path, init) => {
      calls.push(init.method!);
      return path === available ? Response.json(result) : missing();
    });
    await assert.rejects(api.sources(), { status: 409 });
    assert.deepEqual(calls, ['GET', 'GET']);
  }
});

test('a pending legacy default is prepared only against the current service and remembered choices', async () => {
  for (const state of ['old', 'upgraded', 'disconnected', 'removed', 'fault']) {
    const writes: unknown[] = [];
    const api = selectionApi(async (path, init) => {
      if (path === connections || path === routing) {
        if (state === 'fault' && path === routing) return new Response(null, { status: 503 });
        return state === 'upgraded' ? valid(path) : missing();
      }
      if (path.endsWith('/providers')) return Response.json({
        providers: state === 'removed' ? [] : [{ id: 'workbuddy', connected: state !== 'disconnected' }],
      });
      assert.equal(path, '/api/orbit/preferences');
      if (init.method === 'GET') return Response.json({ aiSelection: {
        provider: 'gemini', models: { gemini: 'latest', workbuddy: 'old' },
      } });
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ success: true });
    });
    const pending = api.prepareLegacyDefault({ connectionId: 'workbuddy', modelId: 'choice' });
    if (state === 'old') {
      await api.saveLegacy(await pending);
      assert.deepEqual(writes, [{ aiSelection: { provider: 'workbuddy', models: { gemini: 'latest', workbuddy: 'choice' } } }]);
    } else {
      await assert.rejects(pending, { status: state === 'fault' ? 503 : 409 });
      assert.deepEqual(writes, []);
    }
  }
});

test('a missing preference is not proof that the user cleared all remembered models', async () => {
  const chosen = { provider: 'workbuddy', models: { workbuddy: 'first', gemini: 'remembered' } };
  for (const latest of [{}, { success: true }, { aiSelection: null }]) {
    let reads = 0;
    const writes: unknown[] = [];
    const api = selectionApi(async (path, init) => {
      if (path === connections || path === routing) return missing();
      if (path.endsWith('/providers')) return Response.json({ providers: [{ id: 'workbuddy', connected: true }] });
      if (init.method === 'GET') return Response.json(reads++ ? latest : { aiSelection: chosen });
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ success: true });
    });
    assert.deepEqual((await api.legacy()).saved, chosen);
    const save = async () => api.saveLegacy(await api.prepareLegacyDefault({ connectionId: 'workbuddy', modelId: 'second' }));
    if ('aiSelection' in latest) {
      await save();
      assert.deepEqual(writes, [{ aiSelection: { provider: 'workbuddy', models: { workbuddy: 'second' } } }]);
    } else {
      await assert.rejects(save, { kind: 'invalid' });
      assert.deepEqual(writes, []);
    }
  }
});

test('only a home override can be the projection of an older route', async () => {
  const choice = { connectionId: 'workbuddy', modelId: 'first' };
  for (const feature of ['home', 'ai_import', 'other']) {
    const writes: unknown[] = [];
    const api = selectionApi(async (path, init) => {
      if (path === connections) return missing();
      if (path === routing) return Response.json({ ...snapshot, overrides: { [feature]: choice } });
      if (path.endsWith('/providers')) return Response.json({ providers: [{ id: 'workbuddy', connected: true }] });
      if (init.method === 'GET') return Response.json({ aiSelection: null });
      writes.push(path);
      return Response.json({ success: true });
    });
    const save = async () => api.saveLegacy(await api.prepareLegacyDefault(choice));
    if (feature === 'home') {
      await save();
      assert.deepEqual(writes, ['/api/orbit/preferences']);
    } else {
      await assert.rejects(save, { status: 409 });
      assert.deepEqual(writes, []);
    }
  }
});

test('setup requires a matching PUT receipt before checking mode, revision and the complete readback', async () => {
  const target = { connectionId: 'chatgpt', modelId: 'gpt-6-luna' };
  const home = { connectionId: 'legacy', modelId: 'home' };
  const expected = { default: target, overrides: { home }, configured: true, unavailable: ['experience' as const] };
  const saved = { default: target, overrides: { home }, unavailable: ['experience'] };
  const actual = { ...expected, revision: 'accepted' };
  const once = async (receipt: object, readback: object, put = 200, get = 200) => {
    const calls: string[] = [];
    const api = selectionApi(async (path, init) => {
      assert.equal(path, routing);
      calls.push(init.method!);
      if (init.method === 'PUT') {
        assert.deepEqual(JSON.parse(String(init.body)), { default: target, overrides: { home }, expectedRevision: 'before' });
        return Response.json(receipt, { status: put });
      }
      return Response.json(readback, { status: get });
    });
    const operation = api.saveSetup(expected, 'before');
    return { calls, operation };
  };
  for (const bad of [{}, { ...saved, success: false }, { ...saved, success: 1 }, { ...saved, error: '未确认' },
    { ...saved, configured: false }, { ...saved, overrides: {} },
    { ...saved, overrides: { home, email_import: target } }, { ...saved, unavailable: [] }]) {
    const { calls, operation } = await once(bad, actual);
    await assert.rejects(operation);
    assert.deepEqual(calls, ['PUT']);
  }
  for (const status of [202, 206]) {
    const bad = await once(saved, actual, status);
    await assert.rejects(bad.operation);
    assert.deepEqual(bad.calls, ['PUT']);
    const partial = await once(saved, actual, 200, status);
    await assert.rejects(partial.operation);
    assert.deepEqual(partial.calls, ['PUT', 'GET']);
  }
  for (const invalid of [{}, { ...actual, configured: false }, { ...actual, overrides: {} },
    { ...actual, unavailable: ['email_import'] }, { ...actual, revision: undefined }, { ...actual, revision: ' ' }]) {
    const { calls, operation } = await once(saved, invalid);
    await assert.rejects(operation);
    assert.deepEqual(calls, ['PUT', 'GET']);
  }
  const issued = await once({ ...saved, revision: 'other' }, actual);
  await assert.rejects(issued.operation);
  assert.deepEqual(issued.calls, ['PUT', 'GET']);
  const confirmed = await once(saved, actual);
  assert.equal(await confirmed.operation, 'accepted');
  assert.deepEqual(confirmed.calls, ['PUT', 'GET']);
});

test('setup only offers a reversible automatic snapshot and preserves unavailable slots', async () => {
  const { recommendedRouting } = await import('../src/utils/ai-selection.js');
  const home = { connectionId: 'workbuddy', modelId: 'home' };
  const prior = { ...snapshot, overrides: { home } };
  const read = (reply: object) => selectionApi(async () => Response.json(reply)).setupSnapshot();
  assert.deepEqual(await read(prior), prior);
  for (const input of [{ ...prior, revision: '' }, { ...prior, revision: undefined },
    { ...prior, unavailable: ['experience'] }, { ...prior, overrides: { home, ai_import: home } }]) {
    await assert.rejects(read(input));
  }
  const current = { connectionId: 'workbuddy', modelId: 'chat' };
  const result = recommendedRouting({ ...prior, default: current }, 'gpt-6-luna', ['experience']);
  assert.deepEqual(result.overrides.home, home);
  assert.deepEqual(result.overrides.proactive, current);
  assert.equal(result.overrides.experience, undefined);
  assert.deepEqual(prior.overrides, { home });
});

test('only a verified setup receipt offers read-only rechecks, tied to that result', async () => {
  const next = { ...snapshot, configured: true };
  const saved = { default: null, overrides: {}, revision: 'applied' };
  for (const drift of [false, true]) {
    const calls: string[] = [];
    const api = selectionApi(async (path, init) => {
      assert.equal(path, routing);
      calls.push(init.method!);
      if (init.method === 'PUT') return Response.json(saved);
      if (calls.length === 2) throw new TypeError('offline');
      if (calls.length === 3) return Response.json({}, { status: 503 });
      return Response.json({ ...next, revision: drift ? 'other' : 'applied' });
    });
    const first = await api.saveSetup(next, 'before').catch((cause: unknown) => cause);
    assert.ok(first instanceof SetupReadPending);
    const second = await first.verify().catch((cause: unknown) => cause);
    assert.ok(second instanceof SetupReadPending);
    if (drift) await assert.rejects(second.verify(), e => !(e instanceof SetupReadPending));
    else assert.equal(await second.verify(), 'applied');
    assert.deepEqual(calls, ['PUT', 'GET', 'GET', 'GET']);
  }
  for (const failure of [503, 409, 200]) {
    const calls: string[] = [];
    const api = selectionApi(async (_path, init) => {
      calls.push(init.method!);
      return Response.json({ ...saved, success: false }, { status: failure });
    });
    await assert.rejects(api.saveSetup(next, 'before'), e => !(e instanceof SetupReadPending));
    assert.deepEqual(calls, ['PUT']);
  }
});

test('automatic setup undo uses a separate request shape and checks the previous revision', async () => {
  for (const revision of ['before', 'different']) {
    const api = selectionApi(async (path, init) => {
      assert.equal(path, routing);
      if (init.method === 'PUT') {
        assert.deepEqual(JSON.parse(String(init.body)), { expectedRevision: 'after',
          undoSetup: { revision: 'before', default: null, overrides: {} } });
        return Response.json({ default: null, overrides: {} });
      }
      return Response.json({ ...snapshot, revision });
    });
    const undo = api.saveSetup({ ...snapshot, revision: 'before' }, 'after');
    if (revision === 'before') assert.equal(await undo, revision);
    else await assert.rejects(undo);
  }
});
