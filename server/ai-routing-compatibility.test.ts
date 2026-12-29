import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-routing-');
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = root;
const db = await import('./db.js');
const orbit = await import('./orbit-store.js');
const { queryOne, run } = await import('./database/connection.js');
const { saveAiConnection, legacyConnectionId } = await import('./ai-connection-store.js');
const { setByokAddressResolverForTests } = await import('./ai-byok-transport.js');
const { saveSecret } = await import('./orbit-credential-vault.js');
const { createAuth } = await import('./auth.js');
const { createAiRouter } = await import('./routes/ai.js');
const { createAiProvidersRouter } = await import('./routes/ai-providers.js');
const { createHomeRouter } = await import('./routes/home.js');
const { createSettingsRouter } = await import('./routes/settings.js');
const { getAiRouting } = await import('./ai-service.js');
await db.initDb();
setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]);
const secret = randomUUID();
const auth = createAuth({ secret, isProduction: false, getUserById: db.getUserById });
const app = express();
app.use(express.json(), createAiProvidersRouter(auth), createAiRouter(auth), createHomeRouter(auth),
  createSettingsRouter({ authenticate: auth.authenticate, JWT_SECRET: secret }));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => {
  server.close();
  setByokAddressResolverForTests(undefined);
});
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = 'http://127.0.0.1:' + address.port;
const routing = '/api/orbit/ai-routing', preferences = '/api/orbit/preferences', home = '/api/home/preferences';
async function call(uid: string, route: string, method = 'GET', body?: unknown) {
  // Synchronous reopens and durability probes can outlive an idle socket.
  // Each fixture request owns its connection and is never retried.
  const response = await fetch(base + route, {
    method, headers: { Connection: 'close', Authorization: 'Bearer ' + auth.signUserToken(db.getUserById(uid)!), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: JSON.parse(text) };
}
function user(key?: string) {
  const id = randomUUID(), now = new Date().toISOString();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: now, updated_at: now });
  if (key) db.upsertUserApiKey({ id: randomUUID(), user_id: id, api_key: key, base_url: null, created_at: now, updated_at: now });
  return id;
}
const slot = 'openai_compatible';
const config = (apiKey: string = randomUUID()) => ({ apiKey, providerType: slot, name: 'synthetic',
  models: ['model'], baseUrl: 'https://example.invalid/v1', defaultModel: 'model' });
const target = (connectionId: string, modelId = 'model') => ({ connectionId, modelId });
const legacy = { provider: slot, models: { [slot]: 'model', workbuddy: 'remembered' } } as const;
const work = { provider: 'workbuddy' as const, models: { workbuddy: 'work' } };
const settings = { enabled: true, useContext: false, selection: null };
const readRow = (uid: string) => queryOne<{ ai_selection: string | null; ai_routing: string | null; home: string | null }>(
  'SELECT ai_selection,ai_routing,home FROM orbit_preferences WHERE user_id=?', [uid]);

test('downgrade inspection is read-only and rejects masked or divergent projections without identifiers', async () => {
  const { inspectAiRoutingRollback } = await import('./ai-routing-rollback.js');
  const uid = user(randomUUID());
  seedOld(uid, obsolete, legacy);
  const unmodified = readRow(uid);
  const blocked = inspectAiRoutingRollback();
  assert.equal(blocked.compatible, false);
  assert.equal(blocked.unavailable, 1);
  assert.ok(!JSON.stringify(blocked).includes(uid));
  assert.deepEqual(readRow(uid), unmodified);
  orbit.setAiSelection(uid, work);
  assert.equal(inspectAiRoutingRollback().compatible, true);
  const current = readRow(uid);
  run('UPDATE orbit_preferences SET ai_selection=? WHERE user_id=?', [JSON.stringify(legacy), uid]);
  assert.equal(inspectAiRoutingRollback().inconsistent, 1);
  assert.equal(inspectAiRoutingRollback().compatible, false);
  run('UPDATE orbit_preferences SET ai_selection=? WHERE user_id=?', [current!.ai_selection, uid]);
  assert.equal(inspectAiRoutingRollback().compatible, true);
  const key = randomUUID(), parser = user(key);
  db.updateUserPreferredModel(parser, key);
  const report = inspectAiRoutingRollback();
  assert.equal(report.compatible, false);
  assert.equal(report.unsafeParser, 1);
  assert.ok(!JSON.stringify(report).includes(key));
  assert.equal(db.getUserPreferredModel(parser, ''), key);
  db.updateUserPreferredModel(parser, 'restored');
  run('UPDATE orbit_preferences SET home=? WHERE user_id=?', ['{', uid]);
  assert.equal(inspectAiRoutingRollback().unreadable, 1);
  run('UPDATE orbit_preferences SET home=? WHERE user_id=?', [current!.home, uid]);
  assert.equal(inspectAiRoutingRollback().compatible, true);
});

test('custom targets and explicit clears cannot masquerade as an older slot with the same model', async () => {
  const id = user();
  const old = await saveAiConnection(id, config(), undefined, slot);
  const modern = await saveAiConnection(id, config());
  const choose = (value: ReturnType<typeof target> | null) => call(id, routing, 'PUT', { default: value, overrides: {} });
  assert.equal((await call(id, preferences, 'PATCH', { aiSelection: legacy })).status, 200);
  assert.equal((await call(id, home, 'PUT', { ...settings, selection: legacy })).status, 200);
  assert.equal((await choose(target(modern.id))).status, 200);
  assert.equal((await call(id, preferences)).body.aiSelection, null);
  assert.deepEqual((await call(id, home)).body, settings);
  assert.equal(readRow(id)?.ai_selection, null);
  assert.equal(JSON.parse(readRow(id)!.home!).selection, null);
  assert.equal((await call(id, home, 'PUT', { ...settings, useContext: true })).status, 200);
  assert.deepEqual(getAiRouting(id), { default: target(modern.id), overrides: {} });
  assert.equal((await choose(target(old.id))).status, 200);
  assert.equal(orbit.getAiSelection(id)?.provider, slot);
  assert.equal(orbit.getHomePreferences(id).selection?.provider, slot);
  assert.equal((await choose(null)).status, 200);
  await db.initDb();
  assert.equal((await call(id, routing)).body.configured, true);
  assert.equal(orbit.getAiSelection(id), null);
  assert.deepEqual(orbit.getHomePreferences(id), { ...settings, useContext: true });
});

