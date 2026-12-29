import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';

process.env.NODE_ENV = 'test';
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ai-service-'));
process.env.DATA_DIR = directory;
const db = await import('./db.js');
const schedules = await import('./schedule-store.js');
const reminders = await import('./reminder-store.js');
const activity = await import('./activity-store.js');
const { queryAll } = await import('./database/connection.js');
const { createAuth } = await import('./auth.js');
const { createAiImportsRouter } = await import('./routes/ai-imports.js');
const { saveAiConnection } = await import('./ai-connection-store.js');
const { invokeAi, saveAiRouting } = await import('./ai-service.js');
const { createActivityReport, generateReportInsights } = await import('./activity-reports.js');
const { startExperienceRun } = await import('./experience-ai.js');
const { createSession, sessionView } = await import('./experience-service.js');
const { parseAiImport } = await import('./ai-import-service.js');
const { runPromptOptimization } = await import('./note-prompt-optimization.js');
const { runOrbitProactiveTick, setProactivePreference } = await import('./orbit-proactive.js');
const { setByokAddressResolverForTests, setByokTransportForTests } = await import('./ai-byok-transport.js');
await db.initDb();
await schedules.initScheduleDb();
await reminders.initReminderDb();
await activity.initActivityDb();
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));
test.beforeEach(() => setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]));
test.afterEach(() => { setByokAddressResolverForTests(undefined); setByokTransportForTests(undefined); });

function user() {
  const id = randomUUID(), now = new Date().toISOString();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: now, updated_at: now });
  return id;
}
async function connect(userId: string, host: string) {
  const conn = await saveAiConnection(userId, { providerType: 'openai_compatible', name: host, baseUrl: 'https://' + host + '.example.invalid/v1',
    apiKey: 'synthetic-key-' + host, models: ['test-model'], defaultModel: 'test-model' });
  return { connectionId: conn.id, modelId: 'test-model' };
}

test('explicit connection beats per-feature override, which beats default, and a disabled target cannot fail over', async () => {
  const id = user(), standard = await connect(id, 'standard'), override = await connect(id, 'override');
  saveAiRouting(id, { default: standard, overrides: { weekly_insights: override } });
  setByokTransportForTests(async (url, key) => {
    const host = url.hostname.split('.')[0];
    assert.equal(key, 'synthetic-key-' + host);
    return { choices: [{ message: { content: host } }] };
  });
  const input = { userId: id, instructions: 'Return a fixture.', input: [{ type: 'text' as const, text: 'fixture' }] };
  assert.equal(await invokeAi({ ...input, feature: 'prompt_optimize' }), 'standard');
  assert.equal(await invokeAi({ ...input, feature: 'weekly_insights' }), 'override');
  assert.equal(await invokeAi({ ...input, feature: 'weekly_insights', target: standard }), 'standard');
  await saveAiConnection(id, { enabled: false }, override.connectionId);
  await assert.rejects(invokeAi({ ...input, feature: 'weekly_insights' }), /已停用/);
  assert.deepEqual(queryAll('SELECT requests FROM orbit_ai_usage_connections_monthly WHERE user_id=? AND connection_id=?', [id, override.connectionId]),
    [{ requests: 1 }]);
});

