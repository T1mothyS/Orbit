import assert from 'node:assert/strict';
import test from 'node:test';
import { readExperiences } from '../src/services/experience-sessions.js';

const item = { id: '27d177ca-aafc-434e-9f1a-202600000001', title: '周末徒步', updatedAt: '2025-03-02T17:00:00.231+08:00' };
const read = (value: unknown, status = 200) => readExperiences(async (url, init) => {
  assert.equal(url, '/api/library/experience-sessions');
  assert.equal(init.method, 'GET');
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal);
  return Response.json(value, { status });
}, new AbortController().signal);

test('unfinished experiences keep service order and allow summaries without editor fields', async () => {
  const items = [item, { ...item, id: '27d177ca-aafc-434e-9f1a-202600000002', revision: 3, state: 'draft' }];
  assert.deepEqual(await read({ items }), items);
  assert.deepEqual(await read({ items: [] }), []);
});

test('unfinished experiences reject a partial, repeated or invalid row before display', async () => {
  for (const value of [{}, { items: null }, { items: [item, item] }, { items: [null] },
    { items: [{ ...item, updatedAt: '2025-02-29T17:00Z' }] }, { items: [{ ...item, title: {} }] },
    { items: [{ ...item, id: '..' }] }, { items: [{ ...item, id: '' }] }, { items: [{ ...item, id: 'a/b' }] },
    { success: false, items: [] }, { error: { message: '缺少条目' }, items: [item] }]) {
    await assert.rejects(read(value), /复盘列表不完整/);
  }
  for (const status of [202, 206]) await assert.rejects(read({ items: [item] }, status), /复盘列表不完整/);
  await assert.rejects(read({ error: { message: '列表暂不可用' } }, 503), /列表暂不可用/);
});
