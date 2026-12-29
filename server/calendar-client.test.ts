import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createCalendarSchedule, deleteSchedule, readCalendar, readCycleDate, readSchedule, readScheduleCandidates,
  saveCycleDate, saveSchedule, scheduleRow, setScheduleCompleted,
} from '../src/services/schedules.js';

const event = {
  id: 'last', type: 'event', title: '旅行', calendar_id: 'personal',
  start_time: '2030-12-31T16:30:00Z', priority: 'medium', category: 'other',
};
function listing(data: unknown) {
  return readCalendar(async (path, init) => {
    assert.equal(path, '/api/schedules');
    assert.equal(init.method, 'GET');
    return Response.json(data);
  }, new AbortController().signal);
}

test('a calendar list accepts legacy incomplete flags without relaxing detail receipts', async () => {
  const row = scheduleRow({ ...event, is_completed: false, all_day: false });
  assert.throws(() => scheduleRow(event));
  assert.deepEqual(await listing({ schedules: [event] }), { schedules: [row], timezone: undefined });
  const current = { ...row, all_day: true, start_time: '2031-01-01', reminders: ['15'] };
  const data = { schedules: [current], timezone: 'Pacific/Kiritimati' };
  assert.deepEqual(await listing(data), data);
  assert.deepEqual(await listing({ schedules: [] }), { schedules: [], timezone: undefined });
});

test('failed or ambiguous lists must never become empty or duplicate actions', async () => {
  for (const data of [
    null, {}, { schedules: [], success: false }, { schedules: [], error: 'busy' }, { schedules: [null] },
    { schedules: [event, event] }, { schedules: [event], timezone: 'Unknown' }, { schedules: [event], timezone: 8 },
    ...[{ title: {} }, { start_time: '2030-02-30' }, { is_completed: 1 }, { all_day: null }, { reminders: 1 }]
      .map(fields => ({ schedules: [{ ...event, ...fields }] })),
  ]) await assert.rejects(listing(data), /日程|服务/);
});

const form = { type: 'event' as const, title: '晚间读书', start_time: '2031-01-02T18:00:00', all_day: false,
  end_time: '', location: '阅览室', notes: '带卡', reminders: ['15'], reminder_enabled: true, strong: true };
const receipt = { ...form, id: 'added', category: 'other', priority: 'medium', calendar_id: 'local:personal',
  is_completed: false, is_repeated: false, end_time: null };

test('calendar creation accepts an expanded calendar and compares submitted fields before closing', async () => {
  const saved = await createCalendarSchedule(async (path, init) => {
    assert.equal(path, '/api/schedules');
    assert.equal(init.method, 'POST');
    assert.ok(init.signal);
    assert.deepEqual(JSON.parse(String(init.body)), { ...form, category: 'other', priority: 'medium',
      calendar_id: 'personal', is_completed: false, is_repeated: false });
    return Response.json({ schedule: receipt });
  }, form);
  assert.equal(saved.id, 'added');
  assert.equal(saved.calendar_id, 'local:personal');
  const allDay = { ...form, start_time: '2031-01-02', all_day: true, reminders: [], reminder_enabled: false };
  await createCalendarSchedule(async () => Response.json({ schedule: {
    ...receipt, ...allDay, start_time: allDay.start_time + 'T00:00:00' } }), allDay);
  const suspended = { ...form, type: 'todo' as const, is_unscheduled: true, reminders: [], reminder_enabled: false };
  await createCalendarSchedule(async () => Response.json({ schedule: {
    ...receipt, ...suspended, start_time: '2030-06-01' } }), suspended);
});