test('each of the five former bypasses reaches the same gateway and usage ledger without writing an AI draft to the calendar', async () => {
  const id = user(), target = await connect(id, 'default'), weekly = await connect(id, 'weekly');
  saveAiRouting(id, { default: target, overrides: { weekly_insights: weekly } });
  const calls: string[] = [];
  setByokTransportForTests(async (url, key, _signal, raw) => {
    const request = raw as { messages: Array<{ role: string; content: string }> };
    const prompt = request.messages[0]?.content || '';
    assert.equal(url.pathname, '/v1/chat/completions');
    const host = url.hostname.split('.')[0];
    assert.equal(key, 'synthetic-key-' + host);
    let response: unknown;
    if (prompt.includes('个人周期复盘')) {
      assert.equal(host, 'weekly');
      calls.push('weekly_insights');
      response = { insights: [{ text: '本期事实已整理。', metrics: ['created'], objects: [] }] };
    } else if (prompt.includes('任务描述编辑器')) {
      calls.push('prompt_optimize');
      response = '整理下一步的安排。';
    } else if (prompt.includes('事项提醒助手')) {
      calls.push('proactive');
      response = { tip: '提前准备资料。' };
    } else if (prompt.includes('待用户确认的草稿')) {
      calls.push('import');
      response = { title: '合成待确认', dueDate: '2026-12-09', kind: 'schedule', confidence: { title: 1, dueDate: 1 } };
    } else {
      calls.push('experience');
      response = { mode: 'followup', question: '这段经历发生在哪里？' };
    }
    return { choices: [{ message: { content: typeof response === 'string' ? response : JSON.stringify(response) } }],
      usage: { prompt_tokens: 7, completion_tokens: 3 } };
  });

  const report = createActivityReport(id);
  assert.equal((await generateReportInsights(id, report.id)).insights.length, 1);

  const session = createSession(id, randomUUID());
  await startExperienceRun(id, session.id, { requestId: randomUUID(), expectedRevision: session.revision, text: '一次合成经历' });
  for (let attempt = 0; attempt < 100 && sessionView(id, session.id).state === 'generating'; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.notEqual(sessionView(id, session.id).state, 'generating');
  assert.match(JSON.stringify(sessionView(id, session.id).data.messages), /哪里/);

  const auth = createAuth({ secret: randomUUID(), isProduction: false, getUserById: db.getUserById });
  const app = express().use(express.json(), createAiImportsRouter(auth));
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  try {
    const address = http.address();
    assert.ok(address && typeof address !== 'string');
    const response = await fetch(`http://127.0.0.1:${address.port}/api/ai/imports/parse`, { method: 'POST',
      headers: { Authorization: 'Bearer ' + auth.signUserToken(db.getUserById(id)!), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '请识别合成账单' }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).import.status, 'draft');
    assert.deepEqual(schedules.getAllSchedules(id), []);
    assert.equal((await parseAiImport({ userId: id, feature: 'email_import', text: '合成邮件正文' })).title, '合成待确认');
    assert.deepEqual(schedules.getAllSchedules(id), []);
  } finally { http.close(); http.closeAllConnections(); }

  assert.equal((await runPromptOptimization(id, '整理安排', new AbortController())).optimizedText, '整理下一步的安排。');
  const now = new Date('2026-12-07T09:46:00Z');
  const scheduled = '2026-12-07T18:00:00';
  schedules.createSchedule({ id: randomUUID(), user_id: id, calendar_id: 'personal', title: '合成提醒', type: 'event',
    start_time: scheduled, end_time: scheduled, all_day: false, category: 'work', priority: 'medium', is_completed: false,
    is_repeated: false, reminders: ['15'], is_high_risk: false });
  setProactivePreference(id, true);
  assert.equal((await runOrbitProactiveTick(now)).sent, 1);

  assert.deepEqual(calls, ['weekly_insights', 'experience', 'import', 'import', 'prompt_optimize', 'proactive']);
  const usage = queryAll<{ source: string; connection_id: string; requests: number; input_tokens: number }>(
    'SELECT source,connection_id,requests,input_tokens FROM orbit_ai_usage_connections_monthly WHERE user_id=? ORDER BY source', [id]);
  assert.deepEqual(usage, ['ai_import', 'email_import', 'experience', 'proactive', 'prompt_optimize', 'weekly_insights'].map(source => ({
    source, connection_id: source === 'weekly_insights' ? weekly.connectionId : target.connectionId, requests: 1, input_tokens: 7,
  })));
});

test('undo of recommended setup restores automatic selection and leaves independent Home preferences alone', async () => {
  const { routingView, storeAiRouting, setHomePreferences, getHomePreferences, getAiSelection, storedAiRouting } =
    await import('./ai-routing-store.js');
  const chat = { connectionId: 'chatgpt', modelId: 'gpt-6-luna' };
  for (const customHome of [false, true]) {
    const id = user();
    if (customHome) setHomePreferences(id, {
      enabled: true, useContext: false, selection: { provider: 'workbuddy', models: { workbuddy: 'synthetic-home' } },
    });
    const previous = routingView(id);
    assert.equal(previous.configured, false);
    assert.equal(previous.default, null);
    const original = getHomePreferences(id);
    // Seed an already applied recommendation without external provider calls.
    storeAiRouting(id, { default: chat, overrides: previous.overrides });
    const applied = routingView(id);
    assert.equal(applied.configured, true);
    const undo = {
      expectedRevision: applied.revision,
      undoSetup: { revision: previous.revision, default: previous.default, overrides: previous.overrides },
    };
    assert.deepEqual(saveAiRouting(id, undo), { default: null, overrides: previous.overrides });
    assert.deepEqual(routingView(id), previous);
    assert.equal(storedAiRouting(id), undefined);
    assert.equal(getAiSelection(id), null);
    assert.deepEqual(getHomePreferences(id), original);
    assert.throws(() => saveAiRouting(id, undo), { status: 409 });
    assert.deepEqual(routingView(id), previous);
  }
});

test('undo requires both matching revisions, a representable prior route and the unchanged recommendation', async () => {
  const { routingView, storeAiRouting, getHomePreferences, getAiSelection } = await import('./ai-routing-store.js');
  const id = user();
  const prior = routingView(id);
  const empty = { default: null, overrides: {} };
  const chat = { connectionId: 'chatgpt', modelId: 'gpt-6-luna' };
  storeAiRouting(id, { default: chat, overrides: {} });
  const current = routingView(id);
  const applied = { view: current, home: getHomePreferences(id), chat: getAiSelection(id) };
  const undoSetup = { ...empty, revision: prior.revision };
  const body = { undoSetup, expectedRevision: current.revision };
  for (const attempt of [
    { undoSetup }, { ...body, expectedRevision: 'stale' }, { ...body, undoSetup: empty },
    { ...body, undoSetup: { ...undoSetup, revision: routingView(user()).revision } },
    { ...body, ...empty }, { ...body, followDefault: 'home' }, { ...body, undoSetup: undefined },
    { ...body, undoSetup: { ...undoSetup, overrides: { experience: chat } } },
    { ...body, undoSetup: { ...undoSetup, overrides: { home: chat } } },
    { ...body, undoSetup: { ...undoSetup, configured: true } },
  ]) {
    assert.throws(() => saveAiRouting(id, attempt));
    assert.deepEqual({ view: routingView(id), home: getHomePreferences(id), chat: getAiSelection(id) }, applied);
  }
  storeAiRouting(id, { default: chat, overrides: { home: chat } });
  const edited = routingView(id);
  assert.throws(() => saveAiRouting(id, body), { status: 409 });
  assert.throws(() => saveAiRouting(id, { ...body, expectedRevision: edited.revision }), { status: 409 });
  assert.deepEqual(routingView(id), edited);
  saveAiRouting(id, { ...empty, expectedRevision: edited.revision });
  const intentionallyEmpty = routingView(id);
  assert.equal(intentionallyEmpty.configured, true);
  assert.equal(intentionallyEmpty.default, null);
  assert.throws(() => saveAiRouting(id, { ...body, expectedRevision: intentionallyEmpty.revision }), { status: 409 });
  assert.deepEqual(routingView(id), intentionallyEmpty);
});

test('undo of a projected default releases only the overrides pinned by recommended setup', async () => {
  const { routingView, storeAiRouting, setAiSelection, getAiSelection, setHomePreferences, getHomePreferences, undoAutomaticSetup } =
    await import('./ai-routing-store.js');
  const { recommendedRouting, AI_ROUTABLE_FEATURES } = await import('../src/utils/ai-selection.js');
  const id = user();
  setAiSelection(id, { provider: 'workbuddy', models: { workbuddy: 'manual-before' } });
  const original = routingView(id);
  assert.equal(original.configured, false);
  assert.deepEqual(original.default, { connectionId: 'workbuddy', modelId: 'manual-before' });
  assert.deepEqual(original.overrides, {});
  const applied = recommendedRouting(original, 'gpt-6-luna');
  assert.deepEqual(Object.keys(applied.overrides).sort(), [...AI_ROUTABLE_FEATURES].sort());
  for (const target of Object.values(applied.overrides)) assert.deepEqual(target, original.default);
  storeAiRouting(id, applied);
  const current = routingView(id);
  const unrelated = { ...getHomePreferences(id), enabled: true, useContext: false };
  setHomePreferences(id, unrelated);
  assert.equal(routingView(id).revision, current.revision);
  undoAutomaticSetup(id, { default: original.default, overrides: {} }, current.revision, original.revision);
  assert.deepEqual(routingView(id), original);
  assert.equal(getAiSelection(id)?.provider, 'workbuddy');
  assert.equal(getAiSelection(id)?.models.workbuddy, 'manual-before');
  assert.deepEqual(getHomePreferences(id), { ...unrelated, selection: null });
});

test('model preference revisions compare effective states including the choice mode', async () => {
  const { routingView, storeAiRouting } = await import('./ai-routing-store.js');
  const id = user();
  const initial = routingView(id);
  const recommended = { default: { connectionId: 'chatgpt', modelId: 'gpt-6-luna' }, overrides: {} };
  storeAiRouting(id, recommended);
  const applied = routingView(id);
  storeAiRouting(id, { default: null, overrides: {} });
  const empty = routingView(id);
  assert.notEqual(empty.revision, initial.revision);
  assert.notEqual(empty.revision, applied.revision);
  assert.equal(empty.configured, true);
  storeAiRouting(id, recommended);
  assert.deepEqual(routingView(id), applied);
});