test('modern revisions bind owner and all overrides, stale tabs cannot erase another client’s choice', async () => {
  const id = user(), other = user();
  const connection = await saveAiConnection(id, config());
  const prior = (await call(id, routing)).body;
  const empty = { default: null, overrides: {} };
  const next = { ...empty, overrides: { proactive: target(connection.id) } };
  assert.equal((await call(id, routing, 'PUT', { ...next, expectedRevision: prior.revision })).status, 200);
  for (const change of [prior, { ...empty, expectedRevision: prior.revision },
    { ...empty, expectedRevision: (await call(other, routing)).body.revision }]) {
    assert.equal((await call(id, routing, 'PUT', change)).status, 409);
    assert.deepEqual(getAiRouting(id), next);
  }
  assert.equal((await call(other, routing, 'PUT', next)).status, 404);
  const current = (await call(id, routing)).body;
  await db.initDb();
  assert.equal((await call(id, routing)).body.revision, current.revision);
  assert.equal((await call(id, routing, 'PUT', { ...empty, expectedRevision: current.revision })).status, 200);
  assert.deepEqual(getAiRouting(id), empty);
});

test('legacy inputs are validated together, including inactive IDs and the independent default parser', async () => {
  const key = randomUUID(), id = user(key), own = randomUUID(), old = randomUUID(), oauth = randomUUID();
  await saveAiConnection(id, config(own));
  saveSecret('byok-gemini', id, { ...config(), key: old, version: randomUUID() });
  saveSecret('chatgpt', id, { refresh_token: oauth });
  const snapshot = readRow(id);
  for (const value of [key, own, old, oauth, 'invalid model']) {
    const inactive = { ...work, models: { ...work.models, openai: value } };
    const active = { ...work, models: { workbuddy: value } };
    for (const [path, method, body] of [
      [preferences, 'PATCH', { aiSelection: active, autoKnowledge: true, proactiveEnabled: true }],
      [preferences, 'PATCH', { aiSelection: inactive, autoKnowledge: true }],
      [home, 'PUT', { ...settings, selection: inactive }],
      ['/api/schedule-model', 'POST', { model: value }],
      [routing, 'PUT', { default: target('workbuddy', value), overrides: {} }],
    ] as const) {
      const result = await call(id, path, method, body);
      assert.equal(result.status, 400);
      assert.ok(!JSON.stringify(result.body).includes(value));
      assert.deepEqual(readRow(id), snapshot);
      assert.equal(orbit.getAiPreference(id), false);
    }
  }
  const unsupported = { provider: 'anthropic', models: { anthropic: 'model' } };
  assert.equal((await call(id, preferences, 'PATCH', { aiSelection: unsupported })).status, 400);
  assert.equal((await call(id, home, 'PUT', { ...settings, selection: unsupported })).status, 400);
  assert.deepEqual(readRow(id), snapshot);
  assert.equal((await call(id, '/api/schedule-model', 'POST', { model: 'new-parser' })).status, 200);
  assert.equal(getAiRouting(id).default, null);
  assert.ok(!JSON.stringify(orbit.exportOrbit(id)).includes(key));
});

test('legacy writes update one target only, preserve inactive models and inherit Home without pinning it', async () => {
  const id = user(randomUUID());
  const connection = await saveAiConnection(id, config(), undefined, slot);
  const overrides = { experience: target(connection.id) };
  const patch = (aiSelection: unknown) => call(id, preferences, 'PATCH', { aiSelection });
  assert.equal((await call(id, routing, 'PUT', { default: target('workbuddy','first'), overrides })).status, 200);
  assert.equal((await patch(legacy)).status, 200);
  const current = (await call(id, home)).body;
  assert.equal(current.selection.provider, slot);
  assert.equal((await call(id, home, 'PUT', { ...current, enabled: true })).status, 200);
  assert.deepEqual(getAiRouting(id), { default: target(connection.id), overrides });
  assert.deepEqual(orbit.getAiSelection(id), legacy);
  assert.equal((await call(id, home, 'PUT', { ...settings, selection: work })).status, 200);
  assert.deepEqual(getAiRouting(id).overrides, { ...overrides, home: target('workbuddy','work') });
  assert.equal((await call(id, home, 'PUT', settings)).status, 200);
  assert.deepEqual(getAiRouting(id).overrides, overrides);
  assert.equal((await patch(work)).status, 200);
  assert.equal(orbit.getHomePreferences(id).selection?.provider, 'workbuddy');
  assert.equal(orbit.getHomePreferences(id).enabled, true);
});

test('mixed preferences and both projections have one commit and roll back together after an I/O failure', async t => {
  const uid = user(randomUUID());
  const initial = { default: target('workbuddy', 'before'), overrides: {} };
  assert.equal((await call(uid, routing, 'PUT', initial)).status, 200);
  const before = readRow(uid);
  const rename = fs.renameSync;
  let reject = true, writes = 0;
  const hook = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === path.join(root, 'chat.db')) {
      writes++;
      if (reject) {
        reject = false;
        throw new Error('synthetic write refusal');
      }
    }
    return rename(from, to);
  });
  const change = () => call(uid, preferences, 'PATCH', { autoKnowledge: true, proactiveEnabled: true,
    statisticsFilters: { taskType: 'todo', reportSource: 'cloud' }, aiSelection: work });
  const response = await change();
  assert.ok(response.status >= 400);
  assert.equal(reject, false);
  await db.initDb();
  assert.deepEqual(readRow(uid), before);
  assert.equal(orbit.getAiPreference(uid), false);
  assert.equal((await call(uid, preferences)).body.proactiveEnabled, false);
  writes = 0;
  assert.equal((await change()).status, 200);
  assert.equal(writes, 1);
  writes = 0;
  assert.equal((await call(uid, routing, 'PUT', initial)).status, 200);
  assert.equal(writes, 1);
  hook.mock.restore();
  await db.initDb();
  assert.equal(orbit.getAiSelection(uid)?.models.workbuddy, 'before');
  assert.equal(orbit.getHomePreferences(uid).selection?.models.workbuddy, 'before');
  assert.equal((await call(uid, preferences)).body.proactiveEnabled, true);
});

test('a legacy-only row projects until the first change; delete clears active references even if file cleanup is interrupted', async t => {
  const uid = user();
  const connection = await saveAiConnection(uid, config(), undefined, slot);
  const oldHome = { ...settings, selection: legacy };
  run('INSERT INTO orbit_preferences(user_id,ai_selection,home) VALUES (?,?,?)',
    [uid, JSON.stringify(legacy), JSON.stringify(oldHome)]);
  const projected = (await call(uid, routing)).body;
  assert.equal(projected.configured, false);
  assert.deepEqual(projected.default, target(legacyConnectionId(uid, slot)));
  assert.deepEqual(projected.overrides.home, projected.default);
  const unlink = fs.unlinkSync;
  let pending = true;
  t.mock.method(fs, 'unlinkSync', (file: fs.PathLike) => {
    if (pending && String(file).endsWith('.enc')) {
      pending = false;
      throw new Error('synthetic file failure');
    }
    return unlink(file);
  });
  assert.equal((await call(uid, '/api/orbit/ai-connections/' + connection.id, 'DELETE')).status, 503);
  assert.equal(pending, false);
  await db.initDb();
  assert.deepEqual(getAiRouting(uid), { default: null, overrides: {} });
  assert.equal(readRow(uid)?.ai_selection, null);
  assert.deepEqual(JSON.parse(readRow(uid)!.home!), settings);
  assert.equal(orbit.getAiSelection(uid), null);
  assert.deepEqual(orbit.getHomePreferences(uid), settings);
  assert.equal((await call(uid, '/api/orbit/ai-connections')).body.connections.some((c: { id: string }) => c.id === connection.id), false);
});

