import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import test from 'node:test';
const root = createTemporaryFixture('aical-unscheduled-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false' });
const api = await import('./index.js'); await api.initializeServer();
const db = await import('./db.js'); const store = await import('./schedule-store.js'); const reminders = await import('./reminder-store.js');
const now = new Date().toISOString();
const users = ['owner', 'other'].map(id => db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: now, updated_at: now }));
const tokens = users.map(api.signUserToken);

test('unscheduled pure read includes completion history, isolates accounts, and survives toggle', async () => {
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/schedules`;
  const request = (suffix = '', method = 'GET', body?: object, owner = 0) => fetch(base + suffix, { method, headers: { Connection: 'close', Authorization: 'Bearer ' + tokens[owner], 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  try {
    assert.equal((await fetch(base + '/unscheduled', { headers: { Connection: 'close' } })).status, 401);
    const input = { type: 'todo', title: 'Synthetic archive', is_unscheduled: true, start_time: '2020-01-01T09:00:00', is_completed: true };
    const created = await (await request('', 'POST', input)).json(); assert(created.schedule);
    await request('', 'POST', input, 1);
    const before = store.exportScheduleDb(), cycles = reminders.exportReminderDb();
    const list = await (await request('/unscheduled')).json(); assert.equal(list.schedules.length, 1); assert.equal(list.schedules[0].id, created.schedule.id);
    assert.deepEqual(store.exportScheduleDb(), before); assert.deepEqual(reminders.exportReminderDb(), cycles);
    assert.equal((await request('/' + created.schedule.id, 'PATCH', { title: 'other' }, 1)).status, 403);
    await request('/' + created.schedule.id + '/toggle', 'POST');
    assert.equal((await (await request('/unscheduled')).json()).schedules[0].is_completed, false);
    assert.equal((await request('', 'POST', { ...input, is_unscheduled: false, all_day: true })).status, 400);
    const singleDay = await request('', 'POST', { ...input, is_unscheduled: false, all_day: true, start_time: '2026-09-20T00:00:00' });
    assert.equal(singleDay.status, 200); assert.equal((await singleDay.json()).schedule.end_time, undefined);
    assert.equal((await request('/' + created.schedule.id, 'PATCH', { is_unscheduled: false })).status, 400);
    assert.equal((await request('/' + created.schedule.id, 'PATCH', { is_unscheduled: false, start_time: '2026-09-20T09:00:00' })).status, 200);
    assert.equal((await request('', 'POST', { title: 'bad date', type: 'event', start_time: '2026-02-30T09:00:00' })).status, 400);
    const meeting = await (await request('', 'POST', { title: 'meeting', type: 'event', start_time: '2026-09-20T14:00:00' })).json();
    assert.equal((await request('/' + meeting.schedule.id, 'PATCH', { end_time: '2026-09-20T13:00:00' })).status, 400);
    assert.equal((await request('/' + meeting.schedule.id, 'PATCH', { end_time: '2026-09-20T15:00:00' })).status, 200);
    assert.deepEqual((await (await request('/unscheduled')).json()).schedules, []);
  } finally { await new Promise<void>(r => server.close(() => r())); }
});

test('shared write validation rejects ambiguous AI/batch input; legacy restore remains readable', async () => {
  const row = { id: 'legacy', user_id: 'owner', calendar_id: 'owner:personal', type: 'todo' as const, title: 'Legacy synthetic', start_time: '2026-09-20T09:00:00', all_day: true, is_completed: false, is_repeated: false, reminders: [], is_high_risk: false, category: 'other', priority: 'medium' as const };
  assert.throws(() => store.createSchedulesBatch([row]), /全天/);
  store.restoreUserScheduleData('owner', { schedules: [{ ...row, created_at: now, updated_at: now }], calendars: [], categories: [] }, 'merge');
  assert.equal(store.getSchedule('legacy')?.all_day, true);
  const metadata = (await import('./schedule-input.js')).normaliseScheduleApiFields;
  assert.equal(store.updateSchedule('legacy', metadata({ title: 'Renamed legacy' }, 'owner', store.getSchedule('legacy')!))?.title, 'Renamed legacy');
  assert.equal(store.updateSchedule('legacy', { all_day: false })?.start_time, row.start_time);
  const invalidBatch = [{ ...row, id: 'batch-good', all_day: false }, { ...row, id: 'batch-bad', all_day: false, start_time: '2026-02-30T09:00:00' }];
  assert.throws(() => store.createSchedulesBatch(invalidBatch), /日期/);
  assert.equal(store.getSchedule('batch-good'), null);
});

test('new timed reminders preserve explicit choices, legacy records, offsets and cancellation', async t => {
  const { androidReminderOccurrences } = await import('./android-reminders.js');
  const rules = await import('./orbit-proactive.js');
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); });
  const base = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port + '/api/schedules';
  // Synchronous fixture writes can outlast a loopback keep-alive interval.
  const call = async (method: string, data: object, id = '') => fetch(base + id, {
    method, headers: { Connection: 'close', Authorization: 'Bearer ' + tokens[0], 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const start = '2031-01-03T04:00:00Z';
  const create = async (options: object) => {
    const res = await call('POST', { title: 'Synthetic', start_time: start, ...options });
    assert.equal(res.status, 200);
    return (await res.json()).schedule.id as string;
  };
  const items = (id: string, owner = 'owner') => androidReminderOccurrences(owner, 0, Date.parse(start), id);
  const id = await create({});
  assert.deepEqual(items(id).map(x => [x.tier, x.triggerAt]), [[1, '2031-01-03T03:45:00.000Z']]);
  assert.equal(items(id, 'other').length, 0);
  assert.equal((await call('PUT', { title: 'Changed' }, '/' + id)).status, 200);
  assert.equal(items(id)[0].tier, 1);
  rules.setScheduleReminder('owner', id, true, 5, false);
  rules.setScheduleReminder('owner', id, true, 10);
  assert.equal(items(id)[0].tier, 2);
  assert.equal((await call('PATCH', { reminder_enabled: false, reminders: [] }, '/' + id)).status, 200);
  assert.deepEqual(items(id), []);
  for (const fields of [{ reminder_enabled: false }, { reminders: [] }, { is_completed: true },
    { all_day: true, start_time: '2031-01-03T00:00:00' }, { type: 'todo', is_unscheduled: true }]) {
    assert.deepEqual(items(await create(fields)), []);
  }
  assert.equal(items(await create({ strong: false }))[0].tier, 2);
  assert.equal(items(await create({ type: 'todo', reminders: ['0'] }))[0].tier, 1);
  assert.equal(items(await create({ reminders: ['0','0','30'] })).length, 2);
  assert.equal((await call('POST', { title: 'Invalid', start_time: start, strong: 'false' })).status, 400);
  const legacy = await create({ reminders: ['5'] });
  assert.equal((await call('PUT', { reminders: ['30'] }, '/' + legacy)).status, 200);
  assert.equal(items(legacy)[0].triggerAt, '2031-01-03T03:30:00.000Z');
  assert.equal((await call('PATCH', { reminders: [] }, '/' + legacy)).status, 200);
  assert.deepEqual(items(legacy), []);
  rules.setScheduleReminder('owner', legacy, true, 5, true);
  assert.equal(items(legacy)[0].tier, 1);
  assert.equal((await call('PATCH', { reminders: [] }, '/' + legacy)).status, 200);
  assert.deepEqual(items(legacy), []);
  const converted = await create({});
  assert.equal((await call('PATCH', { all_day: true, start_time: '2031-01-03', reminders: ['15'] }, '/' + converted)).status, 200);
  assert.deepEqual(items(converted), []);
  assert.equal((await call('PATCH', { reminders: ['30'] }, '/' + converted)).status, 200);
  assert.deepEqual(items(converted).map(x=>x.tier), [2]);
  assert.equal((await call('PATCH', { start_time: '2031-01-02' }, '/' + converted)).status, 200);
  assert.deepEqual(items(converted).map(x=>x.triggerAt), ['2031-01-01T15:30:00.000Z']);
  assert.equal((await call('PATCH', { reminder_enabled: false }, '/' + converted)).status, 200);
  assert.deepEqual(items(converted), []);
  const series = await create({ reminders: ['0', '30'] });
  assert.deepEqual(items(series).map(x=>x.tier), [1,1]);
  assert.equal((await call('PATCH', { strong: false }, '/' + series)).status, 200);
  assert.deepEqual(items(series).map(x=>x.tier), [2,2]);
  assert.equal((await call('PATCH', { strong: true }, '/' + series)).status, 200);
  assert.deepEqual(items(series).map(x=>x.tier), [1,1]);
  const orbit = await import('./orbit-store.js');
  const backup = orbit.exportOrbit('owner');
  const store = await import('./schedule-store.js');
  const savedOffsets = store.getSchedule(series)!.reminders;
  rules.setScheduleReminder('owner', series, true, 5, false);
  store.updateSchedule(series, { reminders: savedOffsets });
  orbit.restoreOrbit('owner', backup, 'replace');
  assert.deepEqual(items(series).map(x=>x.tier), [1,1]);
  const legacyRules = backup.reminderRules.map(({use_offsets: _discard, ...rule})=>rule);
  orbit.restoreOrbit('owner', {...backup, reminderRules:legacyRules.map(r=>r.schedule_id===series ? {...r, minutes:5} : r)}, 'replace');
  assert.deepEqual(items(series).map(x=>x.tier), [1]);
  assert.equal((await call('PATCH', {strong:false}, '/' + series)).status, 200);
  assert.deepEqual(items(series).map(x=>[x.tier,x.triggerAt]), [[2,'2031-01-03T03:55:00.000Z']]);
  rules.setScheduleReminder('owner', series, true, 5, false);
  assert.deepEqual(items(series).map(x=>x.tier), [2]);
  const deleted = await create({ reminders: ['5'] });
  assert.equal((await call('DELETE', {}, '/' + deleted)).status, 200);
  assert.deepEqual(items(deleted), []);
});
