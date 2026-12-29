import { changeAction } from '../src/services/action-mutations.js';
import type { ActionItem } from '../src/types/action-center.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readSchedule, scheduleRow, setScheduleCompleted } from '../src/services/schedules.js';
import { JsonRequestError } from '../src/services/json-client.js';

const row = {
  id: 'space /record', title: '合成会议', type: 'event', priority: 'medium', category: 'work', calendar_id: 'personal',
  start_time: '2032-01-01T00:00:00Z', all_day: false, is_completed: true, description: null,
};

test('schedule reads bind the selected id, retain a version when supplied and support legacy optional fields', async () => {
  const entry = await readSchedule(async (url, init) => {
    assert.equal(url, '/api/schedules/space%20%2Frecord');
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal);
    return Response.json({ schedule: row, expectedState: 'revision-1' });
  }, row.id);
  assert.equal(entry.expectedState, 'revision-1');
  assert.equal(entry.schedule.id, row.id);
  assert.deepEqual(entry.schedule.reminders, []);
  assert.equal((await readSchedule(async () => Response.json({ schedule: row }), row.id)).expectedState, undefined);
  for (const patch of [{ title: {} }, { id: 'other' }, { category: null }, { location: [] }, { priority: 'unexpected' },
    { is_completed: 0 }, { is_unscheduled: true }, { reminders: [true] }, { updated_at: 2 }]) {
    assert.throws(() => scheduleRow({ ...row, ...patch }, row.id), JsonRequestError);
  }
  for (const extra of [{ expectedState: null }, { expectedState: '' }, { error: 'oops' }, { success: false }]) {
    await assert.rejects(readSchedule(async () => Response.json({ schedule: row, ...extra }), row.id), JsonRequestError);
  }
});

test('a cancelled read and a malformed proxy reply cannot become an active editor', async () => {
  const controller = new AbortController();
  await assert.rejects(readSchedule(async () => {
    controller.abort();
    return Response.json({ schedule: row });
  }, row.id, controller.signal), { name: 'AbortError' });
  await assert.rejects(readSchedule(async () => new Response('<b>internal</b>', { status: 503 }), row.id),
    (e: unknown) => e instanceof JsonRequestError && e.status === 503 && !e.message.includes('internal'));
});

test('schedule status changes always state the intended value and require a matching result', async () => {
  for (const completed of [true, false]) {
    const result = await setScheduleCompleted(async (path, init) => {
      assert.equal(path, '/api/schedules/space%20%2Frecord/toggle');
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), { completed });
      return Response.json({ schedule: { ...row, is_completed: completed } });
    }, row.id, completed);
    assert.equal(result.is_completed, completed);
  }
  for (const reply of [{}, { schedule: row }, { schedule: { ...row, is_completed: false, id: 'other' } }]) {
    await assert.rejects(setScheduleCompleted(async () => Response.json(reply), row.id, false), { name: 'UnknownWrite' });
  }
  await assert.rejects(setScheduleCompleted(async () => Response.json({ error: '事项已变化' }, { status: 409 }), row.id, false),
    { message: '事项已变化' });
});

const item: ActionItem = {
  id: 'schedule:book', sourceType: 'schedule', sourceId: 'book', instanceId: null, title: '读书',
  dueAt: '2032-12-01T23:59:59', allDay: true, isUnscheduled: false, itemType: 'todo', status: 'today',
  priority: 'medium', nextAction: '', completedAt: null, completionId: null, proof: null,
};
const completedAt = '2032-12-01T01:00:00Z';
const record = { id: 'fact', sourceId: 'book', sourceType: 'schedule', instanceId: null, completedAt, reopenedAt: null };

test('complete and reopen require a receipt for the selected action in the requested direction', async () => {
  await changeAction(async (url, init) => {
    assert.equal(url, '/api/completions');
    assert.deepEqual(JSON.parse(String(init.body)), { sourceType: 'schedule', sourceId: 'book', instanceId: null,
      amountCents: null, currency: 'CNY', note: null, billDate: null });
    return Response.json({ completion: record });
  }, 'reader', item, 'complete');
  const done = { ...item, completionId: 'fact', completedAt };
  const reopened = { ...record, reopenedAt: '2032-12-01T01:01:00Z' };
  await changeAction(async (url, init) => {
    assert.equal(url, '/api/completions/fact/reopen');
    assert.equal(init.method, 'POST');
    return Response.json({ completion: reopened });
  }, 'reader', done, 'reopen');
  for (const bad of [{}, record, { ...reopened, id: 'other' }, { ...reopened, sourceId: 'other' }, { ...reopened, instanceId: 'other' }]) {
    await assert.rejects(changeAction(async () => Response.json({ completion: bad }), 'reader', done, 'reopen'), { name: 'UnknownWrite' });
  }
  for (const bad of [{}, reopened, { ...record, completedAt: '' }, { ...record, sourceType: 'reminder' }]) {
    await assert.rejects(changeAction(async () => Response.json({ completion: bad }), 'reader', item, 'complete'), { name: 'UnknownWrite' });
  }
});

