import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSchedule, sameScheduleEdit } from '../src/utils/schedule-changes.js';
import { readSchedule, saveSchedule, scheduleRow } from '../src/services/schedules.js';
import { JsonRequestError } from '../src/services/json-client.js';

const event = scheduleRow({
  id: 'fall', type: 'event', title: '接车', calendar_id: 'personal', start_time: '2030-11-03T01:10:25.123-04:00',
  end_time: '2030-11-03T01:10:37.234-05:00', all_day: false, is_completed: false, is_repeated: false,
  notes: '地铁', location: '北站', priority: 'medium', category: 'other', reminders: ['10', '30'],
});

test('a schedule comparison takes single-sided changes and waits for each independent decision', () => {
  const mine = { ...event, title: '到站', notes: '公交', priority: 'high' as const };
  const current = { ...event, title: '接站', notes: '打车', location: '南站', is_completed: true, calendar_id: 'work' };
  const pending = compareSchedule(event, mine, current, {});
  assert.equal(pending.ready, false);
  assert.deepEqual(pending.changes.filter(c => c.conflict).map(c => c.field), ['title', 'notes']);
  assert.equal(compareSchedule(event, mine, current, { title: 'latest' }).ready, false);
  const result = compareSchedule(event, mine, current, { title: 'latest', notes: 'mine' });
  assert.equal(result.ready, true);
  assert.deepEqual(result.merged, { ...current, notes: '公交', priority: 'high' });
  assert.equal(mine.location, '北站');
  assert.equal(current.notes, '打车');
});

test('the chosen time, reminder and type stay together, including both sides of a repeated hour', () => {
  const latest = { ...event, start_time: '2030-11-03T01:10:25.123-05:00' };
  const draft = { ...event, reminders: ['60'] };
  const compare = compareSchedule(event, draft, latest, {});
  assert.equal(compare.ready, false);
  assert.deepEqual(compare.changes.map(c => c.field), ['timing']);
  assert.deepEqual(compareSchedule(event, draft, latest, { timing: 'mine' }).merged, draft);
  assert.deepEqual(compareSchedule(event, draft, latest, { timing: 'latest' }).merged, latest);
  const suspended = { ...event, type: 'todo' as const, is_unscheduled: true, reminders: [], end_time: '' };
  const recurring = { ...latest, is_repeated: true, repeat_rule: 'weekly' };
  assert.equal(compareSchedule(event, suspended, recurring, {}).ready, false);
  const picked = compareSchedule(event, suspended, recurring, { timing: 'mine' }).merged;
  assert.deepEqual(picked, { ...suspended, start_time: latest.start_time, repeat_rule: '' });
  assert.equal(sameScheduleEdit(picked, suspended), true);
});

test('the editor compares real values, preserving precision but accepting normalized absent and all-day values', () => {
  const day = { ...event, all_day: true, start_time: '2030-11-03', end_time: '2030-11-05', notes: undefined };
  assert.equal(sameScheduleEdit(day, { ...day, notes: '', start_time: day.start_time + 'T00:00:00' }), true);
  assert.equal(sameScheduleEdit(day, { ...day, end_time: undefined }), false);
  assert.equal(sameScheduleEdit(event, { ...event, end_time: '2030-11-03T01:10:37-05:00' }), false);
  assert.equal(sameScheduleEdit(event, { ...event, reminders: ['10'] }), false);
  assert.equal(sameScheduleEdit(event, { ...event, updated_at: 'later', description: 'unrelated' }), true);
  for (const changed of [{ location: '' }, { is_completed: true }, { category: 'work' }, { calendar_id: 'work' }]) {
    assert.equal(sameScheduleEdit(event, { ...event, ...changed }), false);
  }
});

test('conditional schedule edits replay only the opaque revision supplied by the selected detail', async () => {
  for (const expectedState of ['version-1', undefined]) {
    const entry = await readSchedule(async () => Response.json({ schedule: event, expectedState }), event.id);
    const fields = { title: '车站见' };
    const sent: unknown[] = [];
    const saved = await saveSchedule(async (url, init) => {
      sent.push([url, init.method, JSON.parse(String(init.body))]);
      return Response.json({ schedule: { ...event, ...fields } });
    }, entry, fields);
    assert.deepEqual(sent, [['/api/schedules/fall', 'PUT', { ...fields, ...(expectedState ? { expectedState } : {}) }]]);
    assert.equal(saved.title, fields.title);
  }
});