test('calendar creation treats a missing, mismatched or interrupted receipt as unconfirmed without replay', async () => {
  const replies = [
    { success: false, schedule: receipt }, { schedule: { id: 'only-id' } },
    ...[{ title: '其他' }, { start_time: '2031-01-03T18:00:00' }, { calendar_id: 'local:work' }, { reminders: [] },
      { type: 'todo' }, { notes: '' }, { location: null }, { is_completed: true }].map(fields => ({ schedule: { ...receipt, ...fields } })),
  ];
  let posts = 0;
  for (const reply of replies) {
    await assert.rejects(createCalendarSchedule(async () => {
      posts++;
      return Response.json(reply);
    }, form), { name: 'UnknownWrite' });
  }
  assert.equal(posts, replies.length);
  await assert.rejects(createCalendarSchedule(async () => { throw new TypeError('offline'); }, form), { name: 'UnknownWrite' });
  await assert.rejects(createCalendarSchedule(async () => Response.json({ error: '内容过长' }, { status: 400 }), form), /内容过长/);
});

test('manual comparison accepts a legacy summary but never treats an incomplete reply as a missing item', async () => {
  const summary = { id: 'old', title: '晚间读书', start_time: form.start_time };
  const verify = (data: unknown) => readScheduleCandidates(async (path, init) => {
    assert.equal(path, '/api/schedules');
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    return Response.json(data);
  });
  assert.deepEqual(await verify({ schedules: [summary] }), [summary]);
  for (const data of [
    {}, { schedules: [{ id: 'broken' }] }, { schedules: [{ ...summary, location: {} }] }, { schedules: [summary, summary] },
    { schedules: [{ ...summary, start_time: 'not a date' }] }, { schedules: [{ ...summary, title: 24 }] },
    { schedules: [{ ...summary, all_day: 'no' }] }, { schedules: [{ ...summary, id: '..' }] },
    { schedules: [null] }, { schedules: [], error: 'unavailable' }, { schedules: [], success: false },
  ]) await assert.rejects(verify(data));
});

test('manual verification and normal calendar reads both reject partial lists', async () => {
  for (const schedules of [[], [event]]) {
    const partial = async () => Response.json({ schedules }, { status: 206 });
    await assert.rejects(readScheduleCandidates(partial), /日程/);
    await assert.rejects(readCalendar(partial, new AbortController().signal), /日程/);
  }
});

test('an inline schedule delegates its reminder to the server and still verifies submitted fields', async () => {
  const quick = { title: '晚上整理', type: 'event' as const, all_day: false, start_time: '2026-12-20T10:30:00', end_time: '2026-12-20T11:30:00' };
  const result = { ...quick, calendar_id: 'personal', category: 'other', priority: 'medium', id: 'quick',
    reminders: ['15'], is_completed: false };
  let sent: Record<string, unknown> = {};
  const saved = await createCalendarSchedule(async (_path, init) => {
    sent = JSON.parse(String(init.body));
    return Response.json({ schedule: result });
  }, quick);
  assert.equal('reminders' in sent, false);
  assert.equal('reminder_enabled' in sent, false);
  assert.deepEqual(saved.reminders, ['15']);
  await assert.rejects(createCalendarSchedule(async () => Response.json({ schedule: {
    ...result, end_time: '2026-12-20T14:30:00',
  } }), quick), { name: 'UnknownWrite' });
  await assert.rejects(createCalendarSchedule(async () => Response.json({ schedule: result }), {
    ...quick, reminders: [], reminder_enabled: false,
  }), { name: 'UnknownWrite' });
  const disabled = { ...quick, reminders: [], reminder_enabled: false };
  const reply = (reminders?: string[]) => async () => Response.json({ schedule: { ...result, reminders } });
  assert.deepEqual((await createCalendarSchedule(reply([]), disabled)).reminders, []);
  await assert.rejects(createCalendarSchedule(reply(), disabled), { name: 'UnknownWrite' });
});

test('schedule receipts do not confirm pending or partial responses even with matching content', async () => {
  const entry = { schedule: scheduleRow(receipt), expectedState: 'revision' };
  for (const status of [202, 206]) {
    const fetcher = async () => Response.json({ schedule: receipt, success: true }, { status });
    await assert.rejects(readSchedule(fetcher, receipt.id), /日程/);
    await assert.rejects(createCalendarSchedule(fetcher, form), { name: 'UnknownWrite' });
    await assert.rejects(saveSchedule(fetcher, entry, form), { name: 'UnknownWrite' });
    await assert.rejects(setScheduleCompleted(fetcher, receipt.id, false), { name: 'UnknownWrite' });
    await assert.rejects(deleteSchedule(fetcher, receipt.id), { name: 'UnknownWrite' });
  }
});

