import assert from 'node:assert/strict';
import test from 'node:test';
import { readImportDrafts } from '../src/services/import-drafts.js';

const draft = { title: '合成事项', kind: 'schedule', dueDate: '2028-02-29', reminderOffsets: [], warnings: [] };
const item = { id: 'one', expiresAt: '2028-03-01T07:15:00+08:00', draft };
const read = (json: unknown, status = 200) => readImportDrafts(async (path, init) => {
  assert.equal(path, '/api/ai/imports?status=draft');
  assert.equal(init.method, 'GET');
  return Response.json(json, { status });
}, new AbortController().signal);

test('pending import rows preserve sparse earlier drafts and original date text for editing', async () => {
  const second = { ...item, id: 'two', status: 'draft', draft: { ...draft, title: '待核对',
    kind: 'recurring', dueDate: '2028-02-30', dueTime: null, recurrence: { frequency: 'once' }, confidence: { dueDate: 0 } } };
  const imports = [item, second];
  assert.deepEqual(await read({ imports }), imports);
  assert.deepEqual(await read({ imports: [] }), []);
});

test('a stored null interval does not block other pending imports', async () => {
  const stored = { ...item, id: 'legacy', draft: { ...draft, kind: 'recurring',
    recurrence: { frequency: 'interval', interval: null, unit: 'day' } } };
  const imports = [item, stored];
  assert.deepEqual(await read({ imports }), imports);
});

test('pending import list rejects partial results and cannot confuse malformed rows with an empty list', async () => {
  for (const status of [202, 206]) await assert.rejects(read({ imports: [item] }, status), /导入草稿/);
  for (const body of [{}, { imports: [null] }, { imports: [] , success: false }, { imports: [item, item] }]) {
    await assert.rejects(read(body), /导入草稿/);
  }
  for (const change of [{ id: '' }, { status: 'confirmed' }, { expiresAt: '2027-02-29T12:00:00Z' }, { draft: null }]) {
    await assert.rejects(read({ imports: [item, { ...item, id: 'two', ...change }] }), /导入草稿/);
  }
  for (const change of [{ title: 1 }, { warnings: [{}] }, { reminderOffsets: [null] }, { confidence: { title: {} } },
    { recurrence: { frequency: {} } }, { recurrence: { frequency: 'interval', interval: 'invalid' } },
    { recurrence: null }, { actionGuide: [] }, { dueTime: {} }]) {
    await assert.rejects(read({ imports: [{ ...item, draft: { ...draft, ...change } }] }), /导入草稿/);
  }
});

test('closing a pending import list prevents a delayed response from publishing rows', async () => {
  const controller = new AbortController();
  await assert.rejects(readImportDrafts(async () => {
    controller.abort();
    return Response.json({ imports: [item] });
  }, controller.signal), { name: 'AbortError' });
});
