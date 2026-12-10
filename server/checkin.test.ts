import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { CHECKIN_DEFAULT } from '../src/utils/checkin.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-checkin-test-'));
process.env.DATA_DIR = root;
process.env.APP_TIMEZONE = 'Asia/Shanghai';
const db = await import('./db.js');
const store = await import('./checkin-store.js');
const photos = await import('./checkin-photos.js');
const backups = await import('./backup-service.js');
const exports = await import('./export-service.js');
const { getHomeSnapshot } = await import('./home.js');
await db.initDb();
await (await import('./schedule-store.js')).initScheduleDb();
await (await import('./reminder-store.js')).initReminderDb();
const activity = await import('./activity-store.js');
const attachments = await import('./attachment-service.js');
await activity.initActivityDb();
after(() => fs.rmSync(root, { recursive: true, force: true }));

const now = new Date('2026-12-05T01:00:00.000Z');
const initial = new Date('2026-11-24T00:00:00.000Z');
const fields = { ...CHECKIN_DEFAULT, name: '早间打卡' };
function account() {
  const id = randomUUID();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: initial.toISOString(), updated_at: initial.toISOString() });
  return id;
}
function planned(project: { projectId: string; id: string }, day: string, time = '08:00') {
  return { projectId: project.projectId, instanceId: store.checkinInstanceId(project.id, day, time), outcome: 'completed' };
}

test('planned writes are idempotent and revisions preserve old fields, windows, and record IDs', () => {
  const user = account();
  const config = { ...fields, fields: ['number','choice','note'], required: ['number','choice'], options: ['菜','蛋'], multi: true, unit: '份' };
  const p = store.writeCheckinProject(user, config, undefined, initial);
  const input = { ...planned(p, '2026-12-05'), outcome: 'completed', numberValue: 2.5, choices: ['菜','蛋'], note: '自选' };
  const first = store.saveCheckinRecord(user, input, undefined, now);
  const retry = store.saveCheckinRecord(user, input, undefined, now);
  assert.equal(first.created, true);
  assert.equal(retry.created, false);
  assert.equal(first.record.id, retry.record.id);
  assert.notEqual(first.record.id, input.instanceId);
  store.writeCheckinProject(user, { ...fields, name: '新名称', times: ['10:00'], revisionId: p.id }, p.projectId, new Date(+now + 10));
  const before = store.readCheckinDay(user, undefined, new Date(+now + 20));
  assert.equal(before.instances[0].record?.numberValue, 2.5);
  assert.deepEqual(before.instances[0].record?.choices, ['菜','蛋']);
  assert.equal(before.instances[0].config.name, p.config.name);
  assert.equal(before.instances[1].config.name, '新名称');
  const edit = store.saveCheckinRecord(user, { ...input, note: '更正', version: 1 }, first.record.id, new Date(+now + 25));
  assert.equal(edit.record.submittedAt, first.record.submittedAt);
  assert.notEqual(edit.record.updatedAt, first.record.updatedAt);
  assert.throws(() => store.saveCheckinRecord(user, { ...input, version: 1 }, first.record.id, now), { status: 409 });
  assert.throws(() => store.undoCheckinRecord(user, first.record.id, new Date(+now + 30)), { status: 409 });
});

