import test from 'node:test';
import assert from 'node:assert/strict';
import { readActionCenter } from '../src/services/action-center.js';
import { JsonRequestError, type JsonFetcher } from '../src/services/json-client.js';

const row = {
  id: 'schedule:book', sourceType: 'schedule', sourceId: 'book', instanceId: null, title: '还书',
  dueAt: '2033-01-02T10:25:00', status: 'upcoming', priority: 'medium', nextAction: '',
  itemType: 'todo', allDay: false, isUnscheduled: false, completedAt: null, completionId: null, proof: null,
};
const legacy = {
  next: row, unscheduled: [], today: [], tomorrow: [row], upcoming: [row], overdue: [], completedToday: [],
  generatedAt: '2033-01-01T07:45:00.000Z', upcomingDays: 3,
};
const current = { ...legacy, timezone: 'Asia/Shanghai', date: '2033-01-01' };
const canceled = new AbortController();
canceled.abort();
function read(value: unknown, status = 200) {
  return readActionCenter(async () => Response.json(value, { status }), 3, new AbortController().signal);
}

test('Today accepts old groups and overlapping tomorrow and upcoming lists and preserves time and proof details', async () => {
  const before = await read(legacy);
  assert.equal(before.timezone, undefined);
  assert.deepEqual(before.upcoming, before.tomorrow);
  const proof = { note: '已办', amountCents: 0, currency: 'EUR', billDate: null, attachments: [] };
  const completed = { ...row, status: 'completed', sourceType: 'reminder', itemType: 'recurring', id: 'past',
    completedAt: current.generatedAt, completionId: 'signed', proof };
  const data = await read({ ...current, completedToday: [completed] });
  assert.equal(data.timezone, current.timezone);
  assert.equal(data.date, current.date);
  assert.deepEqual(data.completedToday, [completed]);
  assert.equal(data.generatedAt, current.generatedAt);
});

test('Today refuses partial lists, wrong ranges, inconsistent rows and invalid metadata', async () => {
  for (const patch of [
    { error: '暂无' }, { success: false }, { upcomingDays: 14 }, { timezone: 'Invalid/Zone' },
    { date: '2032-02-30' }, { generatedAt: '昨天' }, { completedToday: undefined }, { unscheduled: {} },
    { today: [row] }, { upcoming: [null] }, { upcoming: [row, row] },
    ...[{ id: '' }, { title: {} }, { itemType: 'recurring' }, { proof: { attachments: {} } },
      { priority: [] }, { sourceType: 'reminder' }, { isUnscheduled: true }, { completionId: [] },
      { dueAt: {} }].map(part => ({ tomorrow: [{ ...row, ...part }] })),
  ]) await assert.rejects(read({ ...current, ...patch }), /今日事项返回不完整/);
});

test('Today status codes, interrupted reads and cancellation never become empty collections', async () => {
  for (const status of [401, 403, 409, 429, 503]) {
    await assert.rejects(read({}, status), error => error instanceof JsonRequestError && error.status === status);
  }
  let reads = 0;
  const fetcher: JsonFetcher = async (path, init) => {
    reads++;
    assert.equal(path, '/api/action-center?upcomingDays=3');
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal);
    throw new TypeError('offline');
  };
  await assert.rejects(readActionCenter(fetcher, 3, new AbortController().signal), /离线/);
  await assert.rejects(readActionCenter(fetcher, 3, canceled.signal), { name: 'AbortError' });
  assert.equal(reads, 1);
});

test('a pending or partial Today response cannot confirm a list even when all groups are present', async () => {
  for (const status of [202, 206]) await assert.rejects(read(current, status), /今日事项返回不完整/);
});