test('an interrupted, malformed or unrelated edit receipt cannot authorize a silent retry', async () => {
  const entry = { schedule: event, expectedState: 'v1' };
  for (const response of [Response.json({}), Response.json({ error: '稍后核对' }, { status: 503 }),
    Response.json({ schedule: { ...event, id: 'spring' } }), Response.json({ schedule: event, success: false })]) {
    await assert.rejects(saveSchedule(async () => response, entry, {}), { name: 'UnknownWrite' });
  }
  await assert.rejects(saveSchedule(async () => { throw new TypeError('offline'); }, entry, {}), { name: 'UnknownWrite' });
  for (const status of [400, 409]) {
    await assert.rejects(saveSchedule(async () => Response.json({ error: '无法修改' }, { status }), entry, {}),
      error => error instanceof JsonRequestError && error.status === status);
  }
});

test('a later independent change does not undo a confirmed edit or require a second write', () => {
  const draft = { ...event, title: '站台' };
  for (const later of [{ is_completed: true }, { location: '东门' }, { calendar_id: 'other' }]) {
    const latest = { ...draft, ...later };
    const read = compareSchedule(event, draft, latest, {});
    assert.equal(read.aligned, true);
    assert.deepEqual(read.merged, latest);
  }
  const other = { ...event, title: '等候区' };
  assert.equal(compareSchedule(event, draft, other, {}).aligned, false);
  assert.equal(compareSchedule(event, draft, other, { title: 'latest' }).aligned, true);
  assert.equal(compareSchedule(event, draft, other, { title: 'mine' }).aligned, false);
});

test('a timed to all-day rebase describes and applies the existing reminder cancellation rule', () => {
  const day = { ...event, all_day: true, start_time: '2030-11-03', end_time: '' };
  const draft = { ...day, start_time: '2030-11-04' };
  assert.equal(compareSchedule(day, draft, event, {}).clearsReminder, true);
  assert.deepEqual(compareSchedule(day, draft, event, { timing: 'mine' }).merged.reminders, []);
  assert.deepEqual(compareSchedule(day, draft, event, { timing: 'latest' }).merged, event);
  const keep = compareSchedule(day, draft, { ...day, notes: '纸质票' }, {});
  assert.equal(keep.clearsReminder, false);
  assert.deepEqual(keep.merged.reminders, day.reminders);
});

test('editing an explicit reminder list needs an actual array in both PUT and PATCH receipts', async () => {
  const entry = { schedule: event, expectedState: 'version' };
  const fields = { reminders: [], reminder_enabled: false };
  for (const method of ['PUT', 'PATCH'] as const) {
    const sent: unknown[] = [];
    const reply = (reminders?: string[]) => saveSchedule(async (url, init) => {
      sent.push([url, init.method, JSON.parse(String(init.body))]);
      return Response.json({ schedule: { ...event, reminders } });
    }, entry, fields, method);
    assert.deepEqual((await reply([])).reminders, []);
    await assert.rejects(reply(), { name: 'UnknownWrite' });
    assert.deepEqual(sent, [0, 1].map(() => ['/api/schedules/fall', method, { ...fields, expectedState: 'version' }]));
  }
});

test('display defaults from a partial schedule cannot be sent as edits', async () => {
  const partial = { ...event, reminders: undefined };
  const entry = await readSchedule(async () => Response.json({ schedule: partial, expectedState: 'version' }), event.id);
  assert.deepEqual(entry.schedule.reminders, []);
  assert.equal(entry.remindersOmitted, true);
  let writes = 0;
  await assert.rejects(saveSchedule(async () => {
    writes++;
    return Response.json({ schedule: partial });
  }, entry, { title: '改名', reminders: entry.schedule.reminders }), /日程内容不完整/);
  assert.equal(writes, 0);
});
