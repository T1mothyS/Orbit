import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { ReminderTaskSummary } from './reminder-store.js';

const root = createTemporaryFixture('orbit-reminder-revision-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false' });
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const reminders = await import('./reminder-store.js');
const schedules = await import('./schedule-store.js');
const { reminderScheduleId } = await import('./reminder-calendar-sync.js');
const clock = '2031-12-31T16:00:01.000Z';
const users = ['owner', 'other'].map(id => db.createUser({
  id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: clock, updated_at: clock,
}));
const server = api.app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port + '/api/';
test.after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

async function request(path: string, method: string, body?: object, actor = 0) {
  const response = await fetch(base + path, { method, body: body && JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + api.signUserToken(users[actor]), 'Content-Type': 'application/json' } });
  return { status: response.status, body: await response.json() };
}

const route = 'cycle-reminders';
const day = '2032-01-01';
const rule = { anchorDate: day, frequency: 'interval', unit: 'day', interval: 7, advancePolicy: 'calendar' };

async function setup(t: TestContext, series = true) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(clock) });
  const result = await request(route, 'POST', { type: 'generic', name: 'Task', config: {
    rule: series ? rule : { frequency: 'once', anchorDate: day }, reminderTime: '00:00', reminderOffsets: [0],
  } });
  assert.equal(result.status, 200);
  const first: ReminderTaskSummary = result.body.task;
  const url = route + '/' + first.id;
  const read = async () => {
    const list = await request(route, 'GET');
    assert.equal(list.status, 200);
    return (list.body.tasks as ReminderTaskSummary[]).find(task => task.id === first.id)!;
  };
  const finish = async (task: ReminderTaskSummary) => {
    const saved = await request(url + '/complete', 'POST', { cycleId: task.currentCycle!.id, completedDate: day });
    assert.equal(saved.status, 200);
    return { task: saved.body.task as ReminderTaskSummary, id: String(saved.body.completion.id) };
  };
  assert.match(first.revision, /^[0-9a-f]{64}$/);
  assert.equal(first.revision, (await read()).revision);
  return { first, url, read, finish };
}

test('changing just the clock does not reset an advanced period or its calendar to the old rule anchor', async t => {
  const { first, url, read, finish } = await setup(t);
  const { task } = await finish(first);
  const current = task.currentCycle!;
  const due = '2032-01-08';
  assert.equal(current.dueDate, due);
  for (const config of [{ ...task.config, reminderTime: '10:00' }, { reminderTime: '11:00' }, { rule: { interval: 8 } }]) {
    const result = await request(url, 'PATCH', { config });
    assert.equal(result.status, 200);
    const actual = await read();
    assert.equal(actual.revision, result.body.task.revision);
    assert.equal(actual.currentCycle?.id, current.id);
    assert.equal(actual.currentCycle?.dueDate, due);
    assert.equal(actual.nextReminderDate, due);
    assert.equal(schedules.getSchedule(reminderScheduleId(current.id))?.start_time.slice(0, 10), due);
  }
  assert.deepEqual((await read()).config, { ...first.config, rule: { ...rule, interval: 8 }, reminderTime: '11:00' });
});

