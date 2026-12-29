import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readQuickNoteMatches, saveQuickNote } from '../src/services/quick-note.js';
import { uncertainWrite } from '../src/utils/writeRecovery.js';

const content = '整理相册\n\n第二行';
const row = { id: 'album', content, createdAt: '2032-01-01T02:00:00Z', completed: false, images: [] };

test('Home quick notes submit one paragraph and accept only an exact single creation receipt', async () => {
  const send = (data: unknown, status = 201) => saveQuickNote(async (url, init) => {
    assert.equal(url, '/api/note-items');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), { contents: [content] });
    return Response.json(data, { status });
  }, ' ' + content + '\n');
  assert.deepEqual(await send({ items: [row] }), { id: 'album', content });
  for (const status of [200, 202, 206, 503]) await assert.rejects(send({ items: [row] }, status), uncertainWrite);
  for (const items of [[], null, [row, row], [null], [{ ...row, id: '  ' }], [{ ...row, content: '整理相册' }],
    [{ ...row, completed: true }], [{ ...row, images: [{}] }]]) await assert.rejects(send({ items }), uncertainWrite);
  await assert.rejects(send({ items: [row], success: false }), uncertainWrite);
  await assert.rejects(send({ error: '请检查内容' }, 422), /请检查内容/);
});

test('a quick note comparison returns only times, accepts an empty list and rejects incomplete reads', async () => {
  const read = (items: unknown, status = 200) => readQuickNoteMatches(async (url, init) => {
    assert.equal(url, '/api/note-items');
    assert.equal(init.method, 'GET');
    return Response.json({ items }, { status });
  }, content);
  assert.deepEqual(await read([]), []);
  assert.deepEqual(await read([row, { ...row, id: 'another', createdAt: null }, { id: 'different', content: '旧文字' }]),
    [row.createdAt, null]);
  for (const rows of [null, [row, row], [null], [{ id: 'third', content: false }]]) await assert.rejects(read(rows));
  await assert.rejects(read([], 206));
});
