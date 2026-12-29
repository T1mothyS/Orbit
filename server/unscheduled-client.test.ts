import assert from 'node:assert/strict';
import test from 'node:test';
import { readSuspended, readTaskHistory } from '../src/services/unscheduled.js';
import { JsonRequestError } from '../src/services/json-client.js';
import { setScheduleCompleted } from '../src/services/schedules.js';

const row = {
  id: 'book', title: '借书', type: 'todo', calendar_id: 'personal', start_time: '2033-01-01T09:00:00',
  is_unscheduled: true, all_day: false, is_completed: false, category: 'life', priority: 'medium',
};

test('suspended tasks have stable ordering including legacy rows without update dates', async () => {
  const rows = await readSuspended(async (url, init) => {
    assert.equal(url, '/api/schedules/unscheduled');
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    return Response.json({ schedules: [row, { ...row, id: 'soon', updated_at: '2030-02-03' }, { ...row, id: 'also' }] });
  }, new AbortController().signal);
  assert.deepEqual(rows.map(item => item.id), ['soon', 'also', 'book']);
  assert.equal(rows[1].updated_at, '');
  assert.deepEqual(rows[2].reminders, []);
});

test('a damaged task list cannot be used as a confirmed empty result or replace an earlier read', async () => {
  for (const data of [{}, { schedules: [null] }, { error: 'failed', schedules: [] }, { schedules: [row, row] },
    ...[{ is_unscheduled: false }, { type: 'event' }, { updated_at: {} }, { notes: [] }, { id: '' }]
      .map(patch => ({ schedules: [{ ...row, ...patch }] }))]) {
    await assert.rejects(readSuspended(async () => Response.json(data), new AbortController().signal), JsonRequestError);
  }
});

test('history retains both completed and reopened entries and checks the selected task before displaying notes', async () => {
  const record = { id: 'completed', completedAt: '2031-01-01', note: null, reopenedAt: null };
  const current = { ...record, id: 'other', sourceId: 'book', sourceType: 'schedule', userId: 'reader',
    instanceId: null, reopenedAt: '2031-01-01T11:00:00Z' };
  const history = (completions: unknown) => readTaskHistory(async (url, init) => {
    assert.equal(url, '/api/history?sourceType=schedule&sourceId=book');
    assert.equal(init.method, 'GET');
    return Response.json({ completions });
  }, 'reader', 'book', new AbortController().signal);
  assert.deepEqual(await history([record, current]), [record, { ...record, id: 'other', reopenedAt: current.reopenedAt }]);
  for (const invalid of [{}, [record, record], ...[{ userId: 'writer' }, { sourceId: 'movie' }, { sourceType: 'reminder' },
    { instanceId: 'monthly' }, { completedAt: '' }, { reopenedAt: {} }, { note: [] },
    { completedAt: '2030-02-30' }, { reopenedAt: 'not a date' }].map(patch => [{ ...current, ...patch }])]) {
    await assert.rejects(history(invalid), JsonRequestError);
  }
});

test('task readers abort a late response and an uncertain toggle retains the reported reason for the status check', async () => {
  const controller = new AbortController();
  await assert.rejects(readSuspended(async () => {
    controller.abort();
    return Response.json({ schedules: [row] });
  }, controller.signal), { name: 'AbortError' });
  await assert.rejects(setScheduleCompleted(async () => Response.json({ error: '合成更新失败' }, { status: 503 }),
    row.id, true), { name: 'UnknownWrite', message: '合成更新失败' });
});

test('a partial task or history result cannot establish an empty list', async () => {
  const signal = new AbortController().signal;
  for (const status of [202, 206]) {
    await assert.rejects(readSuspended(async () => Response.json({ schedules: [] }, { status }), signal), /待办内容不完整/);
    await assert.rejects(readTaskHistory(async () => Response.json({ completions: [] }, { status }), 'reader', row.id, signal),
      /待办内容不完整/);
  }
});
