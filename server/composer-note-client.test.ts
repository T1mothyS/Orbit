import assert from 'node:assert/strict';
import test from 'node:test';
import { saveComposerNotes } from '../src/services/quick-note.js';
import { definiteRejection, uncertainWrite } from '../src/utils/writeRecovery.js';

const image = { id: 'picture-1', name: '示意.png', mime: 'image/png', size: 1024 };
const other = { ...image, id: 'picture-2' };
const line = '第一行\n\n第二行';
const entry = {
  id: 'note-1', content: line, completed: false, images: [image, other],
  createdAt: '2030-06-01T08:12:00.000Z', updatedAt: '2030-06-01T08:12:00.000Z',
};

test('composer uses one record for images, accepts a photo with no text and keeps photo order', async () => {
  for (const content of [line, '']) {
    const request = { content, imageIds: [image.id, other.id] };
    const notes = await saveComposerNotes(async (path, init) => {
      assert.equal(path, '/api/note-items');
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), request);
      return Response.json({ items: [{ ...entry, content }] }, { status: 201 });
    }, ' ' + content + ' ', request.imageIds, true);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].content, content);
    assert.deepEqual(notes[0].images, entry.images);
    assert.equal(notes[0].id, entry.id);
  }
});

test('composer keeps the draft when image IDs, metadata or the creation receipt disagree', async () => {
  for (const change of [
    { images: undefined }, { images: [other, image] }, { images: [image] }, { images: [image, image] },
    { images: [image, { ...other, size: 0 }] }, { images: [image, { ...other, textOffset: 999 }] },
    { completed: true }, { content: '第一行' }, { updatedAt: null }, { id: '' },
  ]) {
    let posts = 0;
    await assert.rejects(saveComposerNotes(async () => {
      posts++;
      return Response.json({ items: [{ ...entry, ...change }] }, { status: 201 });
    }, line, [image.id, other.id], false), uncertainWrite);
    assert.equal(posts, 1);
  }
  const reject = (message: string) => saveComposerNotes(async () =>
    Response.json({ error: message }, { status: 400 }), line, [], true);
  await assert.rejects(reject('请缩短文字'), definiteRejection);
  await assert.rejects(reject('保存结果未知'), uncertainWrite);
  let calls = 0;
  await assert.rejects(saveComposerNotes(async () => { calls++; throw new Error(); }, ' ', [], false), /请输入/);
  assert.equal(calls, 0);
});
