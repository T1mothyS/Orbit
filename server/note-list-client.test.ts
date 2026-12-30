import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardItem, editedNote, readNoteItems, readNoteRows } from '../src/services/note-list.js';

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

test('manual edits accept only the submitted text with its next revision and a complete response', () => {
  const original = boardItem({ ...row, contentRevision: 3 });
  const item = { ...original, content: '新记事', contentRevision: 4 };
  const read = (data: Record<string, unknown>, status = 200, headers = new Headers()) =>
    editedNote({ data, status, headers }, original, item.content, []);
  assert.deepEqual(read({ item }), item);
  assert.deepEqual(read({ success: true, item: { ...item, contentRevision: '4' } }), item);
  for (const data of [{}, { item: [] }, { item, error: '中断' }, { item, success: false }]) {
    assert.throws(() => read(data), /核对/);
  }
  for (const patch of [{ id: 'another' }, { content: '不同' }, { contentRevision: 3 }, { contentRevision: 5 },
    { contentRevision: undefined }, { isOptimized: true }, { updatedAt: '无效' }]) {
    assert.throws(() => read({ item: { ...item, ...patch } }), /核对|不完整/);
  }
  for (const status of [201, 202, 206]) assert.throws(() => read({ item }, status), /核对/);
  assert.throws(() => read({ item }, 200, new Headers({ 'Content-Range': 'bytes 0-15/30' })), /核对/);
});

test('a note edit confirms image order, position, and explicit removal of the last image', () => {
  const original = boardItem({ ...row, images: [image], isOptimized: true });
  const other = { ...image, id: 'page', textOffset: 4 };
  const images = [image, other];
  const item = { ...original, images, isOptimized: false, contentRevision: 1 };
  const read = (actual: unknown, expected = images) => editedNote({
    data: { item: { ...item, images: actual } }, status: 200, headers: new Headers(),
  }, original, row.content, expected);
  assert.deepEqual(read(images), item);
  assert.deepEqual(read([], []), { ...item, images: [] });
  for (const value of [[image], [other, image], [image, { ...other, textOffset: 2 }], []]) {
    assert.throws(() => read(value), /核对/);
  }
  assert.throws(() => read(undefined, []), /核对/);
});

test('an edited note leaves optimization mode without changing the prior count', () => {
  const original = boardItem({ ...row, contentRevision: 7, isOptimized: true, optimizationCount: 2 });
  const item = { ...row, content: '手动调整', contentRevision: 8, isOptimized: false, optimizationCount: 2 };
  const read = (fields: Record<string, unknown>) => editedNote({
    data: { item: { ...item, ...fields } }, status: 200, headers: new Headers(),
  }, original, item.content, []);
  assert.deepEqual(read({ isOptimized: 0, optimizationCount: '2' }), boardItem(item));
  for (const fields of [{ isOptimized: undefined }, { isOptimized: true }, { optimizationCount: undefined },
    { optimizationCount: 1 }, { optimizationCount: 3 }]) {
    assert.throws(() => read(fields), /核对/, Object.keys(fields)[0]);
  }
});