test('incomplete schedule menu results cannot confirm a change', async () => {
  for (const op of ['defer-one-day', 'convert-to-unscheduled', 'delete'] as const) {
    await assert.rejects(changeAction(async () => Response.json({ success: false }), 'reader', item, op), { name: 'UnknownWrite' });
    await assert.rejects(changeAction(async () => { throw new TypeError('offline'); }, 'reader', item, op), { name: 'UnknownWrite' });
  }
  const schedule = { ...row, id: 'book', is_completed: false, type: 'todo', is_unscheduled: true };
  await changeAction(async () => Response.json({ action: 'convert-to-unscheduled', schedule }), 'reader', item, 'convert-to-unscheduled');
  await assert.rejects(changeAction(async () => Response.json({ action: 'defer-one-day', schedule }), 'reader', item, 'defer-one-day'),
    { name: 'UnknownWrite' });
  await changeAction(async () => Response.json({ success: true }), 'reader', item, 'delete');
});

test('Today checks a cycle before submitting the same revision used by the reminder page', async () => {
  const reminder: ActionItem = { ...item, sourceType: 'reminder', instanceId: 'winter', itemType: 'recurring' };
  const currentCycle = { id: 'winter', taskId: 'book', status: 'pending', dueDate: '2032-12-01' };
  const task = { id: 'book', userId: 'reader', revision: 'a'.repeat(64), type: 'generic', enabled: true, name: '读书',
    timezone: 'Asia/Shanghai', currentCycle, config: {
      templateKey: 'custom', reminderOffsets: [1, 0], reminderTime: '10:00', actionGuide: '第一章', priority: 'medium',
      rule: { frequency: 'monthly', interval: 2, advancePolicy: 'calendar', anchorDate: '2032-10-01', dayOfMonth: 1 },
    } };
  const calls: string[] = [];
  for (const cycle of [currentCycle, { ...currentCycle, id: 'another' }, { ...currentCycle, dueDate: '2032-12-06' },
    { ...currentCycle, status: 'completed' }]) {
    const result = changeAction(async (url, init) => {
      calls.push(init.method + ' ' + url);
      if (init.method === 'GET') return Response.json({ tasks: [{ ...task, currentCycle: cycle }] });
      assert.deepEqual(JSON.parse(String(init.body)), { expectedRevision: task.revision });
      return Response.json({ success: true });
    }, 'reader', reminder, 'delete');
    if (cycle === currentCycle) await result;
    else await assert.rejects(result, /周期事务已变化/);
  }
  const get = 'GET /api/cycle-reminders';
  assert.deepEqual(calls, [get, 'DELETE /api/cycle-reminders/book', get, get, get]);
});

test('a deferral preserves both original clocks across a year boundary and conversion clears scheduling fields', async () => {
  const event: ActionItem = { ...item, itemType: 'event', allDay: false,
    dueAt: '2032-12-31T22:00:30.120+08:00', endAt: '2033-01-01T00:02:00+08:00' };
  const next = { ...row, id: item.sourceId, is_completed: false, start_time: '2033-01-01T22:00:30.120+08:00',
    end_time: '2033-01-02T00:02:00+08:00' };
  const defer = (schedule: unknown, source = event) => changeAction(async () =>
    Response.json({ action: 'defer-one-day', schedule }), 'reader', source, 'defer-one-day');
  await defer(next);
  await defer({ ...next, start_time: '2032-02-29', end_time: null, all_day: true },
    { ...event, dueAt: '2032-02-28', endAt: null, allDay: true });
  await defer(next, { ...event, endAt: undefined }); // Older summaries did not include the end.
  for (const patch of [{ start_time: 'bad' }, { start_time: '2032-12-30T22:00:30.120+08:00' },
    { start_time: '2033-01-01T22:00:00+08:00' }, { end_time: event.endAt }, { end_time: undefined },
    { type: 'todo' }, { all_day: true }]) {
    await assert.rejects(defer({ ...next, ...patch }), { name: 'UnknownWrite' });
  }
  const convert = (patch: Record<string, unknown>) => changeAction(async () =>
    Response.json({ action: 'convert-to-unscheduled', schedule: {
      ...row, id: item.sourceId, is_completed: false, type: 'todo', is_unscheduled: true, ...patch,
    } }), 'reader', event, 'convert-to-unscheduled');
  await convert({ all_day: false, reminders: [], end_time: '', repeat_rule: null, is_repeated: false });
  for (const bad of [{ all_day: true }, { reminders: ['5'] }, { end_time: next.end_time },
    { repeat_rule: 'weekly' }, { is_repeated: true }]) {
    await assert.rejects(convert(bad), { name: 'UnknownWrite' });
  }
});

test('partial or pending action responses cannot confirm actual completion, reopening or conversion', async () => {
  for (const status of [202, 206]) {
    const done = { ...item, completionId: 'fact', completedAt };
    const complete = async () => Response.json({ completion: record }, { status });
    const reopen = async () => Response.json({ completion: { ...record, reopenedAt: '2032-12-01T01:01:00Z' } }, { status });
    const convert = async () => Response.json({ action: 'convert-to-unscheduled',
      schedule: { ...row, type: 'todo', id: item.sourceId, is_completed: false, is_unscheduled: true, reminders: [] } }, { status });
    await assert.rejects(changeAction(complete, 'reader', item, 'complete'), { name: 'UnknownWrite' });
    await assert.rejects(changeAction(reopen, 'reader', done, 'reopen'), { name: 'UnknownWrite' });
    await assert.rejects(changeAction(convert, 'reader', item, 'convert-to-unscheduled'), { name: 'UnknownWrite' });
  }
});