test('account restore changes effective preferences without copying private connections or losing unrelated overrides', async () => {
  const source = user(randomUUID()), dest = user(randomUUID());
  const local = await saveAiConnection(dest, config());
  const overrides = { experience: target(local.id) };
  const set = async (uid: string, value: unknown) => assert.equal((await call(uid, routing, 'PUT', value)).status, 200);
  await set(dest, { default: target(local.id), overrides: { ...overrides, home: target(local.id) } });
  assert.equal((await call(source, preferences, 'PATCH', { aiSelection: legacy })).status, 200);
  const backup = orbit.exportOrbit(source);
  orbit.restoreOrbit(dest, backup, 'merge', true);
  assert.deepEqual(getAiRouting(dest), { default: target(legacyConnectionId(dest, slot)), overrides: { ...overrides, home: target(local.id) } });
  assert.notEqual(getAiRouting(dest).default?.connectionId, legacyConnectionId(source, slot));
  const bare = { conversations: [], messages: [], autoKnowledge: false };
  orbit.restoreOrbit(dest, bare, 'merge');
  assert.deepEqual(orbit.getAiSelection(dest), legacy);
  orbit.restoreOrbit(dest, bare, 'replace');
  assert.equal(orbit.getAiSelection(dest), null);
  assert.deepEqual(getAiRouting(dest), { default: null, overrides });
  const custom = await saveAiConnection(source, config());
  await set(source, { default: target(custom.id), overrides: {} });
  const exported = orbit.exportOrbit(source);
  assert.equal(exported.aiSelection, null);
  assert.equal(JSON.stringify(exported).includes(custom.id), false);
});

test('a stale Home preference edit cannot override a concurrent model change', async () => {
  const uid = user(randomUUID());
  const prior = await call(uid, home);
  assert.equal((await call(uid, routing, 'PUT', { default: target('workbuddy'), overrides: {} })).status, 200);
  const result = await call(uid, home, 'PUT', { ...prior.body, enabled: true,
    expectedRevision: prior.headers.get('X-Orbit-Home-Revision') });
  assert.equal(result.status, 409);
  assert.equal(orbit.getHomePreferences(uid).enabled, false);
  assert.equal(orbit.getHomePreferences(uid).selection?.provider, 'workbuddy');
});

test('saving only Home switches preserves its override, deleting an unused legacy slot does not set a default', async () => {
  const uid = user(randomUUID());
  const unused = await saveAiConnection(uid, config(), undefined, slot);
  assert.equal((await call(uid, routing)).body.configured, false);
  assert.equal((await call(uid, '/api/orbit/ai-connections/' + unused.id, 'DELETE')).status, 200);
  assert.equal((await call(uid, routing)).body.configured, false);
  const chosen = { default: null, overrides: { home: target('workbuddy', 'chosen') } };
  assert.equal((await call(uid, routing, 'PUT', chosen)).status, 200);
  assert.equal((await call(uid, home, 'PUT', { enabled: true, useContext: true })).status, 200);
  assert.deepEqual(getAiRouting(uid), chosen);
});

test('an old default parser containing an active key is not returned or copied to a different provider', async () => {
  const key = randomUUID(), uid = user(key);
  db.updateUserPreferredModel(uid, key);
  const response = await call(uid, '/api/schedule-model');
  assert.ok(!JSON.stringify(response.body).includes(key));
  assert.ok(response.status >= 400);
  const list = await call(uid, '/api/orbit/ai-connections');
  assert.ok(!JSON.stringify(list.body).includes(key));
  assert.equal(list.status, 200);
  const connection = await saveAiConnection(uid, config());
  const { resolveAiTarget } = await import('./ai-service.js');
  assert.throws(() => resolveAiTarget(uid, 'chat', target(connection.id, key)), /凭据/);
  assert.equal((await call(uid, '/api/schedule-model', 'POST', { model: 'valid-model' })).status, 200);
  assert.equal((await call(uid, '/api/schedule-model')).body.model, 'valid-model');
});

test('a superseded legacy secret is never exposed as a literal address after several modern rotations', async () => {
  const uid = user(), key = randomUUID() + '%20tail';
  const initial = config();
  saveSecret('byok-' + slot, uid, { ...initial, key, version: randomUUID() });
  const id = legacyConnectionId(uid, slot);
  for (let i = 0; i < 3; i++) await saveAiConnection(uid, config(), id);
  run('UPDATE ai_connections SET base_url=? WHERE user_id=? AND id=?', [initial.baseUrl + '/' + key, uid, id]);
  const response = await call(uid, '/api/orbit/byok/' + slot);
  assert.ok(!JSON.stringify(response.body).includes(key));
  assert.equal(response.body.connected, false);
  const current = await saveAiConnection(uid, config(), id);
  assert.ok(current.connected);
});

test('an obsolete legacy provider without a connection cannot silently dispatch and can be explicitly replaced', async () => {
  const uid = user(randomUUID());
  const { pickAiTarget } = await import('./ai-service.js');
  for (const invalid of [{ provider: 'anthropic', models: { anthropic: 'model' } },
    { provider: 'workbuddy', models: { workbuddy: 'bad model' } }]) {
    run('INSERT INTO orbit_preferences (user_id,ai_selection) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET ai_selection=excluded.ai_selection,ai_routing=NULL',
      [uid, JSON.stringify(invalid)]);
    assert.throws(() => pickAiTarget(uid, 'chat'));
    const view = await call(uid, routing);
    assert.equal(view.status, 200);
    assert.equal(view.body.configured, true);
    assert.equal(view.body.default, null);
    const intended = { default: target('workbuddy', 'repaired'), overrides: {} };
    assert.equal((await call(uid, routing, 'PUT', { ...intended, expectedRevision: view.body.revision })).status, 200);
    assert.deepEqual(pickAiTarget(uid, 'chat'), intended.default);
  }
});