test('plan opens and expires at the exact 12-hour boundaries, including both sides of midnight', () => {
  const user = account();
  const project = store.writeCheckinProject(user, { ...fields, windowMinutes: 90 }, undefined, initial);
  const day = '2026-12-05';
  const input = planned(project, day);
  const opens = new Date('2026-12-04T12:00:00.000Z');
  const closes = new Date('2026-12-05T12:00:00.000Z');
  const before = store.readCheckinRange(user, day, day, new Date(+opens - 1)).instances[0];
  assert.equal(before.state, 'upcoming');
  assert.equal(before.opensAt, opens.toISOString());
  assert.equal(before.endsAt, closes.toISOString());
  assert.throws(() => store.saveCheckinRecord(user, input, undefined, new Date(+opens - 1)), /尚未开放/);
  assert.equal(store.readCheckinDay(user, undefined, opens).instances.find(row => row.day === day)?.state, 'open');
  const first = store.saveCheckinRecord(user, input, undefined, opens).record;
  assert.equal(first.day, day);
  assert.equal(first.actualAt, opens.toISOString());
  assert.equal(first.plannedAt, '2026-12-05T00:00:00.000Z');
  const edit = store.saveCheckinRecord(user, { ...input, version: 1 }, first.id, new Date(+closes - 1));
  assert.equal(edit.record.version, 2);
  assert.throws(() => store.saveCheckinRecord(user, { ...input, version: 2 }, first.id, closes), { status: 409 });
  assert.throws(() => store.undoCheckinRecord(user, first.id, closes), /已锁定/);
  assert.equal(store.readCheckinDay(user, day, closes).instances[0].record?.id, first.id);
  assert.throws(() => store.saveCheckinRecord(user, planned(project, '2026-11-29'), undefined, closes), /已过期/);
  const night = store.writeCheckinProject(user, { ...fields, times: ['23:45'] }, undefined, initial);
  const afterMidnight = new Date('2026-12-04T16:15:00.000Z');
  const overnight = store.readCheckinDay(user, undefined, afterMidnight).instances.find(row => row.projectId === night.projectId && row.day === '2026-12-04');
  assert.equal(overnight?.endsAt, '2026-12-05T03:45:00.000Z');
  const completed = store.saveCheckinRecord(user, { ...planned(night, '2026-12-04', '23:45'), actualAt: '2026-12-05T00:14' }, undefined, afterMidnight);
  assert.equal(completed.record.day, '2026-12-04');
  assert.equal(completed.record.actualAt, '2026-12-04T16:14:00.000Z');
});

test('free and associated quick notes are isolated and survive merge, replace, and legacy flags', async () => {
  const { readCheckinMonth } = await import('./checkin-statistics.js');
  const user = account(), other = account();
  const project = store.writeCheckinProject(user, { ...fields, fields: ['number'], required: ['number'] }, undefined, initial);
  const free = store.saveCheckinRecord(user, { projectId: null, note: ' 自由记录 ' }, undefined, now).record;
  const linked = store.saveCheckinRecord(user, { projectId: project.projectId, quickNote: true, note: '带项目标签' }, undefined, now).record;
  assert.equal(free.projectId, null);
  assert.equal(free.revisionId, null);
  assert.equal(linked.revisionId, null);
  assert.equal(linked.projectId, project.projectId);
  assert.throws(() => store.saveCheckinRecord(other, { quickNote: true, projectId: project.projectId, note: '外部记录' }, undefined, now), { status: 404 });
  assert.throws(() => store.undoCheckinRecord(other, free.id, now, 1), { status: 404 });
  assert.throws(() => store.saveCheckinRecord(user, { projectId: '', note: '   ' }, undefined, now), /随手记/);
  assert.throws(() => store.saveCheckinRecord(user, { projectId: null, note: '字'.repeat(4001) }, undefined, now), /格式无效/);
  const edited = store.saveCheckinRecord(user, { version: 1, note: '修改自由记' }, free.id, now).record;
  assert.throws(() => store.undoCheckinRecord(user, edited.id, now, 1), { status: 409 });
  assert.equal(readCheckinMonth(user, '2026-12', undefined, now).adHoc, 2);
  assert.equal(readCheckinMonth(user, '2026-12', project.projectId, now).adHoc, 1);
  assert.equal(readCheckinMonth(other, '2026-12', undefined, now).adHoc, 0);
  const password = 'synthetic-checkin-password';
  const backup = backups.createUserBackup(user, password);
  backups.restoreUserBackup(other, backup, password, 'merge');
  backups.restoreUserBackup(other, backup, password, 'merge');
  assert.equal(store.exportCheckin(other).records.length, 2);
  assert.equal(store.exportCheckin(other).records.find(row => row.note === edited.note)?.projectId, null);
  assert.equal(store.exportCheckin(other).records.find(row => row.note === linked.note)?.projectId, store.exportCheckin(other).projects[0].id);
  store.undoCheckinRecord(user, edited.id, now, 2);
  assert.equal(store.exportCheckin(user).records.length, 1);
  backups.restoreUserBackup(user, backup, password, 'replace');
  assert.equal(store.exportCheckin(user).records.length, 2);
});

