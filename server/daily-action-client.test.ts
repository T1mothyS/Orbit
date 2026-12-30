import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dailyHistoryItems, dailyWeather, readDailyActions } from '../src/services/daily-action-client.js';

const schedule = {
  id: 'schedule:album', title: '相册', sourceType: 'schedule', sourceId: 'album', type: 'todo',
  instanceId: null, scheduleId: 'album', startTime: '2031-05-03', endTime: null, allDay: true, dueDate: null,
  completed: false, current: { available: true, completed: false, editable: true, scheduleId: 'album', href: '/schedule' },
};
const cycle = {
  ...schedule, id: 'reminder:film:blue', sourceType: 'reminder', sourceId: 'film', type: 'reminder', instanceId: 'blue',
  scheduleId: null, current: { ...schedule.current, scheduleId: null, href: '/reminders' },
};
const latest = { date: '2031-05-03', timezone: 'Asia/Shanghai', capturedAt: '2031-05-02T17:00:00Z', items: [schedule, cycle] };
const read = (value: unknown, status = 200) => readDailyActions(async (path, init) => {
  assert.equal(init.method, 'GET');
  assert.equal(path, '/api/action-center/daily-action?date=today');
  return Response.json(value, { status });
}, new AbortController().signal);

test('daily latest checks its account day, projection, identifiers and complete result', async () => {
  assert.deepEqual(await read(latest), latest);
  assert.deepEqual((await read({ ...latest, items: [] })).items, []);
  for (const status of [201, 202, 206]) await assert.rejects(read(latest, status), /不完整/);
  for (const patch of [{ success: false }, { error: 'invalid' }, { timezone: 'no zone' }, { date: '2031-05-02' },
    { capturedAt: '2031-05-03T01:00:00' }, { items: null }, { items: [schedule, schedule] }]) {
    await assert.rejects(read({ ...latest, ...patch }), /不完整/);
  }
  for (const row of [null, { ...cycle, instanceId: null }, { ...schedule, type: 'reminder' },
    { ...cycle, id: 'reminder:film:old' }, { ...schedule, id: 'schedule:other' },
    { ...cycle, current: { ...cycle.current, scheduleId: 'reminder-cycle:red' } },
    { ...schedule, current: null }, { ...schedule, scheduleId: 'other' },
    { ...schedule, sourceId: 'other' }, { ...schedule, current: { ...schedule.current, completed: 0 } }]) {
    await assert.rejects(read({ ...latest, items: [row] }), /不完整/);
  }
});

test('a daily item belongs to the selected day by trigger time, independent of the due date', async () => {
  const trigger = { ...cycle, startTime: '2031-05-02T17:00:00Z', allDay: false, dueDate: '2031-05-06' };
  const items = [trigger, { ...schedule, startTime: '2031-05-03T23:59:00Z' }];
  assert.deepEqual((await read({ ...latest, items })).items, items);
  for (const startTime of ['2031-05-02T15:59:59Z', '2031-05-03T16:00:00Z', 'not a date']) {
    await assert.rejects(read({ ...latest, items: [{ ...trigger, startTime }] }), /不完整/);
  }
});

test('a reminder link cannot select an unrelated task or period', async () => {
  for (const href of ['/reminders', '/reminders?task=film', '/reminders?cycle=blue&task=film']) {
    const items = [{ ...cycle, current: { ...cycle.current, href } }];
    assert.deepEqual((await read({ ...latest, items })).items, items);
  }
  for (const href of ['/reminders?task=film&cycle=red', '/reminders?task=other&cycle=blue',
    '/reminders?task=film&cycle=blue&cycle=red', '/schedule?schedule=film']) {
    const items = [{ ...cycle, current: { ...cycle.current, href } }];
    await assert.rejects(read({ ...latest, items }), /不完整/);
    assert.equal(dailyHistoryItems(items)?.[0].title, cycle.title);
    assert.equal(dailyHistoryItems(items)?.[0].current, undefined);
  }
});

test('historical daily rows preserve titles without inferring a current action', () => {
  const historical = [{ ...schedule, sourceId: 'other' }, { ...cycle, instanceId: null }];
  const preview = dailyHistoryItems(historical);
  assert.equal(preview?.length, 2);
  assert.deepEqual(preview?.map(row => row.title), historical.map(row => row.title));
  assert.ok(preview?.every(row => !row.current));
  assert.equal(historical[0].current.available, true);
  assert.deepEqual(dailyHistoryItems([]), []);
  assert.equal(dailyHistoryItems([{ ...cycle, scheduleId: undefined }])?.[0].scheduleId, null);
  assert.equal(dailyHistoryItems([null]), undefined);
  assert.equal(dailyHistoryItems(undefined), undefined);
  assert.equal(dailyWeather(undefined).state, 'unavailable');
  assert.equal(dailyWeather({ state: 'available', description: {} }).state, 'unavailable');
});

test('a historical cycle can be completed independently of an obsolete schedule link', async () => {
  const old = { ...cycle, scheduleId: 'old-event', current: { ...cycle.current, scheduleId: null } };
  const row = dailyHistoryItems([old])?.[0];
  assert.deepEqual(row?.current, old.current);
  assert.equal(row?.instanceId, cycle.instanceId);
  assert.equal(dailyHistoryItems([{ ...old, sourceType: 'schedule' }])?.[0].current, undefined);
  assert.equal(dailyHistoryItems([{ ...old, current: { ...old.current, scheduleId: 'old-event' } }])?.[0].current, undefined);
  await assert.rejects(read({ ...latest, items: [old] }), /不完整/);
});

test('leaving a daily list during body parsing cancels a late result', async () => {
  const controller = new AbortController();
  await assert.rejects(readDailyActions(async () => {
    const reply = Response.json(latest);
    const json = reply.json.bind(reply);
    reply.json = async () => {
      const result = await json();
      controller.abort();
      return result;
    };
    return reply;
  }, controller.signal), { name: 'AbortError' });
});