test('revisions protect the exact task, account, period and same-millisecond edits', async t => {
  const { first, url, read, finish } = await setup(t);
  const { task } = await finish(first);
  const expectedRevision = task.revision;
  assert.notEqual(first.revision, expectedRevision);
  for (const method of ['PATCH', 'DELETE']) {
    assert.equal((await request(url, method, { expectedRevision }, 1)).status, 404);
    for (const stale of [first.revision, '', null, false, {}]) {
      assert.equal((await request(url, method, { expectedRevision: stale, name: 'old' })).status, 409);
    }
    assert.equal((await request(url, method, { expectedRevision, revision: first.revision })).status, 409);
    assert.deepEqual(await read(), task);
  }
  const renamed = await request(url, 'PATCH', { expectedRevision, name: 'Now' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.task.updatedAt, task.updatedAt);
  assert.notEqual(renamed.body.task.revision, task.revision);
  assert.equal((await request(url, 'DELETE', { expectedRevision })).status, 409);
  const current = await read();
  assert.equal(current.name, 'Now');
  reminders.setCyclePlannedDate(current.currentCycle!.id, 'owner', '2032-01-06');
  assert.equal((await request(url, 'PATCH', { expectedRevision: current.revision, name: 'old' })).status, 409);
});

test('reopening a one-off does not revive a previous open or completed revision', async t => {
  const { first, url, read, finish } = await setup(t, false);
  const done = await finish(first);
  const undo = await request('completions/' + done.id + '/reopen', 'POST', {});
  assert.equal(undo.status, 200);
  assert.notEqual((await read()).revision, first.revision);
  assert.equal((await request(url, 'DELETE', { expectedRevision: first.revision })).status, 409);
  const second = await finish(await read());
  assert.notEqual(second.id, done.id);
  assert.notEqual(second.task.revision, done.task.revision);
  assert.equal((await request(url, 'PATCH', { name: 'old', expectedRevision: done.task.revision })).status, 409);
  const date = '2032-01-05';
  assert.equal((await request(url, 'PATCH', { expectedRevision: second.task.revision, currentDueDate: date,
    config: { rule: { anchorDate: date } } })).status, 409);
  assert.deepEqual(await read(), second.task);
});

test('an open edit cannot reuse history or block the next cycle with its own former key', async t => {
  const { first, url, read, finish } = await setup(t);
  const { task } = await finish(first);
  const move = (currentDueDate: string, interval: number, extra: object = { expectedRevision: task.revision }) =>
    request(url, 'PATCH', { currentDueDate, config: { rule: { anchorDate: currentDueDate, interval } }, ...extra });
  assert.equal((await move(day, 7)).status, 409);
  assert.equal((await move('2031-12-25', 7)).status, 409);
  assert.equal((await move('2032-01-02', 6, {})).status, 409);
  assert.deepEqual(await read(), task);
  const edited = await move('2032-01-02', 6);
  assert.equal(edited.status, 200);
  const changed = await read();
  assert.equal(changed.currentCycle!.id, task.currentCycle!.id);
  assert.equal(changed.currentCycle!.dueDate, '2032-01-02');
  const next = (await finish(changed)).task;
  assert.equal(next.currentCycle!.dueDate, '2032-01-08');
  assert.notEqual(next.currentCycle!.id, task.currentCycle!.id);
  assert.equal(reminders.getReminderHistory(task.id, 'owner').find(row => row.id === first.currentCycle!.id)?.dueDate, day);
});

test('invalid rule values cannot silently replace the period or become null in a stored configuration', async t => {
  const { url, read } = await setup(t);
  const before = await read();
  for (const rule of [{ interval: 'invalid' }, { interval: null }, { interval: 0.5 }, { interval: [2] },
    { unit: 'week' }, { frequency: 'unknown' }, { anchorDate: '2032-02-30' }]) {
    assert.equal((await request(url, 'PATCH', { config: { rule } })).status, 400);
  }
  assert.equal((await request(url, 'PATCH', { enabled: 'false' })).status, 400);
  assert.deepEqual(await read(), before);
});

test('a restored task cannot revive a pre-restore revision even when the original IDs and timestamps match', async t => {
  const { first, url, read, finish } = await setup(t, false);
  const done = await finish(first);
  assert.equal((await request('completions/' + done.id + '/reopen', 'POST', {})).status, 200);
  const current = await read();
  const backup = reminders.exportUserReminderData('owner');
  reminders.restoreUserReminderData('owner', backup, 'merge');
  assert.deepEqual(await read(), current);
  for (const mode of ['replace', 'merge'] as const) {
    const old = await read();
    if (mode === 'merge') assert.equal((await request(url, 'DELETE', { expectedRevision: old.revision })).status, 200);
    reminders.restoreUserReminderData('owner', backup, mode);
    await reminders.initReminderDb();
    const restored = await read();
    for (const previous of [first, current, old]) {
      assert.notEqual(restored.revision, previous.revision);
      assert.equal((await request(url, 'DELETE', { expectedRevision: previous.revision })).status, 409);
    }
    assert.deepEqual(await read(), restored);
  }
});

test('a date confirmation can correct a legacy key while an unrelated edit leaves it untouched', async t => {
  const { first, read, url, finish } = await setup(t);
  const backup = reminders.exportUserReminderData('owner');
  const row = backup.cycles.find(c => c.id === first.currentCycle!.id)!;
  const oldKey = '2032-01-08';
  row.cycleKey = oldKey;
  reminders.restoreUserReminderData('owner', backup, 'replace');
  const restored = await read();
  assert.equal(restored.currentCycle!.cycleKey, oldKey);
  assert.equal((await request(url, 'PATCH', { name: 'New name' })).status, 200);
  const task = await read();
  assert.equal(task.currentCycle!.cycleKey, oldKey);
  const ok = await request(url, 'PATCH', { config: task.config, currentDueDate: day, expectedRevision: task.revision });
  assert.equal(ok.status, 200);
  assert.equal((await read()).currentCycle!.cycleKey, day);
  const next = (await finish(await read())).task;
  assert.equal(next.currentCycle!.dueDate, oldKey);
  assert.notEqual(next.currentCycle!.id, first.currentCycle!.id);
});

test('a full legacy form can echo its own time zone but cannot silently change task type', async t => {
  const { first, read, url } = await setup(t);
  const timezone = 'America/Los_Angeles';
  reminders.updateReminderTask(first.id, 'owner', { timezone });
  const active = await read();
  assert.equal((await request(url, 'PATCH', { ...active, type: 'sim' })).status, 400);
  assert.deepEqual(await read(), active);
  assert.equal((await request(url, 'PATCH', { ...active, name: 'Local day' })).status, 200);
  assert.equal((await read()).timezone, timezone);
});

test('skipped deletes roll back the task, attempts, history, audit and linked calendar across restart', async t => {
  const SQL = await (await import('sql.js')).default();
  const { first, url, read, finish } = await setup(t);
  const { task } = await finish(first);
  const body = { expectedRevision: task.revision };
  const inject = async (area: string, statement: string) => {
    const file = path.join(root, area + '.db');
    const db = new SQL.Database(new Uint8Array(fs.readFileSync(file)));
    try { db.run(statement); fs.writeFileSync(file, db.export()); }
    finally { db.close(); }
    await reminders.initReminderDb();
    await schedules.initScheduleDb();
  };
  const snapshot = () => ({
    cycles: reminders.getReminderHistory(task.id, 'owner'),
    queue: reminders.readReminderDeliveries('owner', task.id),
    calendar: [first, task].map(item => schedules.getSchedule(reminderScheduleId(item.currentCycle!.id))),
  });
  const original = snapshot();
  for (const table of ['reminder_tasks', 'reminder_deliveries', 'reminder_cycles', 'reminder_audit_logs', 'schedules']) {
    const area = table === 'schedules' ? 'schedule' : 'reminder';
    await inject(area, 'CREATE TRIGGER ignore_delete BEFORE DELETE ON ' + table + ' BEGIN SELECT RAISE(IGNORE); END');
    try {
      assert.equal((await request(url, 'DELETE', body)).status, 400);
      assert.deepEqual(await read(), task);
      assert.deepEqual(snapshot(), original);
    } finally { await inject(area, 'DROP TRIGGER ignore_delete'); }
    assert.deepEqual(await read(), task);
    assert.deepEqual(snapshot(), original);
  }
  assert.equal((await request(url, 'DELETE', body)).status, 200);
  assert.equal(await read(), undefined);
  assert.deepEqual(snapshot().calendar, [null, null]);
});