test('free labels, remembered labels, and skipped notes survive backup and statistics', async () => {
  const user = account(), other = account();
  const config = { ...fields, fields: ['choice'], required: ['choice'], options: ['常用'] };
  const project = store.writeCheckinProject(user, config, undefined, initial);
  const input = { ...planned(project, '2026-12-05'), choices: [' 自定义 ', '自定义'] };
  const original = store.saveCheckinRecord(user, input, undefined, now).record;
  assert.deepEqual(original.choices, ['自定义']);
  assert.equal(store.listCheckinProjects(user)[0].id, project.id);
  const edit = { ...input, version: 1, choices: ['有一顿没吃'], rememberChoices: true };
  const updated = store.saveCheckinRecord(user, edit, original.id, now).record;
  assert.equal(updated.revisionId, project.id);
  assert.deepEqual(store.listCheckinProjects(user)[0].config.options, ['常用', '有一顿没吃']);
  assert.throws(() => store.saveCheckinRecord(user, { projectId: project.projectId, outcome: 'completed', choices: ['不同', '两条'] }, undefined, now), /最多选择 1 项/);
  assert.throws(() => store.saveCheckinRecord(user, { projectId: project.projectId, outcome: 'completed', choices: [' '] }, undefined, now), /不能为空/);
  assert.throws(() => store.saveCheckinRecord(user, { projectId: project.projectId, outcome: 'completed', choices: ['字'.repeat(61)] }, undefined, now), /格式无效/);
  const skipped = store.saveCheckinRecord(user, { projectId: project.projectId, outcome: 'incomplete', note: '没有吃午饭' }, undefined, now).record;
  assert.equal(skipped.note, '没有吃午饭');
  const password = 'test-backup-password';
  const backup = backups.createUserBackup(user, password);
  backups.restoreUserBackup(other, backup, password, 'merge');
  const restored = store.exportCheckin(other);
  assert.deepEqual(restored.records.find(row => row.outcome === 'completed')?.choices, ['有一顿没吃']);
  assert.equal(restored.records.find(row => row.outcome === 'incomplete')?.note, skipped.note);
  const { readCheckinMonth } = await import('./checkin-statistics.js');
  assert.deepEqual(readCheckinMonth(other, '2026-12', restored.projects[0].id, now).choices?.options.map(option => option.label), ['有一顿没吃']);

  const options = Array.from({ length: 24 }, (_, index) => '选项 ' + index);
  const full = store.writeCheckinProject(user, { ...config, multi: true, options }, undefined, initial);
  const adHoc = { projectId: full.projectId, outcome: 'completed' };
  assert.throws(() => store.saveCheckinRecord(user, { ...adHoc, choices: ['超出预设'], rememberChoices: true }, undefined, now), /常用选项最多 24 项/);
  assert.throws(() => store.saveCheckinRecord(user, { ...adHoc, choices: [...options, '超出上限'] }, undefined, now), /最多选择 24 项/);
  assert.equal(store.exportCheckin(user).records.length, 2);
  assert.equal(store.listCheckinProjects(user).find(row => row.projectId === full.projectId)?.id, full.id);
  assert.equal(store.saveCheckinRecord(user, { ...adHoc, choices: [...options.slice(1), '超出预设'] }, undefined, now).record.choices.length, 24);
});

