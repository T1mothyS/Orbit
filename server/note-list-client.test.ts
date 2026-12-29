import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readNoteItems, readNoteRows } from '../src/services/note-list.js';

const now = '2026-12-01T03:10:00Z';
const row = { id: 'handbook', content: '项目🌕手册', completed: false, createdAt: now, updatedAt: now };
const image = { id: 'cover', mime: 'image/png', name: '封面.png', size: 321, textOffset: 4 };

function read(data: unknown, status = 200) {
  const signal = new AbortController().signal;
  return readNoteItems(async (url, init) => {
    assert.equal(url, '/api/note-items');
    assert.equal(init.method, 'GET');
    assert.equal(init.signal, signal);
    assert.equal(init.body, undefined);
    return Response.json(data, { status });
  }, signal);
}

test('the board accepts old rows, an intentionally empty list and inline images', async () => {
  assert.deepEqual(await read({ items: [] }), []);
  const old = { ...row, completedAt: null, images: [], linkedScheduleIds: [], color: 'neutral',
    isOptimized: false, contentRevision: 0, optimizationCount: 0 };
  assert.deepEqual(await read({ items: [{ ...row, color: 'slate' }] }), [old]);
  const current = { ...old, color: 'green', completed: true, completedAt: now,
    images: [image], contentRevision: 5, optimizationCount: 2, isOptimized: true };
  assert.deepEqual(await read({ items: [current] }), [current]);
  assert.deepEqual(await read({ items: [{ ...current, contentRevision: '5', optimizationCount: '2', isOptimized: 1 }] }), [current]);
  assert.deepEqual(await read({ items: [{ ...current, content: '', images: [{ ...image, textOffset: 0 }] }] }),
    [{ ...current, content: '', images: [{ ...image, textOffset: 0 }] }]);
});

test('the board rejects partial status, duplicate identities and malformed lists as a unit', async () => {
  for (const status of [201, 202, 206]) await assert.rejects(read({ items: [row] }, status), /记事列表/);
  for (const data of [{}, { items: null }, { items: [null] }, { items: [row, row] },
    { items: [row], error: '读取未完成' }, { items: [], success: false }]) await assert.rejects(read(data), /记事列表/);
  await assert.rejects(read({ error: '记事服务暂不可用' }, 503), /记事服务暂不可用/);
  for (const change of [
    { id: '  ' }, { content: [] }, { completed: 'false' }, { isOptimized: [] },
    { completedAt: 20 }, { updatedAt: {} }, { createdAt: '' }, { linkedScheduleIds: [null] },
    { optimizationCount: -2 }, { contentRevision: 0.5 }, { contentRevision: null }, { contentRevision: '未知' },
    { images: {} }, { images: [null] }, { images: [image, image] }, { images: [{ ...image, textOffset: 3 }] },
    { images: [{ ...image, size: 0 }] }, { images: [{ ...image, mime: 'text/other' }] },
  ]) await assert.rejects(read({ items: [row, { ...row, id: 'other', ...change }] }), /记事(内容|列表)/);
});

test('the Home comparison can use text without granting an editable board row', async () => {
  const small = { id: row.id, content: row.content };
  const items = [small];
  assert.deepEqual(await readNoteRows(async () => Response.json({ items }), new AbortController().signal), items);
  await assert.rejects(read({ items }), /记事内容/);
});

test('a cancelled board read cannot complete after parsing its response', async () => {
  const controller = new AbortController();
  await assert.rejects(readNoteItems(async () => {
    const response = Response.json({ items: [row] });
    response.json = async () => {
      controller.abort();
      return { items: [row] };
    };
    return response;
  }, controller.signal), { name: 'AbortError' });
});
