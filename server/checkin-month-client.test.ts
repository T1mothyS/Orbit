import test from 'node:test';
import assert from 'node:assert/strict';
import { readCheckinMonth } from '../src/services/checkin-read.js';
import { JsonRequestError, type JsonFetcher } from '../src/services/json-client.js';

const signal = new AbortController().signal;
const projectId = 'read & walk';
function empty(month: string, size: number) {
  const days = Array.from({ length: size }, (_, index) => ({
    day: month + '-' + String(index + 1).padStart(2, '0'),
    scheduled: 0, planned: 0, completed: 0, missed: 0, incomplete: 0, offTarget: 0, adHoc: 0,
  }));
  return { month, currentMonth: '2032-03', days, planned: 0, completed: 0, adHoc: 0,
    totalRecords: 0, perfectDays: 0, currentStreak: 0, longestStreak: 0, tracks: [] };
}
const month = '2032-02', february = empty(month, 29);
const days = february.days.map((row, i) => i ? row : { ...row, scheduled: 3, planned: 2, completed: 1, incomplete: 1 });
const trend = { unit: '页', points: [{ day: days[0].day, value: 15 }] };
const track = { projectId, name: '阅读', currentStreak: 0, longestStreak: 1, days, trend, planned: 2, completed: 1 };
const choices = { records: 1, options: [{ label: '小说', count: 1 }, { label: '诗集', count: 1 }] };
const result = { ...february, longestStreak: 1, days, planned: 2, completed: 1, totalRecords: 1, tracks: [track], choices };
const reply = (data: unknown, status = 200): JsonFetcher => async (_, options) => {
  assert.equal(options.method || 'GET', 'GET');
  assert.equal(options.body, undefined);
  assert.ok(options.signal);
  return Response.json(data, { status });
};
test('the check-in calendar keeps whole named months, leap days and a single selected project', async () => {
  for (const [date, size] of [['0001-01', 31], ['0100-02', 28], ['2000-02', 29], ['2025-04', 30], ['2032-03', 31]] as const) {
    const data = empty(date, size);
    assert.deepEqual(await readCheckinMonth(reply(data), signal, date, ''), data);
  }
  assert.deepEqual(await readCheckinMonth(reply(empty('2032-03', 31)), signal, '', ''), empty('2032-03', 31));
  assert.deepEqual(await readCheckinMonth(async (url, options) => {
    assert.equal(url, '/api/checkin/month?month=2032-02&projectId=read+%26+walk');
    return reply(result)(url, options);
  }, signal, month, projectId), result);
});

test('check-in month refuses a partial or different scope and inconsistent day columns', async () => {
  for (const invalid of [
    {}, { ...result, success: false }, { ...result, currentMonth: '2032-01' },
    { ...result, tracks: [] }, { ...result, tracks: [track, track] },
    { ...result, tracks: [{ ...track, projectId: 'other' }] },
    { ...result, days: days.slice(0, -1) }, { ...result, days: [...days].reverse() },
    { ...result, days: [{ ...days[0], planned: -1 }, ...days.slice(1)] },
    { ...result, days: [{ ...days[0], missed: 1 }, ...days.slice(1)] },
    { ...result, perfectDays: 1 }, { ...result, totalRecords: 0 }, { ...result, adHoc: null },
    { ...result, tracks: [{ ...track, days: [] }] }, { ...result, tracks: [{ ...track, completed: 10 }] },
    { ...result, tracks: [{ ...track, trend: { ...trend, points: [...trend.points, ...trend.points] } }] },
    { ...result, tracks: [{ ...track, trend: { ...trend, points: [{ day: '2032-03-01', value: 12 }] } }] },
    { ...result, choices: { records: 0, options: [] } }, { ...result, choices: { records: 1, options: [null] } },
  ]) await assert.rejects(readCheckinMonth(reply(invalid), signal, month, projectId), JsonRequestError);
  await assert.rejects(readCheckinMonth(reply(result, 206), signal, month, projectId), JsonRequestError);
  await assert.rejects(readCheckinMonth(reply(february), signal, '', ''), JsonRequestError);
  await assert.rejects(readCheckinMonth(reply(february), signal, '2031-02', ''), JsonRequestError);
});

