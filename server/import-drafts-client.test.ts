import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmImportDraft, readImportDrafts, type Draft } from '../src/services/import-drafts.js';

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

const sent: Draft = { ...draft, kind: 'schedule', dueTime: '08:00', reminderOffsets: [1, 0], actionGuide: '带好材料' };
const task: Draft = { ...sent, kind: 'recurring', title: ' 缴费 ', recurrence: { frequency: 'monthly', interval: null } };
const saved = {
  import: { id: item.id, status: 'confirmed', draft: sent },
  created: { id: 'event', type: 'todo', title: sent.title, start_time: '2028-02-29T08:00:00' },
};
const savedTask = {
  import: { ...saved.import, draft: task },
  created: { id: 'task', type: 'generic', name: '缴费', config: { rule: { anchorDate: task.dueDate } } },
};
const committed = { operationId: item.id, state: 'committed', result: saved };

function confirmation(first: Response | Error, second?: Response | Error, input = sent) {
  const calls: Array<[string, string | undefined, unknown]> = [];
  const result = confirmImportDraft(async (path, init) => {
    calls.push([path, init.method, init.body ? JSON.parse(String(init.body)) : null]);
    const response = calls.length === 1 ? first : second;
    if (!response || response instanceof Error) throw response ?? new Error('Unexpected call');
    return response;
  }, item.id, input);
  return {
    result, verify() {
      const expected: typeof calls = [['/api/ai/imports/one/confirm', 'POST', { draft: input }]];
      if (second) expected.push(['/api/operations/ai-import/one', 'GET', null]);
      assert.deepEqual(calls, expected);
    },
  };
}

test('draft confirmation accepts matching todo, all-day and recurring receipts and the direct legacy flag', async () => {
  const day = { ...sent, dueTime: null, reminderOffsets: [] };
  const allDay = { import: { ...saved.import, draft: day }, created: { ...saved.created, start_time: '2028-02-29T00:00:00' } };
  for (const [result, input] of [[saved, sent], [savedTask, task], [allDay, day], [{ success: true }, sent]] as const) {
    const call = confirmation(Response.json(result), undefined, input);
    await call.result;
    call.verify();
  }
});

test('an incomplete direct result checks the same import once without repeating the write', async () => {
  for (const first of [new TypeError('offline'), new DOMException('timeout', 'TimeoutError'),
    Response.json(saved, { status: 206 }), Response.json(saved, { status: 202 }),
    Response.json(saved, { headers: { 'Content-Range': 'bytes 0-20/50' } }), new Response('{'),
    Response.json({ success: false }), Response.json({ error: '无法确认' }, { status: 400 }),
    Response.json({ error: '稍后重试' }, { status: 503 })]) {
    const call = confirmation(first, Response.json(committed));
    await call.result;
    call.verify();
  }
});

test('draft confirmation never attributes another record, changed inputs or invalid created item to this draft', async () => {
  for (const result of [
    {}, { success: true, import: null }, { ...saved, success: false }, { ...saved, error: '未成功' },
    { ...saved, import: { ...saved.import, id: 'other' } }, { ...saved, import: { ...saved.import, status: 'draft' } },
    ...[{ title: '其他' }, { kind: 'recurring' }, { dueDate: '2028-03-01' }, { dueTime: null },
      { actionGuide: '' }, { reminderOffsets: [0, 1] }, { reminderOffsets: [1] },
      { recurrence: { frequency: 'monthly' } }].map(change => ({
      ...saved, import: { ...saved.import, draft: { ...sent, ...change } },
    })),
    ...[null, { ...saved.created, id: '' }, { ...saved.created, title: '其他' },
      { ...saved.created, start_time: '2028-02-29T08:01:00' }, savedTask.created].map(created => ({ ...saved, created })),
  ]) {
    const call = confirmation(Response.json(result), Response.json({ ...committed, result }));
    await assert.rejects(call.result, /创建结果待核对。请先查看日程/);
    call.verify();
  }
});

test('a monthly confirmation must match the submitted rule and the created task', async () => {
  for (const result of [
    { ...savedTask, created: { ...savedTask.created, name: '别的事项' } },
    { ...savedTask, created: { ...savedTask.created, config: { rule: { anchorDate: '2028-03-01' } } } },
    { ...savedTask, import: { ...savedTask.import, draft: { ...task, recurrence: { frequency: 'yearly' } } } },
  ]) {
    const call = confirmation(Response.json(result), Response.json({ ...committed, result }), task);
    await assert.rejects(call.result, /创建结果待核对。请先查看周期事务/);
    call.verify();
  }
});

test('missing or conflicting operation evidence cannot confirm or rule out a write', async () => {
  for (const second of [
    Response.json({ ...committed, operationId: 'other' }), Response.json({ ...committed, state: 'uncommitted' }),
    Response.json({ ...committed, result: { success: true } }), Response.json({ operationId: item.id, state: 'durability_unknown' }),
    Response.json(committed, { status: 206 }), Response.json(committed, { headers: { 'Content-Range': 'bytes 1-2/9' } }),
    new TypeError('offline'), new Response('', { status: 404 }),
  ]) {
    const call = confirmation(Response.json({ error: '服务暂时不可用' }, { status: 503 }), second);
    await assert.rejects(call.result, /创建结果待核对.*服务暂时不可用/);
    call.verify();
  }
});

test('only explicit rejection or a checked uncommitted import is reported as such', async () => {
  const rejected = confirmation(Response.json({ error: '请检查日期' }, { status: 400 }));
  await assert.rejects(rejected.result, /^Error: 请检查日期$/);
  rejected.verify();
  const missing = confirmation(new TypeError('offline'), Response.json({ state: 'uncommitted', operationId: item.id }));
  await assert.rejects(missing.result, /尚未创建/);
  missing.verify();
  const closed = confirmation(new DOMException('页面已关闭', 'AbortError'));
  await assert.rejects(closed.result, { name: 'AbortError' });
  closed.verify();
});
