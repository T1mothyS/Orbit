import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonFetcher } from '../src/services/json-client.js';
import { changeDailyCompletion, readDailyCompletion } from '../src/services/daily-action-completion.js';

const target = { id: 'reminder:album:blue', sourceType: 'reminder', sourceId: 'album', instanceId: 'blue', completed: true } as const;
const receipt = { ...target, id: 'done', userId: 'owner', completedAt: '2031-03-02T09:00:00Z', reopenedAt: null };
const expected = { completion: receipt, task: { id: 'album', currentCycle: { id: 'next' } } };
const call = (json: unknown, status = 200) => changeDailyCompletion('owner', async (path, init) => {
  assert.equal(path, '/api/cycle-reminders/album/complete');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(String(init.body)), { cycleId: 'blue' });
  return Response.json(json, { status });
}, target);

test('the receipt for this cycle is authoritative after the task advances', async () => {
  await call(expected);
  await assert.rejects(call({ ...expected, task: { id: 'other' } }), { name: 'UnknownWrite' });
  for (const patch of [{ id: '' }, { sourceId: 'other' }, { instanceId: 'next' }, { sourceType: 'schedule' },
    { userId: 'other' }, { completedAt: 'no date' }, { completedAt: '2031-02-31T00:00:00Z' },
    { reopenedAt: receipt.completedAt }]) {
    await assert.rejects(call({ ...expected, completion: { ...receipt, ...patch } }), { name: 'UnknownWrite' });
  }
  for (const status of [202, 206, 503]) await assert.rejects(call(expected, status), { name: 'UnknownWrite' });
  await assert.rejects(call({ error: '当前周期已变' }, 409), /当前周期已变/);
});

test('a retry checks exactly one earlier period by GET, never the next cycle or the latest action list', async () => {
  const selected = { id: 'blue', taskId: 'album', periodStart: '2031-03-01', dueDate: '2031-03-02', status: 'completed',
    completedAt: '2031-03-02T11:00:00' };
  const next = { ...selected, id: 'next', status: 'pending', completedAt: null };
  async function read(...history: unknown[]) {
    const fetcher: JsonFetcher = async (path, init) => {
      assert.equal(path, '/api/cycle-reminders/album/history');
      assert.equal(init.method, 'GET');
      return Response.json({ history });
    };
    return readDailyCompletion('owner', fetcher, target);
  }
  assert.equal(await read(next, selected), true);
  assert.equal(await read({ ...next, id: 'blue', status: 'expired' }), false);
  for (const history of [[next], [selected, selected], [{ ...selected, taskId: 'other' }], [{ ...selected, completedAt: '' }],
    [{ ...selected, completedAt: '2031-02-31T00:00:00Z' }],
    [{ ...next, id: 'blue', status: 'cancelled' }]]) await assert.rejects(read(...history));
});