test('the overview and project rows agree on planned items while free notes need no project', async () => {
  const free = { ...february, days: february.days.map((row, i) => i ? row : { ...row, adHoc: 1 }),
    totalRecords: 1, adHoc: 1 };
  assert.deepEqual(await readCheckinMonth(reply(free), signal, month, ''), free);
  const selected = { ...free, tracks: [
    { projectId, name: track.name, days: february.days, completed: 0, planned: 0, currentStreak: 0, longestStreak: 0 },
  ] };
  const shifted = { ...track,
    days: days.map((row, i) => ({ ...days[i === 0 ? 1 : i === 1 ? 0 : i], day: row.day })),
    trend: { ...trend, points: [{ ...trend.points[0], day: days[1].day }] },
  };
  // Each track is valid on its own. Only the mismatch with the overview fails.
  const matchedNote = { ...free, tracks: [{ ...selected.tracks[0], days: free.days }] };
  const matchedPlan = { ...result, days: shifted.days, tracks: [shifted] };
  assert.deepEqual(await readCheckinMonth(reply(matchedNote), signal, month, projectId), matchedNote);
  assert.deepEqual(await readCheckinMonth(reply(matchedPlan), signal, month, projectId), matchedPlan);
  for (const [value, key] of [
    [selected, projectId], [{ ...result, tracks: [shifted] }, projectId],
    [{ ...result, choices: undefined, tracks: [] }, ''],
    [{ ...result, choices: { records: 1, options: [] } }, projectId],
    [{ ...result, choices: { records: 1, options: [choices.options[0], choices.options[0]] } }, projectId],
    [{ ...result, choices: { records: 1, options: [{ label: '未知', count: 0 }] } }, projectId],
  ] as const) await assert.rejects(readCheckinMonth(reply(value), signal, month, key), JsonRequestError);
});

test('only selected streaks match the overview, and one record can select multiple options', async () => {
  assert.deepEqual(await readCheckinMonth(reply(result), signal, month, projectId), result);
  for (const invalid of [
    { ...result, currentStreak: 1 }, { ...result, longestStreak: 2 },
  ]) await assert.rejects(readCheckinMonth(reply(invalid), signal, month, projectId), JsonRequestError);
  const { choices: _choices, ...totals } = result;
  const all = { ...totals, currentStreak: 2, longestStreak: 3 };
  assert.deepEqual(await readCheckinMonth(reply(all), signal, month, ''), all);
});

test('the selected empty track is still shown on the calendar', async () => {
  const blank = { projectId, name: track.name, days: february.days, planned: 0, completed: 0, currentStreak: 0, longestStreak: 0 };
  const selected = { ...february, tracks: [blank] };
  assert.deepEqual(await readCheckinMonth(reply(selected), signal, month, projectId), selected);
  await assert.rejects(readCheckinMonth(reply(selected), signal, month, ''), JsonRequestError);
});

test('trend dates need a corresponding record, including zero and negative values in notes', async () => {
  const rows = february.days.map((row, i) => i < 2 ? { ...row, adHoc: 1 } : row);
  const points = [{ day: days[0].day, value: 0 }, { day: days[1].day, value: -7 }];
  const notes = { ...february, days: rows, adHoc: 2, totalRecords: 2, tracks: [
    { projectId, name: track.name, days: rows, planned: 0, completed: 0, currentStreak: 0, longestStreak: 0, trend: { unit: '度', points } },
  ] };
  assert.deepEqual(await readCheckinMonth(reply(notes), signal, month, ''), notes);
  const invalid = { ...notes, tracks: [{ ...notes.tracks[0], trend: { unit: '度', points: [
    ...points, { day: days[2].day, value: 10 },
  ] } }] };
  await assert.rejects(readCheckinMonth(reply(invalid), signal, month, ''), JsonRequestError);
});

test('the count of records with choices is bounded by monthly records and option selections', async () => {
  const combined = days.map((row, i) => i ? row : { ...row, adHoc: 1 });
  const withNote = { ...result, adHoc: 1, totalRecords: 2, days: combined, tracks: [{ ...track, days: combined }] };
  for (const invalid of [
    { ...result, choices: { records: 2, options: choices.options } },
    { ...withNote, choices: { records: 2, options: [choices.options[0]] } },
  ]) await assert.rejects(readCheckinMonth(reply(invalid), signal, month, projectId), JsonRequestError);
});
