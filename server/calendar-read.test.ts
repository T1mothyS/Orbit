import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';

const root = createTemporaryFixture('orbit-calendar-read-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false' });
const api = await import('./index.js');
const db = await import('./db.js');
const schedule = await import('./schedule-store.js');
const reminders = await import('./reminder-store.js');
const sync = await import('./reminder-calendar-sync.js');

// A legacy account with a task but no cycles or linked schedule.
await reminders.initReminderDb();
const legacy = reminders.exportReminderDb();
const SQL = await (await import('sql.js')).default();
const fixture = new SQL.Database(legacy);
fixture.run(`INSERT INTO reminder_tasks (id,user_id,type,name,enabled,timezone,config,created_at,updated_at)
  VALUES ('legacy-task','legacy','generic','legacy',1,'Asia/Shanghai',?,'2026-01-01','2026-01-01')`, [JSON.stringify({
  templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2031-05-01', advancePolicy: 'calendar' },
  reminderTime: '12:00', reminderOffsets: [0], actionGuide: '', priority: 'medium',
})]);
fs.writeFileSync(path.join(root, 'reminder.db'), fixture.export());
fixture.close();
await api.initializeServer();

test('startup repairs a legacy missing cycle before the first request', () => {
  const [task] = reminders.listReminderTasks('legacy', 'read');
  assert(task.currentCycle);
  assert.equal(schedule.getSchedule(sync.reminderScheduleId(task.currentCycle.id))?.user_id, 'legacy');
});

test('calendar reads stay pure across midnight and after legacy projection repair', async t => {
  const now = new Date('2031-06-01T15:59:30Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const users = ['owner', 'other'].map(id => db.createUser({
    id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0,
    created_at: now.toISOString(), updated_at: now.toISOString(),
  }));
  const server = api.app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  async function request(route: string, account = 0, body?: object) {
    const res = await fetch('http://127.0.0.1:' + port + '/api/' + route, {
      headers: { Authorization: 'Bearer ' + api.signUserToken(users[account]), 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    return res.json();
  }
  const input = { type: 'generic', name: 'calendar probe', config: {
    rule: { frequency: 'monthly', anchorDate: '2031-06-01', dayOfMonth: 1 },
  }};
  const { task } = await request('cycle-reminders', 0, input);
  const id = sync.reminderScheduleId(task.currentCycle.id);
  assert.equal(schedule.getSchedule(id)?.user_id, 'owner');
  schedule.deleteSchedule(id);
  assert.equal(schedule.getSchedule(id), null);
  const rename = fs.renameSync;
  const writes: string[] = [];
  let fail = true;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to).endsWith('.db')) writes.push(path.basename(String(to)));
    if (fail && String(to) === path.join(root, 'schedule.db')) {
      fail = false;
      throw new Error('synthetic repair interruption');
    }
    rename(from, to);
  });
  assert.throws(() => sync.reconcileReminderCalendars());
  assert.equal(schedule.getSchedule(id), null);
  sync.reconcileReminderCalendars();
  assert.equal(schedule.getSchedule(id)?.user_id, 'owner');
  writes.length = 0;
  sync.reconcileReminderCalendars();
  for (const status of ['pending', 'expired']) {
    const list = await request('cycle-reminders');
    assert.equal(list.tasks[0].currentCycle.status, status);
    assert.equal(list.stats.expired, Number(status === 'expired'));
    for (const route of ['schedules', 'schedules/date/2031-06-01', 'schedules?start=2031-06-01&end=2031-06-02']) {
      assert.deepEqual((await request(route)).schedules.map((row: { id: string }) => row.id), [id]);
      assert.deepEqual((await request(route, 1)).schedules, []);
    }
    assert.equal((await request('cycle-reminders', 1)).tasks.length, 0);
    t.mock.timers.tick(60000);
  }
  assert.deepEqual(writes, []);
  assert.equal(reminders.getReminderTask(task.id, 'other'), null);
});