test('standalone writes reject failed publication without changing live or reopened projections and can retry', async t => {
  const uid = user(randomUUID());
  const original = target('workbuddy', 'before');
  assert.equal((await call(uid, routing, 'PUT', { default: original, overrides: {} })).status, 200);
  const rename = fs.renameSync;
  let fail = false, changes = 0;
  const hook = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === path.join(root, 'chat.db')) {
      changes++;
      if (fail) {
        fail = false;
        throw new Error('synthetic storage failure');
      }
    }
    return rename(from, to);
  });
  for (const [endpoint, payload] of [
    [routing, { default: target('workbuddy', 'after'), overrides: {} }],
    [home, { ...settings, selection: work }],
  ] as const) {
    const snapshot = readRow(uid);
    const change = () => call(uid, endpoint, 'PUT', payload);
    fail = true;
    assert.ok((await change()).status >= 400);
    assert.equal(fail, false);
    assert.deepEqual(readRow(uid), snapshot);
    await db.initDb();
    assert.deepEqual(readRow(uid), snapshot);
    changes = 0;
    assert.equal((await change()).status, 200);
    assert.equal(changes, 1);
  }
  hook.mock.restore();
  await db.initDb();
  assert.deepEqual(getAiRouting(uid), {
    default: target('workbuddy', 'after'), overrides: { home: target('workbuddy', 'work') },
  });
});

const obsolete = { provider: 'anthropic' as const, models: { anthropic: 'prior' } };
const spaced = { ...work, models: { workbuddy: 'bad model' } };
function seedOld(uid: string, chat: unknown, selection: unknown, modern?: unknown) {
  run(`INSERT INTO orbit_preferences(user_id,ai_selection,home,ai_routing) VALUES (?,?,?,?)`,
    [uid, JSON.stringify(chat), JSON.stringify({ ...settings, selection }), modern ? JSON.stringify(modern) : null]);
}

test('a blocked Home projection always uses explicit setup and stays blocked through undo', async () => {
  const uid = user(randomUUID());
  seedOld(uid, work, spaced);
  const before = (await call(uid, routing)).body;
  assert.equal(before.configured, true);
  assert.deepEqual(before.unavailable, ['home']);
  assert.deepEqual(before.default, target('workbuddy', 'work'));
  assert.deepEqual(before.overrides, {});
  const applied = await call(uid, routing, 'PUT', {
    default: target('workbuddy', 'changed'), overrides: {}, expectedRevision: before.revision,
  });
  assert.equal(applied.status, 200);
  assert.deepEqual(applied.body.unavailable, ['home']);
  const current = (await call(uid, routing)).body;
  const undo = { default: before.default, overrides: before.overrides, expectedRevision: current.revision };
  assert.equal((await call(uid, routing, 'PUT', { ...undo, expectedRevision: before.revision })).status, 409);
  assert.deepEqual((await call(uid, routing)).body, current);
  const receipt = await call(uid, routing, 'PUT', undo);
  assert.equal(receipt.status, 200);
  assert.deepEqual(receipt.body.unavailable, ['home']);
  const after = (await call(uid, routing)).body;
  assert.equal(after.configured, true);
  assert.deepEqual(after.default, before.default);
  assert.deepEqual(after.overrides, before.overrides);
  assert.deepEqual(after.unavailable, ['home']);
  assert.ok(after.revision && after.revision !== current.revision);
});

test('setup undo restores a projected default through the ordinary route and keeps newer Home switches', async () => {
  const { storeAiRouting } = await import('./ai-routing-store.js');
  const { recommendedRouting } = await import('../src/utils/ai-selection.js');
  const uid = user(randomUUID());
  seedOld(uid, work, { ...work, models: { workbuddy: 'independent' } });
  const before = (await call(uid, routing)).body;
  assert.equal(before.configured, false);
  assert.deepEqual(before.default, target('workbuddy', 'work'));
  assert.deepEqual(before.overrides, { home: target('workbuddy', 'independent') });
  const applied = recommendedRouting(before, 'gpt-6-luna');
  // Seed the already applied model. All subsequent actions use the HTTP route.
  storeAiRouting(uid, applied);
  const current = (await call(uid, routing)).body;
  const switches = await call(uid, home);
  const updated = { ...switches.body, useContext: true };
  assert.equal((await call(uid, home, 'PUT', {
    ...updated, expectedRevision: switches.headers.get('X-Orbit-Home-Revision'),
  })).status, 200);
  assert.deepEqual((await call(uid, routing)).body, current);
  const result = await call(uid, routing, 'PUT', {
    expectedRevision: current.revision,
    undoSetup: { revision: before.revision, default: before.default, overrides: before.overrides },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { default: before.default, overrides: before.overrides });
  assert.deepEqual((await call(uid, routing)).body, before);
  assert.deepEqual((await call(uid, home)).body, updated);
});

test('historical defaults and Home can be repaired one by one without unblocking the other', async () => {
  const { pickAiTarget } = await import('./ai-service.js');
  for (const first of ['home', 'default']) {
    const uid = user(randomUUID());
    seedOld(uid, obsolete, spaced);
    const prior = await call(uid, home);
    assert.deepEqual(prior.body, settings);
    const toggle = await call(uid, home, 'PUT', { ...prior.body, useContext: true,
      expectedRevision: prior.headers.get('X-Orbit-Home-Revision') });
    assert.equal(toggle.status, 200);
    const other = first === 'home' ? 'default' : 'home';
    assert.deepEqual((await call(uid, routing)).body.unavailable.sort(), ['default', 'home']);
    for (const field of [first, other]) {
      assert.throws(() => pickAiTarget(uid, field === 'home' ? 'home' : 'chat'), /重新选择/);
      const snapshot = (await call(uid, routing)).body;
      if (field === 'home') {
        assert.equal((await call(uid, home, 'PUT', { ...toggle.body, selection: work })).status, 200);
      } else {
        assert.equal((await call(uid, routing, 'PUT', { ...snapshot, default: target('workbuddy', 'chat') })).status, 200);
      }
      await db.initDb();
      assert.deepEqual((await call(uid, routing)).body.unavailable, field === first ? [other] : undefined);
      assert.equal(orbit.getHomePreferences(uid).useContext, true);
    }
    assert.deepEqual(pickAiTarget(uid, 'chat'), target('workbuddy', 'chat'));
    assert.deepEqual(pickAiTarget(uid, 'home'), target('workbuddy', 'work'));
  }
});

test('an unavailable legacy default never prevents revoking Home or updating a switch', async () => {
  const uid = user();
  const connection = await saveAiConnection(uid, config(), undefined, slot);
  seedOld(uid, obsolete, legacy);
  const result = await call(uid, '/api/orbit/ai-connections/' + connection.id, 'DELETE');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.cleared, ['home']);
  assert.equal((await call(uid, home, 'PUT', { enabled: false, useContext: true })).status, 200);
  await db.initDb();
  assert.deepEqual((await call(uid, routing)).body.unavailable, ['default']);
  assert.equal(orbit.getHomePreferences(uid).selection, null);
  assert.equal((await call(uid, preferences, 'PATCH', { aiSelection: work })).status, 200);
  assert.deepEqual(getAiRouting(uid), { default: target('workbuddy','work'), overrides: {} });
});

