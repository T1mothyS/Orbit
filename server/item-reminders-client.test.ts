import assert from 'node:assert/strict';
import test from 'node:test';
import { readItemReminder, writeItemReminder, matchesItemReminder } from '../src/services/item-reminders.js';
import { scheduleRow } from '../src/services/schedules.js';
import type { JsonFetcher } from '../src/services/json-client.js';

const schedule = scheduleRow({ id: 'photo & print', type: 'event', title: '洗照片', calendar_id: 'personal',
  start_time: '2031-01-02T15:15:00', priority: 'medium', category: 'other', is_completed: false, all_day: false,
  reminders: ['15', '55'] });
const entry = { schedule, expectedState: 'first' };
const path = '/api/schedules/photo%20%26%20print';
const rule = { enabled: true, minutes: 15, strong: true, linked: false, applicable: true };
const next = { enabled: true, minutes: 15, strong: false };

test('reminder reading checks the selected rule and preserves clients without the optional strength flag', async () => {
  const abort = new AbortController();
  const read = (data: unknown, status = 200) => readItemReminder(async (url, init) => {
    assert.equal(url, '/api/orbit/schedules/photo%20%26%20print/reminder');
    assert.equal(init.method, 'GET');
    assert.ok(init.signal);
    return Response.json(data, { status });
  }, schedule.id, abort.signal);
  assert.deepEqual(await read(rule), rule);
  assert.deepEqual(await read({ ...rule, minutes: 0, strong: undefined }), { ...rule, minutes: 0, strong: undefined });
  for (const patch of [{ minutes: -1 }, { minutes: '15' }, { minutes: 0.5 }, { minutes: 10081 }, { minutes: undefined },
    { enabled: 1 }, { strong: null }, { applicable: undefined }, { linked: true }, { error: '未读取' }, { success: false }]) {
    await assert.rejects(read({ ...rule, ...patch }), /提醒设置不完整/);
  }
  await assert.rejects(read(rule, 206), /提醒设置不完整/);
});

test('timed changes submit either strength or an explicit replacement, never both', async () => {
  const calls: unknown[] = [];
  const write: JsonFetcher = async (url, init) => {
    assert.equal(url, path);
    assert.equal(init.method, 'PATCH');
    const data = JSON.parse(String(init.body));
    calls.push(data);
    return Response.json({ schedule: { ...schedule, ...data } });
  };
  await writeItemReminder(write, entry, 'strength', next);
  await writeItemReminder(write, entry, 'time', { ...next, minutes: 0 });
  await writeItemReminder(write, entry, 'time', { ...next, minutes: 10080 });
  await writeItemReminder(write, entry, 'time', { ...next, enabled: false });
  assert.deepEqual(calls, [
    { strong: false, expectedState: 'first' },
    { reminders: ['0'], reminder_enabled: true, expectedState: 'first' },
    { reminders: ['10080'], reminder_enabled: true, expectedState: 'first' },
    { reminders: [], reminder_enabled: false, expectedState: 'first' },
  ]);
  const single = { ...entry, schedule: { ...schedule, reminders: ['15'] } };
  assert.equal(matchesItemReminder('strength', next, { ...rule, strong: false }, entry, entry), true);
  assert.equal(matchesItemReminder('strength', next, { ...rule, strong: false }, single, entry), false);
  assert.equal(matchesItemReminder('time', next, rule, entry, entry), false);
  assert.equal(matchesItemReminder('time', next, rule, single, entry), true);
});

test('an older detail must be compared before submitting and all-day overrides keep the single-rule contract', async () => {
  const calls: unknown[] = [];
  const legacy = { schedule: { ...schedule, all_day: true, reminders: ['15'] } };
  const reply: JsonFetcher = async (url, init) => {
    calls.push([init.method, url, init.body ? JSON.parse(String(init.body)) : null]);
    return Response.json(init.method === 'GET' ? legacy : { success: true });
  };
  await assert.rejects(writeItemReminder(reply, legacy, 'strength', next), /核对/);
  await writeItemReminder(reply, legacy, 'time', next);
  await assert.rejects(writeItemReminder(reply, { schedule }, 'time', next), /日程已变化/);
  await assert.rejects(writeItemReminder(reply, { ...entry, remindersOmitted: true }, 'time', next), /日程已变化/);
  assert.deepEqual(calls, [
    ['GET', path, null], ['PATCH', '/api/orbit/schedules/photo%20%26%20print/reminder', { enabled: true, minutes: 15 }],
    ['GET', path, null], ['GET', path, null],
  ]);
});

test('partial, contradictory, wrong-row or interrupted replies cannot confirm a change', async () => {
  for (const response of [
    Response.json({ schedule }, { status: 202 }), Response.json({ schedule }, { status: 206 }),
    Response.json({ schedule, success: false }), Response.json({ schedule: { ...schedule, reminders: undefined } }),
    Response.json({ schedule: { ...schedule, id: 'elsewhere' } }), new Response('{'),
    Response.json({ error: '维护失败' }, { status: 503 }),
  ]) await assert.rejects(writeItemReminder(async () => response, entry, 'strength', next), { name: 'UnknownWrite' });
  await assert.rejects(writeItemReminder(async () => Response.json({ error: '请核对' }, { status: 400 }),
    entry, 'time', next), /请核对/);
});

test('strength verification accepts an explicit legacy default without treating a new minute or lost series as equivalent', () => {
  const empty = { ...entry, schedule: { ...schedule, reminders: [] } };
  const single = { ...entry, schedule: { ...schedule, reminders: ['15'] } };
  const confirmed = { ...rule, strong: false };
  assert.equal(matchesItemReminder('strength', next, confirmed, single, empty), true);
  assert.equal(matchesItemReminder('strength', next, confirmed, single, entry), false);
  assert.equal(matchesItemReminder('strength', next, { ...confirmed, minutes: 10 }, entry, entry), false);
  assert.equal(matchesItemReminder('strength', next, confirmed,
    { ...entry, schedule: { ...schedule, reminders: ['10'] } }, empty), false);
});