test('backup restore keeps the next cycle when both rows share a timestamp', async t => {
  const backups = await import('./backup-service.js');
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2031-07-01T10:00:00Z') });
  const stamp = new Date().toISOString();
  db.createUser({ id: 'restore-owner', email: 'restore@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
  const task = reminders.createReminderTask({
    userId: 'restore-owner', type: 'generic', name: 'tie', timezone: 'Asia/Shanghai',
    config: { templateKey: 'custom', rule: { frequency: 'monthly', anchorDate: '2031-07-01',
      dayOfMonth: 1, interval: 1, advancePolicy: 'calendar' }, reminderOffsets: [0], reminderTime: '12:00',
      actionGuide: '', priority: 'medium' },
  });
  const next = reminders.completeReminderCycle(task.id, 'restore-owner', task.currentCycle!.id, '2031-07-01')!.currentCycle!;
  assert.equal(next.createdAt, task.currentCycle!.createdAt);
  assert.equal(next.dueDate, '2031-08-01');
  const id = sync.reminderScheduleId(next.id);
  assert.equal(schedule.getSchedule(id), null);
  const pass = 'synthetic-restore-only';
  const { withExclusiveStorage } = await import('./runtime/maintenance.js');
  const snapshot = await withExclusiveStorage(() => backups.createUserBackup('restore-owner', pass));
  await withExclusiveStorage(() => backups.restoreUserBackup('restore-owner', snapshot, pass, 'merge'), 'business');
  assert.equal(schedule.getSchedule(id)?.user_id, 'restore-owner');
  assert.equal(reminders.listReminderTasks('restore-owner', 'read')[0].currentCycle?.id, next.id);
  await withExclusiveStorage(() => backups.restoreUserBackup('restore-owner', snapshot, pass, 'replace'), 'business');
  assert.equal(schedule.getSchedule(id)?.user_id, 'restore-owner');
  assert.equal(reminders.listReminderTasks('restore-owner', 'read')[0].currentCycle?.id, next.id);
});

test('authenticated date reads include both ends of civil ranges and project instants to the current account', async t => {
  const now = '2031-01-01T00:00:00Z';
  const people = ['Asia/Shanghai', 'America/Los_Angeles', 'Pacific/Kiritimati'].map((zone, i) => {
    const id = 'calendar-zone-' + i;
    const person = db.createUser({
      id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: now, updated_at: now,
    });
    db.upsertReminder({ id: 'pref-' + i, user_id: id, enabled: 0, hour: 8, minute: 0, timezone: zone, created_at: now, updated_at: now });
    const put = (title: string, start_time: string, all_day = false, is_unscheduled = false) => schedule.createSchedule({
      id: id + '-' + title, user_id: id, calendar_id: 'personal', type: 'todo', title, start_time, all_day, is_unscheduled,
      category: 'other', priority: 'medium', is_completed: false, is_repeated: false, reminders: [], is_high_risk: false,
    });
    put('midnight', '2031-01-01', true);
    put('local', '2031-01-01T23:59:00');
    put('prior', '2030-12-31T18:00:00Z');
    put('early', '2031-01-01T04:00:00Z');
    put('late', '2031-01-02T02:10:00+01:00');
    put('dateline', '2030-12-30T23:20:00-12:00');
    put('undated', '2031-01-01T10:00:00Z', false, true);
    return { id, zone, person };
  });
  const listener = api.app.listen(0, '127.0.0.1');
  t.after(() => { listener.close(); });
  await once(listener, 'listening');
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  for (const [i, { id, person, zone }] of people.entries()) {
    const expected = [['midnight', 'local', 'prior', 'early'], ['midnight', 'local', 'late'], ['midnight', 'local', 'prior', 'early', 'dateline']][i].sort();
    for (const route of ['date/2031-01-01', 'by-date/2031-01-01', '?start=2031-01-01&end=2031-01-01', '']) {
      const url: string = 'http://127.0.0.1:' + address.port + '/api/schedules' + (route.includes('/') ? '/' : '') + route;
      const response: Response = await fetch(url, { headers: { Authorization: 'Bearer ' + api.signUserToken(person) } });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.schedules.every((item: { user_id: string }) => item.user_id === id), true);
      if (route) assert.deepEqual(result.schedules.map((item: { title: string }) => item.title).sort(), expected, zone + ' ' + route);
      else { assert.equal(result.timezone, zone); assert.equal(result.schedules.length, 7); }
    }
  }
});

test('invalid days never normalize into a different calendar day and legacy preferences use the effective zone', async t => {
  const saved = process.env.APP_TIMEZONE;
  t.after(() => { if (saved === undefined) delete process.env.APP_TIMEZONE; else process.env.APP_TIMEZONE = saved; });
  process.env.APP_TIMEZONE = 'UTC';
  const id = 'calendar-old-zone';
  const now = new Date().toISOString();
  const person = db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: now, updated_at: now });
  const row = schedule.createSchedule({
    id: id + '-test', user_id: id, calendar_id: 'personal', type: 'event', title: '合成样例',
    start_time: '2026-03-02T15:00:00Z', all_day: false, category: 'other', priority: 'medium',
    is_completed: false, is_repeated: false, reminders: [], is_high_risk: false,
  });
  assert.deepEqual(schedule.getSchedulesByDate('2026-02-30', id, 'UTC'), []);
  assert.deepEqual(schedule.getSchedulesByDateRange('2026-02-30', '2026-03-03', id, 'UTC'), []);
  assert.deepEqual(schedule.getSchedulesByDateRange('2026-03-02T14:00:00Z', '2026-03-02T16:00:00Z', id, 'UTC').map(x => x.id), [row.id]);
  const listener = api.app.listen(0, '127.0.0.1');
  t.after(() => { listener.close(); });
  await once(listener, 'listening');
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  const call = (endpoint: string) => fetch('http://127.0.0.1:' + address.port + '/api/' + endpoint,
    { headers: { Authorization: 'Bearer ' + api.signUserToken(person) } });
  for (const target of ['schedules/date/2026-02-30', 'schedules/by-date/2026-02-30', 'schedules?start=2026-02-30&end=2026-03-03']) {
    assert.equal((await call(target)).status, 400);
  }
  assert.equal((await (await call('schedules')).json()).timezone, 'UTC');
  assert.equal((await (await call('notification-preferences')).json()).preference.timezone, 'UTC');
  const end = '2026-03-02T19:01:02.123456Z';
  schedule.restoreUserScheduleData(id, { schedules: [{ ...row, id: 'calendar-legacy-long', end_time: end }] }, 'merge');
  const edit = (end_time: string) => fetch('http://127.0.0.1:' + address.port + '/api/schedules/calendar-legacy-long', {
    method: 'PUT', headers: { Authorization: 'Bearer ' + api.signUserToken(person), 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'event', title: '仅标题变化', start_time: row.start_time, end_time, all_day: false }),
  });
  assert.equal((await edit(end)).status, 200);
  assert.equal(schedule.getSchedule('calendar-legacy-long')?.end_time, end);
  assert.equal((await edit('2026-03-02T20:01:02.123456Z')).status, 400);
  assert.equal(schedule.getSchedule('calendar-legacy-long')?.end_time, end);
});

test('adding an all-day midnight representation does not record a spurious reschedule', async () => {
  const { queryOne } = await import('./database/connection.js');
  const id = 'midnight-normalization', user_id = 'calendar-day-change';
  schedule.createSchedule({ id, user_id, title: '全天事项', calendar_id: 'personal', type: 'todo',
    start_time: '2031-01-01', all_day: true, category: 'other', priority: 'medium',
    is_completed: false, is_repeated: false, reminders: [], is_high_risk: false });
  const moves = () => queryOne<{ total: number }>(
    "SELECT COUNT(*) AS total FROM orbit_activity_events WHERE user_id=? AND source_id=? AND kind='task_rescheduled'", [user_id, id])?.total;
  assert.equal(moves(), 0);
  schedule.updateSchedule(id, { start_time: '2031-01-01T00:00:00', reminders: ['15'] });
  assert.equal(moves(), 0);
  schedule.updateSchedule(id, { start_time: '2031-01-02T00:00:00' });
  assert.equal(moves(), 1);
});