test('old account payloads can be merged and replaced, then safely exported and restored again', async () => {
  const { pickAiTarget } = await import('./ai-service.js');
  const inactive = { ...work, models: { workbuddy: 'work', gemini: 'old name' } };
  for (const invalid of [obsolete, spaced]) {
    for (const mode of ['merge', 'replace'] as const) {
      const uid = user(randomUUID());
      const data = { conversations: [], messages: [], autoKnowledge: true, aiSelection: invalid,
        homePreferences: { ...settings, selection: inactive } };
      orbit.restoreOrbit(uid, data, mode);
      assert.equal(orbit.getAiPreference(uid), true);
      const exported = orbit.exportOrbit(uid);
      assert.equal(exported.aiSelection, null);
      assert.deepEqual(exported.homePreferences.selection, work);
      assert.ok(!JSON.stringify(exported).includes('old name'));
      assert.throws(() => pickAiTarget(uid, 'chat'), /重新选择/);
      assert.deepEqual(pickAiTarget(uid, 'home'), target('workbuddy', 'work'));
      orbit.setAiSelection(uid, work);
      orbit.restoreOrbit(uid, exported, mode);
      await db.initDb();
      assert.throws(() => pickAiTarget(uid, 'chat'), /重新选择/);
      const dest = user(randomUUID());
      orbit.restoreOrbit(dest, { ...data, homePreferences: { ...settings, selection: invalid } }, mode, true);
      assert.equal(orbit.getHomePreferences(dest).enabled, false);
      assert.deepEqual((await call(dest, routing)).body.unavailable, ['default']);
    }
  }
});

test('inactive legacy values are filtered without writing on read and never return after removal or rotation', async () => {
  for (const rotate of [false, true]) {
    const uid = user(randomUUID()), marker = randomUUID();
    const connection = await saveAiConnection(uid, config(marker), undefined, slot);
    const old = { ...work, models: { ...work.models, gemini: 'prefix-' + marker, openai: 'old name' } };
    seedOld(uid, old, old);
    const before = readRow(uid);
    const check = async () => {
      const chat = await call(uid, preferences), panel = await call(uid, home);
      assert.equal(chat.status, 200);
      assert.equal(panel.status, 200);
      assert.deepEqual(chat.body.aiSelection, work);
      assert.deepEqual(panel.body.selection, work);
      assert.ok(!JSON.stringify(orbit.exportOrbit(uid)).includes(marker));
    };
    await check();
    assert.deepEqual(readRow(uid), before);
    if (rotate) {
      for (let i = 0; i < 3; i++) await saveAiConnection(uid, config(), connection.id);
    } else {
      assert.equal((await call(uid, '/api/orbit/byok/' + slot, 'DELETE')).status, 200);
    }
    await db.initDb();
    await check();
    assert.ok(!JSON.stringify(readRow(uid)).includes(marker));
    assert.equal((await call(uid, home, 'PUT', { ...settings, selection: legacy })).status, 200);
  }
});

test('recognized model mistakes disappear before a personal key or a local login is discarded', async () => {
  const { pickAiTarget } = await import('./ai-service.js');
  for (const mode of ['update', 'delete', 'disconnect']) {
    const marker = randomUUID(), uid = user(mode === 'disconnect' ? undefined : marker);
    if (mode === 'disconnect') {
      db.updateUserRole(uid, 'admin');
      saveSecret('chatgpt', uid, { access_token: marker, status: 'connected' });
    }
    db.updateUserPreferredModel(uid, marker);
    const active = { ...work, models: { workbuddy: marker } };
    seedOld(uid, active, work, { default: target('workbuddy', marker),
      overrides: { home: target('workbuddy', 'work'), proactive: target('chatgpt', marker) } });
    const other = user(randomUUID());
    orbit.setAiSelection(other, active);
    const before = readRow(other);
    if (mode === 'update') {
      const now = new Date().toISOString();
      db.upsertUserApiKey({ id: randomUUID(), user_id: uid, api_key: randomUUID(), base_url: null, created_at: now, updated_at: now });
    } else if (mode === 'delete') {
      assert.equal((await call(uid, '/api/user-api-key', 'DELETE')).status, 200);
    } else {
      const { disconnectChatGPT } = await import('./chatgpt-connection.js');
      await disconnectChatGPT(uid, async () => { throw new Error('no network'); });
    }
    await db.initDb();
    assert.deepEqual(readRow(other), before);
    assert.ok(!JSON.stringify(readRow(uid)).includes(marker));
    assert.equal(db.getUserPreferredModel(uid, 'fallback'), 'fallback');
    assert.deepEqual((await call(uid, routing)).body.unavailable.sort(), ['default', 'proactive']);
    assert.throws(() => pickAiTarget(uid, 'proactive'), /重新选择/);
    assert.throws(() => pickAiTarget(uid, 'chat'), /重新选择/);
    assert.deepEqual(pickAiTarget(uid, 'home'), target('workbuddy', 'work'));
    assert.ok(!JSON.stringify(orbit.exportOrbit(uid)).includes(marker));
  }
});

test('a masked feature follows the default only after an explicit revision-bound choice', async () => {
  const uid = user(randomUUID());
  seedOld(uid, work, obsolete);
  const { pickAiTarget } = await import('./ai-service.js');
  const view = (await call(uid, routing)).body;
  const patch = { default: view.default, overrides: {} };
  assert.equal((await call(uid, routing, 'PUT', patch)).status, 200);
  assert.throws(() => pickAiTarget(uid, 'home'), /重新选择/);
  const current = (await call(uid, routing)).body;
  assert.ok((await call(uid, routing, 'PUT', { ...patch, followDefault: 'home' })).status >= 400);
  assert.ok((await call(uid, routing, 'PUT', { ...current, followDefault: 'default' })).status >= 400);
  assert.throws(() => pickAiTarget(uid, 'home'), /重新选择/);
  assert.equal((await call(uid, routing, 'PUT', { ...current, followDefault: 'home' })).status, 200);
  await db.initDb();
  assert.deepEqual(pickAiTarget(uid, 'home'), target('workbuddy','work'));
  assert.equal((await call(uid, routing, 'PUT', { ...current, followDefault: 'home' })).status, 409);
});

