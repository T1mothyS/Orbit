import assert from 'node:assert/strict';
import test from 'node:test';
import { saveCheckinNote } from '../src/services/checkin-notes.js';

const stamp = '2031-01-01T05:00:00.000Z';
const target = { timezone: 'America/Los_Angeles', projectId: 'reading' };
const record = {
  id: 'note-1', projectId: target.projectId, revisionId: null, instanceId: null, day: '2030-12-31',
  plannedAt: null, submittedAt: stamp, updatedAt: stamp, actualAt: stamp, version: 1,
  note: '书单', outcome: 'completed' as const, numberValue: null, choices: [], photoIds: [],
};
const json = (value: unknown, status = 200) => async () => Response.json(value, { status });

test('a quick note retains the server date in its own time zone and the edit target', async () => {
  assert.deepEqual(await saveCheckinNote(json({ record, created: true }), target, ' 书单 '), record);
  const edited = { ...record, version: 2, note: '下一本', updatedAt: '2031-01-02T00:00:00.000Z' };
  const edit = (patch: object) => saveCheckinNote(json({ created: false, record: { ...edited, ...patch } }), { original: record }, edited.note);
  assert.deepEqual(await edit({}), edited);
  for (const delta of [{ id: 'else' }, { version: 1 }, { version: 3 }, { day: '2031-01-01' }, { note: '旧的' },
    { actualAt: edited.updatedAt }, { submittedAt: edited.updatedAt }, { projectId: null }]) {
    assert.equal(await edit(delta), undefined);
  }
});

test('no partial, contradictory or unrelated quick note gives a success receipt', async () => {
  const reply = { record, created: true };
  const save = (v: unknown, status = 200) => saveCheckinNote(json(v, status), target, record.note);
  for (const status of [201, 202, 206, 503]) assert.equal(await save(reply, status), undefined);
  for (const delta of [{ record: undefined }, { created: false }, { created: undefined }, { success: false }, { error: '未确认' }]) {
    assert.equal(await save({ ...reply, ...delta }), undefined);
  }
  for (const delta of [{ id: '' }, { projectId: null }, { revisionId: 'plan' }, { actualAt: '2030-12-31T18:00:00Z' },
    { plannedAt: stamp }, { instanceId: 'slot' }, { choices: ['其他'] }, { version: 2 }, { day: '2031-01-01' },
    { numberValue: 1 }, { photoIds: ['file'] }, { outcome: 'offTarget' }, { updatedAt: '2031-01-01T05:01:00Z' }]) {
    assert.equal(await save({ ...reply, record: { ...record, ...delta } }), undefined);
  }
  await assert.rejects(save({ error: '项目不可用' }, 400), /项目不可用/);
});
