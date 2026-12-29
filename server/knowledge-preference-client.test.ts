import assert from 'node:assert/strict';
import test from 'node:test';
import { readKnowledgePreference, saveKnowledgePreference } from '../src/services/knowledge-preference.js';

test('the composer reads only a confirmed boolean, independent of other legacy preferences', async () => {
  const read = (body: unknown, status = 200) => readKnowledgePreference(async (url, init) => {
    assert.equal(url, '/api/orbit/preferences');
    assert.equal(init.method, 'GET');
    assert.ok(init.signal);
    return Response.json(body, { status });
  }, new AbortController().signal);
  assert.equal(await read({ autoKnowledge: false }), false);
  assert.equal(await read({ autoKnowledge: true, statisticsFilters: null, proactiveEnabled: false }), true);
  for (const body of [{}, { autoKnowledge: 0 }, { autoKnowledge: 'true' }, { autoKnowledge: null },
    { autoKnowledge: true, error: '暂不可用' }, { success: false, autoKnowledge: false }]) {
    await assert.rejects(read(body), /检索设置/);
  }
  for (const status of [202, 206]) await assert.rejects(read({ autoKnowledge: false }, status), { status });
});

test('the composer changes one preference and distinguishes a clear rejection from a lost receipt', async () => {
  for (const value of [false, true]) {
    const calls: unknown[] = [];
    await saveKnowledgePreference(async (url, init) => {
      calls.push([url, init.method, JSON.parse(String(init.body))]);
      return Response.json({ success: true });
    }, value);
    assert.deepEqual(calls, [['/api/orbit/preferences', 'PATCH', { autoKnowledge: value }]]);
  }
  for (const reply of [Response.json({ success: false }), Response.json({ success: true, error: '未确认' }),
    Response.json({}), Response.json({ success: true }, { status: 202 }), Response.json({ success: true }, { status: 206 }),
    new Response('<!doctype html>'), Response.json({ error: '失败' }, { status: 503 })]) {
    await assert.rejects(saveKnowledgePreference(async () => reply, true), { name: 'UnknownWrite' });
  }
  await assert.rejects(saveKnowledgePreference(async () => Response.json({ error: '格式不正确' }, { status: 400 }), false), /格式不正确/);
});
