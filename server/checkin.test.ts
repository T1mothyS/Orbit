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

test('natural seven-day boundary and overnight plan anchor work in the account timezone', () => {
  const user = account(), p = store.writeCheckinProject(user, fields, undefined, initial);
  assert.equal(store.readCheckinDay(user, undefined, now).oldest, '2026-11-29');
  assert.equal(store.saveCheckinRecord(user, planned(p, '2026-11-29'), undefined, now).record.actualAt, '2026-11-29T00:00:00.000Z');
  assert.throws(() => store.saveCheckinRecord(user, planned(p, '2026-11-28'), undefined, now), /最近七天/);
  const night = store.writeCheckinProject(user, { ...fields, times: ['23:45'], windowMinutes: 90 }, undefined, initial);
  const afterMidnight = new Date('2026-12-04T16:15:00.000Z');
  const overnight = store.readCheckinDay(user, undefined, afterMidnight).instances.find(row => row.projectId === night.projectId);
  assert.equal(overnight?.day, '2026-12-04');
  assert.equal(overnight?.endsAt, '2026-12-04T17:15:00.000Z');
  const completed = store.saveCheckinRecord(user, { ...planned(night, '2026-12-04', '23:45'), actualAt: '2026-12-05T00:14' }, undefined, afterMidnight);
  assert.equal(completed.record.day, '2026-12-04');
  assert.equal(completed.record.actualAt, '2026-12-04T16:14:00.000Z');
  assert.equal(completed.record.plannedAt, '2026-12-04T15:45:00.000Z');
  assert.throws(() => store.saveCheckinRecord(user, { projectId: p.projectId, outcome: 'completed', actualAt: '2026-12-05T10:00' }, undefined, now), /已发生/);
  const extra = store.saveCheckinRecord(user, { projectId: p.projectId, outcome: 'completed' }, undefined, now).record;
  assert.equal(extra.instanceId, null);
  store.undoCheckinRecord(user, extra.id, new Date(+now + 1000));
  assert.equal(store.readCheckinDay(user, undefined, now).adHoc.length, 0);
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
  attachments.deleteUserAttachmentFiles(activity.deleteUserActivity(user).attachments);
  db.clearUserData(user);
  assert.equal(store.exportCheckin(user).records.length, 0);
  assert.throws(() => photos.readCheckinPhoto(user, photo.id));
  backups.restoreUserBackup(user, backup, password, 'replace');
  const restored = store.exportCheckin(user).records[0];
  assert.equal(restored.id, record.id);
  assert.equal(photos.readCheckinPhoto(user, restored.photoIds[0]).mime, 'image/webp');
  attachments.deleteUserAttachmentFiles(activity.deleteUserActivity(other).attachments);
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