test('retiring an active share cleans only known matches of actual consumers in the same decision', async () => {
  for (const mode of ['revoke', 'rotate', 'remove', 'demote', 'disable']) {
    const key = randomUUID(), admin = user(key), uid = user(), unrelated = user(), personal = user(randomUUID());
    db.updateUserRole(admin, 'admin');
    assert.equal(db.getAdminSharedApiKey()?.user_id, admin);
    db.updateUserAdminApiSharing(uid, 1);
    db.updateUserAdminApiSharing(personal, 1);
    for (const id of [uid, unrelated, personal]) {
      const saved = { ...work, models: { ...work.models, gemini: key } };
      seedOld(id, saved, saved);
      db.updateUserPreferredModel(id, key);
    }
    const own = readRow(uid), others = [readRow(unrelated), readRow(personal)];
    assert.deepEqual(orbit.getAiSelection(uid), work);
    assert.deepEqual(readRow(uid), own);
    if (mode === 'revoke') db.updateUserAdminApiSharing(uid, 0);
    if (mode === 'rotate') db.upsertUserApiKey({ ...db.getUserApiKey(admin)!, api_key: randomUUID() });
    if (mode === 'remove') db.deleteUserApiKey(admin);
    if (mode === 'demote') db.updateUserRole(admin, 'user');
    if (mode === 'disable') db.updateUserDisabled(admin, 1);
    await db.initDb();
    assert.deepEqual([readRow(unrelated), readRow(personal)], others);
    for (const id of [unrelated, personal]) assert.equal(db.getUserPreferredModel(id, ''), key);
    assert.ok(!JSON.stringify(readRow(uid)).includes(key));
    assert.equal(db.getUserPreferredModel(uid, ''), '');
    assert.deepEqual(orbit.getAiSelection(uid), work);
    assert.deepEqual(orbit.getHomePreferences(uid).selection, work);
    assert.ok(!JSON.stringify(orbit.exportOrbit(uid)).includes(key));
    db.updateUserRole(admin, 'user');
  }
});

test('account clearing preserves ordinary parser preferences but cannot retain known model mistakes', async () => {
  const { withPersistenceTransaction } = await import('./persistence.js');
  for (const mistaken of [false, true]) {
    const key = randomUUID(), uid = user(key);
    db.updateUserPreferredModel(uid, mistaken ? 'before-' + key : 'regular');
    withPersistenceTransaction(() => db.clearUserData(uid));
    await db.initDb();
    assert.equal(db.getUserApiKey(uid), undefined);
    assert.equal(db.getUserPreferredModel(uid, ''), mistaken ? '' : 'regular');
  }
});

test('stored model directories cannot retain known values of another connection through rotation or enrollment', async () => {
  for (const before of [false, true]) {
    const marker = randomUUID(), uid = user(before ? marker : undefined);
    const connection = await saveAiConnection(uid, config(), undefined, slot);
    run(`UPDATE ai_connections SET configured_models_json=?,default_model=?,directory_models_json=?
      WHERE user_id=? AND id=?`, [JSON.stringify(['valid', marker]), marker, JSON.stringify([
      ['valid', 'label-' + marker], [marker, 'label'], ['safe', 'title'],
    ]), uid, connection.id]);
    const read = () => queryOne<Record<string, string>>('SELECT * FROM ai_connections WHERE user_id=? AND id=?', [uid, connection.id]);
    if (!before) {
      const now = new Date().toISOString();
      db.upsertUserApiKey({ id: randomUUID(), user_id: uid, api_key: marker, base_url: null, created_at: now, updated_at: now });
    }
    const prior = read();
    for (const route of ['/api/orbit/ai-connections','/api/orbit/byok/' + slot,
      '/api/orbit/byok/' + slot + '/models','/api/orbit/ai-connections/' + connection.id + '/models']) {
      const response = await call(uid, route);
      assert.equal(response.status, 200);
      assert.ok(!JSON.stringify(response.body).includes(marker));
      assert.ok(JSON.stringify(response.body).includes('valid'));
    }
    assert.deepEqual(read(),prior);
    db.deleteUserApiKey(uid);
    await db.initDb();
    const row = read()!;
    assert.ok(!JSON.stringify(row).includes(marker));
    assert.deepEqual(JSON.parse(row.configured_models_json), ['valid']);
    assert.equal(row.default_model, '');
    assert.deepEqual(JSON.parse(row.directory_models_json), [['valid', 'valid'], ['safe', 'title']]);
  }
});

test('merging switches alone cannot clear a custom or blocked Home choice', async () => {
  const { pickAiTarget } = await import('./ai-service.js');
  for (const blocked of [false, true]) {
    const uid = user(randomUUID());
    const custom = await saveAiConnection(uid, config());
    if (blocked) seedOld(uid, work, obsolete);
    else {
      assert.equal((await call(uid, routing, 'PUT', { default: target('workbuddy'), overrides: { home: target(custom.id) } })).status, 200);
    }
    const backup = orbit.exportOrbit(uid);
    const empty = { ...backup, aiSelectionUnavailable: undefined, homePreferences: { ...settings, useContext: true } };
    if (!blocked) {
      orbit.restoreOrbit(uid, backup, 'merge');
      assert.deepEqual(pickAiTarget(uid, 'home'), target(custom.id));
    }
    orbit.restoreOrbit(uid, empty, 'merge');
    assert.equal(orbit.getHomePreferences(uid).useContext, true);
    if (blocked) assert.throws(() => pickAiTarget(uid, 'home'), /重新选择/);
    else assert.deepEqual(pickAiTarget(uid, 'home'), target(custom.id));
    orbit.restoreOrbit(uid, { ...empty, homePreferences: undefined, aiSelectionUnavailable: ['home'] }, 'merge');
    assert.throws(() => pickAiTarget(uid, 'home'), /重新选择/);
    assert.equal(orbit.getHomePreferences(uid).useContext, true);
    orbit.restoreOrbit(uid, empty, 'replace');
    assert.deepEqual(pickAiTarget(uid, 'home'), getAiRouting(uid).default);
  }
});

test('an unchanged, disconnected old choice does not obstruct repairing the other choice', async () => {
  for (const repairHome of [true, false]) {
    const uid = user();
    const other = await saveAiConnection(uid, config());
    seedOld(uid, repairHome ? legacy : obsolete, repairHome ? obsolete : legacy);
    const snapshot = (await call(uid, routing)).body;
    const fixed = target(other.id);
    const change = repairHome ? { ...snapshot, overrides: { home: fixed } } : { ...snapshot, default: fixed };
    const result = await call(uid, routing, 'PUT', change);
    assert.equal(result.status, 200);
    assert.deepEqual(getAiRouting(uid), { default: change.default, overrides: change.overrides });
    const invalid = target(legacyConnectionId(uid,slot),'different');
    const failed = await call(uid, routing, 'PUT', { default: invalid, overrides: change.overrides });
    assert.ok(failed.status >= 400);
  }
});