test('archive recovery adds an active revision, preserves the gap, and enforces scope and capacity', () => {
  const user = account();
  const project = store.writeCheckinProject(user, fields, undefined, initial);
  const archived = store.writeCheckinProject(user, { ...project.config, status: 'archived', revisionId: project.id }, project.projectId, new Date('2026-12-02T02:00:00Z'));
  const recover = { ...archived.config, status: 'active', revisionId: archived.id };
  assert.throws(() => store.writeCheckinProject(user, { ...recover, name: '同时改规则' }, project.projectId, now), /先恢复/);
  assert.throws(() => store.writeCheckinProject(account(), recover, project.projectId, now), { status: 404 });
  const added = Array.from({ length: 80 }, () => store.writeCheckinProject(user, fields, undefined, now));
  assert.throws(() => store.writeCheckinProject(user, recover, project.projectId, now), /最多保留 80/);
  store.writeCheckinProject(user, { ...added[0].config, status: 'archived', revisionId: added[0].id }, added[0].projectId, now);
  const resumed = store.writeCheckinProject(user, recover, project.projectId, now);
  assert.notEqual(resumed.id, archived.id);
  assert.deepEqual(resumed.config, project.config);
  const range = store.readCheckinRange(user, '2026-12-02', '2026-12-07', new Date('2026-12-07T02:00:00Z'), project.projectId);
  assert.deepEqual(range.instances.map(item => item.day), ['2026-12-02', '2026-12-06', '2026-12-07']);
});

test('authenticated scope is required for project, record and stored image access', async () => {
  const user = account(), other = account();
  const p = store.writeCheckinProject(user, { ...fields, fields: ['photo'], required: ['photo'] }, undefined, initial);
  const theirs = store.writeCheckinProject(other, p.config, undefined, initial);
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'yellow' } }).png().toBuffer();
  const photo = await photos.uploadCheckinPhoto(user, { name: 'image.png', mime: 'image/png', base64: png.toString('base64') });
  assert.throws(() => photos.readCheckinPhoto(other, photo.id), /无权访问/);
  assert.throws(() => store.saveCheckinRecord(other, { ...planned(theirs, '2026-12-05'), photoIds: [photo.id] }, undefined, now), { status: 400 });
  assert.throws(() => store.saveCheckinRecord(other, planned(p, '2026-12-05'), undefined, now), { status: 404 });
  await assert.rejects(photos.uploadCheckinPhoto(user, { name: 'fake.png', mime: 'image/png', base64: Buffer.from('<svg/>').toString('base64') }));
  await assert.rejects(photos.uploadCheckinPhoto(user, { name: 'oversize.png', mime: 'image/png', base64: 'a'.repeat(7_000_000) }));
  const record = store.saveCheckinRecord(user, { ...planned(p, '2026-12-05'), photoIds: [photo.id] }, undefined, now).record;
  assert.throws(() => store.undoCheckinRecord(other, record.id, now), { status: 404 });
  assert.throws(() => photos.deleteDraftPhoto(user, photo.id), /使用/);
  assert.equal(photos.readCheckinPhoto(user, photo.id).mime, 'image/webp');
  const unused = await photos.uploadCheckinPhoto(user, { name: 'unused.png', mime: 'image/png', base64: png.toString('base64') });
  photos.deleteDraftPhoto(user, unused.id);
  assert.throws(() => photos.readCheckinPhoto(user, unused.id));
  assert.equal(store.exportCheckin(other).records.length, 0);

  const password = 'test-backup-password';
  const backup = backups.createUserBackup(user, password);
  assert.equal(exports.createReadableUserExport(user).checkin.records.length, 1);
  backups.restoreUserBackup(other, backup, password, 'merge');
  const copied = store.exportCheckin(other).records[0];
  assert.notEqual(copied.id, record.id);
  assert.notEqual(copied.photoIds[0], photo.id);
  assert.deepEqual(photos.readCheckinPhoto(other, copied.photoIds[0]).bytes, photos.readCheckinPhoto(user, photo.id).bytes);
  backups.restoreUserBackup(other, backup, password, 'merge');
  assert.equal(store.exportCheckin(other).records.length, 1);
  const legacy = backups.decryptBackup<Record<string, unknown>>(backup, password);
  delete legacy.checkin;
  assert.throws(() => backups.restoreUserBackup(user, backups.encryptBackup(legacy, password), password, 'replace'), /旧备份/);
  for (const file of activity.deleteUserActivity(user).attachments) attachments.deleteAttachmentFileIfUnused(file);
  db.clearUserData(user);
  assert.equal(store.exportCheckin(user).records.length, 0);
  assert.throws(() => photos.readCheckinPhoto(user, photo.id));
  backups.restoreUserBackup(user, backup, password, 'replace');
  const restored = store.exportCheckin(user).records[0];
  assert.equal(restored.id, record.id);
  assert.equal(photos.readCheckinPhoto(user, restored.photoIds[0]).mime, 'image/webp');
  for (const file of activity.deleteUserActivity(other).attachments) attachments.deleteAttachmentFileIfUnused(file);
  db.deleteUser(other);
  assert.equal(store.exportCheckin(other).records.length, 0);
});