test('cycle date requests keep the linked ID, exact state and null restore instruction', async () => {
  const cycle = { ...event, id: 'reminder-cycle:due', start_time: '2031-02-01T00:00:00', type: 'todo',
    is_completed: false, all_day: true, is_repeated: true, repeat_rule: 'reminder-linked', reminders: [] };
  const signal = new AbortController().signal;
  const url = '/api/schedules/reminder-cycle%3Adue';
  const entry = await readCycleDate(async (path, init) => {
    assert.equal(path, url);
    assert.equal(init.method, 'GET');
    return Response.json({ schedule: cycle, expectedState: 'version' });
  }, cycle.id, signal);
  for (const date of ['2031-02-10', null]) {
    const calls: unknown[] = [];
    await saveCycleDate(async (path, init) => {
      calls.push([path, init.method, JSON.parse(String(init.body))]);
      return Response.json({ schedule: { ...cycle, start_time: (date || '2031-02-11') + 'T00:00:00' } });
    }, entry, date);
    assert.deepEqual(calls, [[url + '/planned-date', 'PATCH', { date, expectedState: 'version' }]]);
  }
  let writes = 0;
  const invalid = async () => { writes++; return Response.json({}); };
  await assert.rejects(saveCycleDate(invalid, entry, '2031-02-29'), /日程/);
  await assert.rejects(saveCycleDate(invalid, { schedule: entry.schedule }, null), /日程/);
  assert.equal(writes, 0);
  for (const patch of [{ id: 'else' }, { type: 'event' }, { is_repeated: false }, { all_day: false },
    { start_time: '2031-02-11T00:00:00' }, { start_time: '2031-02-29T00:00:00' }, { repeat_rule: null }]) {
    await assert.rejects(saveCycleDate(async () => Response.json({ schedule: {
      ...cycle, ...patch,
    } }), entry, '2031-02-01'), { name: 'UnknownWrite' });
  }
  await assert.rejects(saveCycleDate(async () => Response.json({ error: '事项已变化' }, { status: 409 }),
    entry, null), { status: 409 });
});

test('a cycle projection needs a complete calendar day and a compatible todo state', async () => {
  const cycle = { ...event, id: 'reminder-cycle:task', start_time: '2031-02-01', type: 'todo',
    is_completed: false, all_day: true, is_repeated: true, repeat_rule: 'reminder-linked', reminders: [] };
  const read = (patch: object) => readCycleDate(async () => Response.json({
    schedule: { ...cycle, ...patch }, expectedState: 'state',
  }), cycle.id, new AbortController().signal);
  const entry = await read({});
  const write = (patch: object, date: string | null = cycle.start_time) => saveCycleDate(async () =>
    Response.json({ schedule: { ...cycle, ...patch } }), entry, date);
  for (const time of ['', 'T00:00', 'T00:00:00', 'T00:00:00.000']) {
    const patch = { start_time: cycle.start_time + time, end_time: null };
    assert.equal((await read(patch)).schedule.start_time, patch.start_time);
    await write(patch);
  }
  for (const patch of [{ start_time: '2031-02-01junk' }, { start_time: '2031-02-01T00:00:01' },
    { start_time: '2031-02-01T00:00:00Z' }, { start_time: '2031-02-01T00:00:00.001' },
    { end_time: '2031-02-02' }, { is_unscheduled: true }]) {
    await assert.rejects(read(patch), /日程/);
    await assert.rejects(write(patch), { name: 'UnknownWrite' });
    await assert.rejects(write(patch, null), { name: 'UnknownWrite' });
  }
  const done = await read({ is_completed: true });
  let attempts = 0;
  await assert.rejects(saveCycleDate(async () => { ++attempts; return Response.json({}); }, done, null), /已完成/);
  assert.equal(attempts, 0);
  await assert.rejects(write({ is_completed: true }), { name: 'UnknownWrite' });
});