test('switch and memory edits preserve inherited Home, revision distinguishes an equal explicit override', async () => {
  const uid = user(randomUUID());
  orbit.setAiSelection(uid, work);
  // Only a unified route projects an inherited default into Home's legacy field.
  assert.equal((await call(uid, routing, 'PUT', (await call(uid, routing)).body)).status, 200);
  const before = await call(uid, home);
  const modified = { ...before.body, useContext: true, selection: { ...work, models: { ...work.models, gemini: 'saved' } } };
  assert.equal((await call(uid, home, 'PUT', modified)).status, 200);
  assert.equal(getAiRouting(uid).overrides.home, undefined);
  const inherited = await call(uid, home);
  assert.equal(inherited.body.selection.models.gemini, 'saved');
  const active = target('workbuddy','work');
  assert.equal((await call(uid, routing, 'PUT', { default: active, overrides: { home: active } })).status, 200);
  const pinned = await call(uid, home);
  assert.notEqual(pinned.headers.get('X-Orbit-Home-Revision'), inherited.headers.get('X-Orbit-Home-Revision'));
  assert.equal((await call(uid, home, 'PUT', { ...modified, enabled: true,
    expectedRevision: inherited.headers.get('X-Orbit-Home-Revision') })).status, 409);
});

test('historical malformed selections do not force a paid fallback or prevent a deliberate replacement', async () => {
  const uid = user(randomUUID());
  run('INSERT INTO orbit_preferences(user_id,ai_selection,home) VALUES (?,?,?)', [
    uid, '{', JSON.stringify({ ...settings, selection: { provider: 'unexpected' } }),
  ]);
  const { pickAiTarget } = await import('./ai-service.js');
  assert.throws(() => pickAiTarget(uid, 'chat'), /重新选择/);
  assert.throws(() => pickAiTarget(uid, 'home'), /重新选择/);
  assert.deepEqual((await call(uid, routing)).body.unavailable, ['default','home']);
  assert.equal((await call(uid, preferences, 'PATCH', { aiSelection: work })).status, 200);
  assert.deepEqual(pickAiTarget(uid, 'chat'), target('workbuddy','work'));
  assert.throws(() => pickAiTarget(uid, 'home'), /重新选择/);
  assert.equal((await call(uid, home, 'PUT', { ...settings, selection: work })).status, 200);
  assert.deepEqual(pickAiTarget(uid, 'home'), target('workbuddy','work'));
});

test('a blocked former URL still provides its matching sealed generation for rotation, never for dispatch', async () => {
  const { loadSecret } = await import('./orbit-credential-vault.js');
  const { connectionCredential } = await import('./ai-connection-store.js');
  const uid = user(), first = randomUUID(), second = randomUUID() + '%20end';
  const id = (await saveAiConnection(uid, config(first))).id;
  await saveAiConnection(uid, config(second), id);
  const version = connectionCredential(uid, id).version;
  const misplaced = { ...work, models: { ...work.models, gemini: first, openai: second } };
  seedOld(uid, misplaced, misplaced);
  run('UPDATE ai_connections SET base_url=? WHERE user_id=? AND id=?', [config().baseUrl + '/' + second, uid, id]);
  assert.throws(() => connectionCredential(uid, id));
  const repaired = await saveAiConnection(uid, config(), id);
  assert.equal(repaired.connected, true);
  const sealed = loadSecret<{ previous?: { key: string; version: string } }>('ai-conn', uid + ':' + id);
  assert.ok(sealed?.previous?.version === version && sealed.previous.key === second);
  await db.initDb();
  assert.deepEqual(orbit.getAiSelection(uid), work);
  assert.ok(!JSON.stringify(readRow(uid)).includes(first) && !JSON.stringify(readRow(uid)).includes(second));
});

test('short placeholders do not erase unrelated models on enrollment and retirement', async () => {
  const uid = user();
  const model = { ...work, models: { workbuddy:'llama-3.1', openai: 'gpt-4.1' } };
  seedOld(uid, model, model);
  const before = readRow(uid);
  const now = new Date().toISOString();
  db.upsertUserApiKey({ id: randomUUID(), user_id: uid, api_key: '1', base_url: null, created_at: now, updated_at: now });
  assert.deepEqual(orbit.getAiSelection(uid), model);
  const { resolveAiTarget } = await import('./ai-service.js');
  assert.equal(resolveAiTarget(uid, 'chat').modelId, 'llama-3.1');
  assert.throws(() => orbit.setAiSelection(uid, { ...work, models: { workbuddy: '1' } }), /凭据/);
  db.deleteUserApiKey(uid);
  await db.initDb();
  assert.deepEqual(readRow(uid), before);
});

test('an unmaterialized legacy model directory cannot reintroduce retired known values on its first read', async () => {
  const marker = randomUUID(), uid = user(marker);
  const saved = config();
  saveSecret('byok-' + slot, uid, { ...saved, key: randomUUID(), version: randomUUID(),
    defaultModel: marker, models: [marker, 'regular'], directory: [['regular', 'name-' + marker]] });
  db.deleteUserApiKey(uid);
  await db.initDb();
  const status = await call(uid, '/api/orbit/byok/' + slot);
  assert.equal(status.status, 200);
  assert.deepEqual(status.body.configuredModels, ['regular']);
  assert.equal(status.body.defaultModel, '');
  const response = await call(uid, '/api/orbit/byok/' + slot + '/models');
  assert.equal(response.status, 200);
  assert.ok(!JSON.stringify(response.body).includes(marker));
});

test('failed shared rotation rolls back cleanup and key publication for every affected consumer', async t => {
  const marker = randomUUID(), admin = user(marker), consumer = user(), dormant = user();
  db.updateUserRole(admin,'admin');
  const update = { ...db.getUserApiKey(admin)!, api_key: randomUUID() };
  for (const id of [consumer, dormant]) db.updateUserAdminApiSharing(id, 1);
  seedOld(consumer, { ...work, models: { workbuddy: marker } }, legacy);
  saveSecret('byok-' + slot, dormant, { ...config(), key: randomUUID(), version: randomUUID(), models: ['model', marker] });
  const snapshot = readRow(consumer);
  const readDormant = () => queryOne('SELECT id FROM ai_connections WHERE user_id=?', [dormant]);
  assert.equal(readDormant(), undefined);
  const rename = fs.renameSync;
  let armed = true;
  const failure = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (armed && to === path.join(root,'chat.db')) {
      armed = false;
      throw new Error('synthetic shared rotation failure');
    }
    return rename(from, to);
  });
  assert.throws(() => db.upsertUserApiKey(update));
  assert.equal(armed, false);
  failure.mock.restore();
  await db.initDb();
  assert.deepEqual(readRow(consumer), snapshot);
  assert.equal(readDormant(), undefined);
  assert.ok(db.getAdminSharedApiKey()?.api_key === marker);
  db.upsertUserApiKey(update);
  await db.initDb();
  assert.ok(!JSON.stringify(readRow(consumer)).includes(marker));
  assert.deepEqual((await call(consumer,routing)).body.unavailable, ['default']);
  assert.ok(readDormant());
  assert.deepEqual((await call(dormant, '/api/orbit/byok/' + slot)).body.configuredModels, ['model']);
  db.updateUserRole(admin, 'user');
});