test('Home and Check-in reads do not write to the database or leak other accounts', () => {
  const user = account(), other = account(), p = store.writeCheckinProject(user, fields, undefined, initial);
  const file = path.join(root, 'chat.db'), before = fs.readFileSync(file);
  assert.equal(store.readCheckinDay(user, undefined, now).instances[0].state, 'open');
  assert.equal(getHomeSnapshot(user, now).items[0]?.checkin?.projectId, p.projectId);
  assert.equal(getHomeSnapshot(other, now).items.length, 0);
  assert.deepEqual(fs.readFileSync(file), before);
  store.saveCheckinRecord(user, planned(p, '2026-12-05'), undefined, now);
  assert.equal(getHomeSnapshot(user, now).items.length, 0);
});

test('monthly totals separate ad hoc from plans and only completed eligible days extend a streak', async () => {
  const { readCheckinMonth } = await import('./checkin-statistics.js');
  const user = account();
  const p = store.writeCheckinProject(user, { ...fields, times: ['08:00', '19:00'] }, undefined, new Date('2026-11-30T16:00:00Z'));
  for (const day of ['2026-12-01', '2026-12-03', '2026-12-04']) {
    store.saveCheckinRecord(user, planned(p, day), undefined, new Date(day + 'T00:00:00Z'));
    store.saveCheckinRecord(user, planned(p, day, '19:00'), undefined, new Date(day + 'T11:00:00Z'));
  }
  store.saveCheckinRecord(user, { ...planned(p, '2026-12-02', '19:00'), outcome: 'offTarget' }, undefined, new Date('2026-12-02T11:00:00Z'));
  store.saveCheckinRecord(user, { projectId: p.projectId, outcome: 'completed', actualAt: '2026-12-02T12:00' }, undefined, now);
  store.saveCheckinRecord(user, planned(p, '2026-12-05'), undefined, now);
  const before = fs.readFileSync(path.join(root, 'chat.db'));
  const month = readCheckinMonth(user, undefined, undefined, now);
  assert.equal(month.month, '2026-12');
  assert.equal(month.days.length, 31);
  assert.equal(month.planned, 10);
  assert.equal(month.completed, 7);
  assert.equal(month.adHoc, 1);
  assert.equal(month.totalRecords, 8);
  assert.equal(month.perfectDays, 3);
  assert.equal(month.currentStreak, 2);
  assert.equal(month.longestStreak, 2);
  assert.equal(month.days[1].offTarget, 1);
  assert.equal(month.days[4].scheduled, 2);
  assert.equal(month.days[4].planned, 2);
  assert.equal(month.days[5].planned, 0);
  assert.equal(readCheckinMonth(user, '2024-02', undefined, now).days.length, 29);
  assert.deepEqual(fs.readFileSync(path.join(root, 'chat.db')), before);
  assert.throws(() => readCheckinMonth(user, '2026-13', undefined, now), { status: 400 });
  assert.throws(() => readCheckinMonth(account(), '2026-12', p.projectId, now), { status: 404 });
  // An explicit incomplete result breaks the streak even before the open window closes.
  const later = new Date('2026-12-05T11:03:00.000Z');
  store.saveCheckinRecord(user, { ...planned(p, '2026-12-05', '19:00'), outcome: 'incomplete' }, undefined, later);
  const failed = readCheckinMonth(user, undefined, p.projectId, later);
  assert.equal(failed.currentStreak, 0);
  assert.equal(failed.longestStreak, 2);
  assert.equal(failed.days[4].incomplete, 1);
});

