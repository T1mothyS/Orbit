import test from 'node:test';
import assert from 'node:assert/strict';
import { readLibrary } from '../src/components/library/readLibrary.js';

const selection = { status: 'active', kind: 'article', type: 'all', sort: 'created_desc' } as const;
const row = { id: 'first', kind: 'article', type: 'reference', title: null, summary: '索引',
  status: 'active', tags: ['标签'], updatedAt: '2026-12-26T08:00:00Z' };
const valid = { items: [row], total: 1 };
function read(body: unknown, status = 200) {
  return readLibrary(async (url, init) => {
    assert.equal(url, '/api/library?status=active&kind=article&type=all&sort=created_desc&pageSize=100');
    assert.equal(init.method, 'GET');
    assert.ok(init.signal);
    return Response.json(body, { status });
  }, selection, new AbortController().signal);
}

test('library list accepts an older first page or a matching paged response', async () => {
  assert.deepEqual(await read(valid), valid);
  assert.deepEqual(await read({ items: [], total: 0, success: true }), { items: [], total: 0 });
  const items = Array.from({ length: 100 }, (_, i) => ({ ...row, id: String(i) }));
  const result = await read({ success: true, items, pageSize: 100, page: 1, total: 102, sort: 'created_desc' });
  assert.equal(result.items.length, 100);
  assert.equal(result.total, 102);
});

test('an incomplete or mismatched library result cannot be presented as current', async () => {
  for (const status of [202, 206]) await assert.rejects(read(valid, status), /知识库/);
  for (const patch of [{ items: null }, { total: 0 }, { total: '1' }, { page: 2 }, { pageSize: 10 },
    { items: [] }, { sort: 'title_asc' }, { items: [row, row], total: 2 },
    { success: false }, { error: '测试' }]) await assert.rejects(read({ ...valid, ...patch }));
  for (const patch of [{ id: '' }, { tags: [null] }, { tags: {} }, { title: true }, { summary: {} }, { type: 'other' },
    { status: 'draft' }, { kind: 'fragment' }, { type: 'toString' }, { updatedAt: null }]) {
    await assert.rejects(read({ ...valid, items: [{ ...row, ...patch }] }), /知识库/);
  }
});
