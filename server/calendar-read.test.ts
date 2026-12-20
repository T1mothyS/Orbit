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
