import assert from 'node:assert/strict';
import test from 'node:test';
import { saveNoteLines, readNoteLineMatches } from '../src/services/quick-note.js';
import { uncertainWrite } from '../src/utils/writeRecovery.js';

const text = '  寄明信片  \r\n\n备好邮票\n寄明信片  ';
const items = ['寄明信片', '备好邮票', '寄明信片'].map((content, i) => ({ content, id: 'row-' + i }));
const write = (rows: unknown, status = 201) => saveNoteLines(async (url, init) => {
  assert.equal(url, '/api/note-items');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(String(init.body)), { content: text.trim() });
  return Response.json({ items: rows }, { status });
}, text);

test('assistant quick note preserves one receipt per nonempty line including repeats', async () => {
  assert.deepEqual(await write(items), items);
  for (const rows of [null, items.slice(0, 2), [items[0], items[1], items[0]],
    [items[1], items[0], items[2]], [...items, { id: 'extra', content: '未提交' }]]) {
    await assert.rejects(write(rows), uncertainWrite);
  }
  await assert.rejects(write(items, 206), uncertainWrite);
  await assert.rejects(saveNoteLines(async () => { throw new Error('unexpected request'); }, ' \n '), /请输入/);
});

test('assistant line comparison reads once, keeps repeated text and returns no inferred id', async () => {
  let calls = 0;
  const createdAt = '2026-12-01T09:08:00.000Z';
  const matches = await readNoteLineMatches(async (_url, init) => {
    assert.equal(init.method, 'GET');
    calls++;
    return Response.json({ items: [{ ...items[0], createdAt }, { id: 'other', content: '别的文本' }] });
  }, text);
  assert.deepEqual(matches, [
    { positions: [1, 3], dates: [createdAt] },
    { positions: [2], dates: [] },
  ]);
  assert.equal(calls, 1);
});