test('old Home editor remains available across successive model selections until unified routing is configured', async () => {
  const uid = user(randomUUID());
  const { pickAiTarget } = await import('./ai-service.js');
  // The compatibility preview (and old clients) seed the chat default
  // independently of the Home picker.
  orbit.setAiSelection(uid, work);
  assert.equal((await call(uid, routing)).body.configured, false);
  for (const model of ['first', 'second']) {
    const prior = await call(uid, home);
    const response = await call(uid, home, 'PUT', { ...settings, selection: { ...work, models: { workbuddy: model } },
      expectedRevision: prior.headers.get('X-Orbit-Home-Revision') });
    assert.equal(response.status, 200);
    await db.initDb();
    assert.equal((await call(uid, routing)).body.configured, false);
    assert.deepEqual(pickAiTarget(uid, 'home'), target('workbuddy',model));
    assert.equal((await call(uid, home)).body.selection.models.workbuddy, model);
  }
  const view = (await call(uid, routing)).body;
  assert.equal((await call(uid, routing, 'PUT', view)).status, 200);
  assert.equal((await call(uid, routing)).body.configured, true);
  assert.deepEqual(pickAiTarget(uid, 'home'), target('workbuddy','second'));
});

test('downgrade inspection includes dormant slots without creating rows, and a malformed slot cannot block share revocation', async () => {
  const { inspectAiRoutingRollback } = await import('./ai-routing-rollback.js');
  const initial = inspectAiRoutingRollback();
  const uid = user(), marker = randomUUID(), owner = user(marker);
  db.updateUserRole(owner,'admin');
  db.updateUserAdminApiSharing(uid,1);
  const status = () => queryOne('SELECT id FROM ai_connections WHERE user_id=?',[uid]);
  const value = { ...config(), key: randomUUID(), version: randomUUID(), defaultModel: marker };
  saveSecret('byok-' + slot, uid, value);
  const blocked = inspectAiRoutingRollback();
  assert.equal(blocked.unsafeDormant, initial.unsafeDormant + 1);
  assert.equal(blocked.compatible, false);
  assert.equal(status(), undefined);
  const { models, ...partial } = value;
  assert.ok(models.length);
  saveSecret('byok-' + slot, uid, partial);
  db.updateUserAdminApiSharing(uid,0);
  await db.initDb();
  assert.equal(db.getUserById(uid)!.admin_shared_api_enabled, 0);
  assert.equal(status(), undefined);
  assert.equal(inspectAiRoutingRollback().unsafeDormant, initial.unsafeDormant + 1);
  const result = await call(uid, '/api/orbit/byok/' + slot);
  assert.ok(result.status >= 400);
  assert.ok(!JSON.stringify(result.body).includes(marker));
  assert.equal(status(), undefined);
  db.updateUserRole(owner,'user');
});

test('account preferences do not activate the unified picker merely by restoring old choices or switches', async () => {
  const uid = user(randomUUID());
  const plain = { conversations: [], messages: [], autoKnowledge: false };
  orbit.setHomePreferences(uid,settings);
  const toggles = { ...plain, aiSelection: null, homePreferences: { ...settings, useContext: true } };
  orbit.setAiSelection(uid,work);
  orbit.setHomePreferences(uid,{ ...settings, selection: legacy });
  const models = orbit.exportOrbit(uid);
  const current = getAiRouting(uid);
  assert.equal((await call(uid,routing)).body.configured, false);
  for (const mode of ['merge','replace'] as const) {
    orbit.restoreOrbit(uid,toggles,'merge');
    assert.deepEqual(getAiRouting(uid), current);
    assert.equal(orbit.getHomePreferences(uid).useContext,true);
    assert.equal((await call(uid,routing)).body.configured,false);
    orbit.restoreOrbit(uid,models,mode);
    await db.initDb();
    assert.equal(readRow(uid)?.ai_routing,null);
    assert.deepEqual(getAiRouting(uid), current);
    assert.equal(orbit.getHomePreferences(uid).useContext,false);
  }
  const view = await call(uid,routing);
  // Enabling unified routing is a separate choice, and remains so on merge.
  await saveAiConnection(uid,config(),undefined,slot);
  assert.equal((await call(uid,routing,'PUT',view.body)).status,200);
  orbit.restoreOrbit(uid,toggles,'merge');
  assert.equal((await call(uid,routing)).body.configured,true);
  assert.deepEqual(getAiRouting(uid), current);
});

test('removing a legacy reference preserves the old editor and independent surviving choices', async () => {
  for (const field of ['home', 'default']) {
    const uid = user(randomUUID());
    await saveAiConnection(uid, config(), undefined, slot);
    orbit.setAiSelection(uid, field === 'default' ? legacy : work);
    orbit.setHomePreferences(uid, { ...settings, selection: field === 'default' ? work : legacy });
    assert.equal((await call(uid,routing)).body.configured, false);
    const removal = await call(uid, '/api/orbit/byok/' + slot, 'DELETE');
    assert.equal(removal.status, 200);
    await db.initDb();
    const view = (await call(uid,routing)).body;
    assert.equal(view.configured, false);
    assert.equal(readRow(uid)?.ai_routing, null);
    assert.deepEqual(view.default, field === 'home' ? target('workbuddy','work') : null);
    assert.deepEqual(view.overrides, field === 'home' ? {} : { home: target('workbuddy','work') });
  }
});

test('downgrade also checks a dormant human-readable name before materialization', async () => {
  const { unsafeDormantSlots } = await import('./ai-connection-store.js');
  const uid = user(), key = randomUUID();
  saveSecret('byok-' + slot, uid, { ...config(), key, version: randomUUID(), name: 'former-' + key });
  assert.equal(unsafeDormantSlots(uid), 1);
  assert.equal(queryOne('SELECT id FROM ai_connections WHERE user_id=?', [uid]), undefined);
  const view = await call(uid, '/api/orbit/byok/' + slot);
  assert.equal(view.status, 200);
  assert.ok(!JSON.stringify(view.body).includes(key));
  assert.equal(unsafeDormantSlots(uid), 0);
});