test('project statistics keep streaks across unscheduled days and only combine comparable measurements', async () => {
  const { readCheckinMonth } = await import('./checkin-statistics.js');
  const user = account();
  const config = { ...fields, times: ['08:00'], weekdays: [1, 3, 5], fields: ['number','choice'], required: ['number'], unit: 'kg', options: ['饭','菜','蛋'], multi: true };
  const p = store.writeCheckinProject(user, config, undefined, new Date('2026-11-29T16:00:00Z'));
  store.saveCheckinRecord(user, { ...planned(p, '2026-11-30'), numberValue: 60, choices: ['菜'] }, undefined, new Date('2026-11-30T01:00:00Z'));
  store.saveCheckinRecord(user, { ...planned(p, '2026-12-02'), numberValue: 61, choices: ['饭','菜'] }, undefined, new Date('2026-12-02T01:00:00Z'));
  const modified = store.writeCheckinProject(user, { ...config, revisionId: p.id, unit: 'lb' }, p.projectId, new Date('2026-12-02T11:00:00Z'));
  store.saveCheckinRecord(user, { ...planned(modified, '2026-12-04'), numberValue: 137, choices: ['菜','蛋'] }, undefined, new Date('2026-12-04T01:00:00Z'));
  store.saveCheckinRecord(user, { projectId: p.projectId, outcome: 'completed', numberValue: 138, choices: ['饭'] }, undefined, now);
  const month = readCheckinMonth(user, '2026-12', p.projectId, now);
  assert.equal(month.currentStreak, 3);
  assert.deepEqual(month.tracks[0].trend, { unit: 'lb', points: [{ day: '2026-12-04', value: 137 }, { day: '2026-12-05', value: 138 }] });
  assert.equal(month.choices?.records, 3);
  assert.deepEqual(Object.fromEntries(month.choices!.options.map(option => [option.label, option.count])), { 饭: 2, 菜: 2, 蛋: 1 });
  assert.equal(readCheckinMonth(user, '2026-12', undefined, now).choices, undefined);
  assert.equal(readCheckinMonth(user, '2026-11', p.projectId, now).completed, 1);
});

test('a change in account timezone preserves recorded plans and re-schedules future slots', () => {
  const user = account(), p = store.writeCheckinProject(user, fields, undefined, initial);
  const original = store.saveCheckinRecord(user, planned(p, '2026-12-04'), undefined, new Date('2026-12-04T01:00:00Z')).record;
  db.upsertReminder({ id: randomUUID(), user_id: user, enabled: 0, hour: 8, minute: 0, timezone: 'America/Los_Angeles', created_at: now.toISOString(), updated_at: now.toISOString() });
  store.updateCheckinTimezone(user, now);
  assert.equal(store.readCheckinDay(user, undefined, now).today, '2026-12-04');
  const next = store.readCheckinDay(user, undefined, new Date('2026-12-05T17:00:00Z'));
  assert.equal(next.instances[0].startsAt, '2026-12-05T00:00:00.000Z'); // Old Shanghai slot had already begun.
  assert.equal(next.instances[1].startsAt, '2026-12-05T16:00:00.000Z');
  assert.equal(store.readCheckinDay(user, '2026-12-04', now).instances[0].record?.id, original.id);
  assert.equal(store.listCheckinProjects(user)[0].timezone, 'America/Los_Angeles');
});

test('a nonexistent local time does not create a phantom plan during daylight saving transition', () => {
  const user = account(), at = new Date('2026-03-01T08:00:00Z');
  db.upsertReminder({ id: randomUUID(), user_id: user, enabled: 0, hour: 8, minute: 0, timezone: 'America/Los_Angeles', created_at: at.toISOString(), updated_at: at.toISOString() });
  const p = store.writeCheckinProject(user, { ...fields, times: ['02:30'] }, undefined, at);
  const after = new Date('2026-03-08T17:00:00Z');
  assert.equal(store.readCheckinDay(user, '2026-03-08', after).instances.length, 0);
  assert.equal(store.readCheckinDay(user, '2026-03-07', after).instances[0].startsAt, '2026-03-07T10:30:00.000Z');
  assert.throws(() => store.saveCheckinRecord(user, { ...planned(p, '2026-03-08', '02:30') }, undefined, after), { status: 400 });
});
