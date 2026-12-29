import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';

const tempDir = createTemporaryFixture('aicalendar-reminder-timing-');
process.env.DATA_DIR = tempDir;
process.env.APP_TIMEZONE = 'Asia/Shanghai';

const SQL = await initSqlJs();
const seed = new SQL.Database();
seed.run(`
  CREATE TABLE reminder_tasks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('credit_card', 'sim')),
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    config TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`);
seed.run(
  `INSERT INTO reminder_tasks (id, user_id, type, name, enabled, timezone, config, created_at, updated_at)
   VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  [
    'migration-task',
    'migration-user',
    'sim',
    '迁移前任务',
    'UTC',
    JSON.stringify({
      provider: '测试运营商',
      numberMasked: '138****0000',
      region: '中国大陆',
      intervalDays: 30,
      lastOperationDate: '2026-09-01',
      actionGuide: '测试',
      reminderOffsets: [0],
      reminderTime: '09:00',
      priority: 'medium',
    }),
    '2026-09-01T00:00:00.000Z',
    '2026-09-01T00:00:00.000Z',
  ],
);
fs.writeFileSync(path.join(tempDir, 'reminder.db'), Buffer.from(seed.export()));

const reminders = await import('./reminder-store.js');
await reminders.initReminderDb();

test('周期日历投影只在状态变化或缺失时写盘', async (t) => {
  const schedules = await import('./schedule-store.js');
  const { syncReminderTaskToCalendar } = await import('./reminder-calendar-sync.js');
  await schedules.initScheduleDb();
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-10T01:00:00Z') });
  const rename = fs.renameSync;
  let writes = 0;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === path.join(tempDir, 'schedule.db')) writes++;
    rename(from, to);
  });

  const user = 'projection-owner';
  const task = reminders.createReminderTask({
    userId: user, type: 'generic', name: '周期日历投影', timezone: 'Asia/Shanghai',
    config: {
      templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2026-12-10', advancePolicy: 'calendar' },
      reminderTime: '12:00', reminderOffsets: [0], actionGuide: '', priority: 'medium',
    },
  });
  const first = syncReminderTaskToCalendar(task)!;
  assert.equal(first.start_time, '2026-12-10T00:00:00');
  assert.equal(first.end_time, undefined);
  assert.equal(first.all_day, true);
  assert.equal(writes, 1);
  syncReminderTaskToCalendar(task);
  syncReminderTaskToCalendar(task);
  assert.equal(writes - 1, 0, '两次未改变的同步不应写盘');

  schedules.deleteSchedule(first.id);
  assert.equal(syncReminderTaskToCalendar(task)?.id, first.id);
  const changed = reminders.updateReminderTask(task.id, user, {
    timezone: 'America/Los_Angeles',
    config: { ...task.config, rule: { frequency: 'once', anchorDate: '2026-12-12', advancePolicy: 'calendar' } },
  })!;
  assert.equal(syncReminderTaskToCalendar(changed)?.start_time, '2026-12-12T00:00:00');
  const cycle = changed.currentCycle!;
  const planned = reminders.setCyclePlannedDate(cycle.id, user, '2026-12-11');
  assert.equal(syncReminderTaskToCalendar(planned)?.start_time, '2026-12-11T00:00:00');
  assert.equal(planned.currentCycle?.dueDate, '2026-12-12');
  const done = reminders.completeReminderCycle(task.id, user, cycle.id, '2026-12-11')!;
  assert.equal(syncReminderTaskToCalendar(done)?.is_completed, true);
  const reopened = reminders.reopenReminderCycle(task.id, user, cycle.id)!;
  assert.equal(syncReminderTaskToCalendar(reopened)?.is_completed, false);
});

test('周期提醒一次性迁移为上海时区 12:00 并在重复启动时保持幂等', async () => {
  const task = reminders.listReminderTasks('migration-user')[0];
  assert.equal(task.timezone, reminders.DEFAULT_CYCLE_REMINDER_TIMEZONE);
  assert.equal((task.config as { reminderTime: string }).reminderTime, reminders.DEFAULT_CYCLE_REMINDER_TIME);

  const backupDir = path.join(tempDir, 'migration-backups');
  const firstBackups = fs.readdirSync(backupDir).filter(name => name.startsWith('reminder-cycle-defaults-'));
  assert.equal(firstBackups.length, 1);
  assert.equal(await reminders.applyCycleReminderDefaultsMigration(), false);

  await reminders.initReminderDb();
  const secondBackups = fs.readdirSync(backupDir).filter(name => name.startsWith('reminder-cycle-defaults-'));
  assert.deepEqual(secondBackups, firstBackups);
});

test('周期提醒在上海时间 12:00 前不入队，到点后所有渠道共用同一触发点', () => {
  const today = reminders.todayInTimezone(reminders.DEFAULT_CYCLE_REMINDER_TIMEZONE, new Date());
  const task = reminders.createReminderTask({
    userId: 'timing-user',
    type: 'generic',
    name: '中午触发测试',
    timezone: reminders.DEFAULT_CYCLE_REMINDER_TIMEZONE,
    config: {
      templateKey: 'custom',
      rule: { frequency: 'once', anchorDate: today, advancePolicy: 'calendar' },
      reminderOffsets: [0],
      reminderTime: reminders.DEFAULT_CYCLE_REMINDER_TIME,
      actionGuide: '测试',
      priority: 'medium',
    },
  });

  const beforeNoon = reminders.getDueReminders(new Date(`${today}T03:59:00.000Z`)).filter(item => item.task.id === task.id);
  assert.equal(beforeNoon.length, 0);

  const atNoon = reminders.getDueReminders(new Date(`${today}T04:00:00.000Z`)).filter(item => item.task.id === task.id);
  assert.equal(atNoon.length, 1);
  assert.equal(atNoon[0].delayed, false);
});

test('服务中断跨过日期时立即补发并保留延迟标记', () => {
  const today = reminders.todayInTimezone(reminders.DEFAULT_CYCLE_REMINDER_TIMEZONE, new Date());
  const task = reminders.createReminderTask({
    userId: 'late-user',
    type: 'generic',
    name: '延迟补发测试',
    timezone: reminders.DEFAULT_CYCLE_REMINDER_TIMEZONE,
    config: {
      templateKey: 'custom',
      rule: { frequency: 'once', anchorDate: today, advancePolicy: 'calendar' },
      reminderOffsets: [0],
      reminderTime: reminders.DEFAULT_CYCLE_REMINDER_TIME,
      actionGuide: '测试',
      priority: 'medium',
    },
  });

  const nextDay = reminders.addDays(today, 1);
  const delayed = reminders.getDueReminders(new Date(`${nextDay}T04:00:00.000Z`)).filter(item => item.task.id === task.id);
  assert.equal(delayed.length, 1);
  assert.equal(delayed[0].delayed, true);
});

test('手动设置 00:00 仍合法并在上海本地午夜触发', () => {
  const today = reminders.todayInTimezone(reminders.DEFAULT_CYCLE_REMINDER_TIMEZONE, new Date());
  const tomorrow = reminders.addDays(today, 1);
  const task = reminders.createReminderTask({
    userId: 'midnight-user',
    type: 'generic',
    name: '手动午夜测试',
    timezone: reminders.DEFAULT_CYCLE_REMINDER_TIMEZONE,
    config: {
      templateKey: 'custom',
      rule: { frequency: 'once', anchorDate: tomorrow, advancePolicy: 'calendar' },
      reminderOffsets: [0],
      reminderTime: '00:00',
      actionGuide: '测试',
      priority: 'low',
    },
  });

  const beforeMidnight = reminders.getDueReminders(new Date(`${today}T15:59:00.000Z`)).filter(item => item.task.id === task.id);
  assert.equal(beforeMidnight.length, 0);
  const atMidnight = reminders.getDueReminders(new Date(`${today}T16:00:00.000Z`)).filter(item => item.task.id === task.id);
  assert.equal(atMidnight.length, 1);
  assert.equal(atMidnight[0].delayed, false);
});

test('today, sent day and the seven-day window follow each reminder clock', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2031-12-31T16:00:01Z') });
  const id = 'clock-window';
  for (const timezone of ['Asia/Shanghai', 'America/Los_Angeles']) {
    for (const anchorDate of ['2031-12-31', '2032-01-01', '2032-01-07', '2032-01-08', '2032-01-09']) {
      reminders.createReminderTask({ userId: id, type: 'generic', name: 'clock', timezone, config: {
        templateKey: 'custom', rule: { frequency: 'once', anchorDate, advancePolicy: 'calendar' },
        reminderOffsets: [0], reminderTime: '00:00', actionGuide: '', priority: 'medium',
      } });
    }
  }
  const items = reminders.listReminderTasks(id, 'read');
  const due = (timezone: string) => items.filter(item => item.timezone === timezone && reminders.getReminderStats(id, [item]).dueSoon)
    .map(item => item.currentCycle!.dueDate).sort();
  assert.deepEqual(due('Asia/Shanghai'), ['2032-01-01', '2032-01-07', '2032-01-08']);
  assert.deepEqual(due('America/Los_Angeles'), ['2031-12-31', '2032-01-01', '2032-01-07']);
  const item = items.find(task => task.timezone === 'Asia/Shanghai' && task.currentCycle?.dueDate === '2032-01-01')!;
  const delivery = reminders.readReminderDeliveries(id, item.id)[0];
  assert.equal(reminders.claimDelivery(delivery.id), true);
  reminders.markDeliverySent(delivery.id);
  assert.equal(reminders.getReminderTask(item.id, id)!.lastReminderDate, '2032-01-01');
  const done = reminders.completeReminderCycle(item.id, id, item.currentCycle!.id, '2032-01-01')!;
  assert.equal(reminders.getReminderStats(id, [done]).dueSoon, 0);
});

test('calendar arithmetic preserves four-digit dates even in years 0 through 99', () => {
  assert.equal(reminders.addDays('0001-01-02', 7), '0001-01-09');
  assert.equal(reminders.addDays('0099-12-31', 1), '0100-01-01');
  assert.equal(reminders.addDays('0999-12-30', 1), '0999-12-31');
  assert.equal(reminders.clampDateForMonth(0, 2, 30), '0000-02-29');
  assert.equal(reminders.clampDateForMonth(99, 2, 30), '0099-02-28');
});
