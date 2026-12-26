// Run only in a sandbox worker. All archived payloads and keys die with this run.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkLocation } from './sandbox.mjs';

const oldUser = 'historical-fixture';
const confirmation = 'RESTORE AI CALENDAR';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export async function archive({ task, payload, directory, root }) {
  assert.equal(root, checkLocation(directory));
  const historical = task === 'archive-generate-v1';
  const load = name => import(historical
    ? pathToFileURL(join(root, 'release', 'server', name + '.ts')).href
    : new URL('../../server/' + name + '.ts', import.meta.url));
  const backups = await load('backup-service');
  const db = await load('db');
  const schedules = await load('schedule-store');
  const reminders = await load('reminder-store');
  const activity = await load('activity-store');
  const vault = await load('orbit-credential-vault');
  const initialize = async () => {
    await db.initDb();
    await schedules.initScheduleDb();
    await reminders.initReminderDb();
    await activity.initActivityDb();
  };
  const recovery = task === 'archive-check-rollback' ? await load('runtime/maintenance') : undefined;
  if (recovery) await recovery.startManagedStorage(initialize);
  else await initialize();
  const password = process.env.BACKUP_ENCRYPTION_KEY;
  const exchange = join(root, historical || task === 'archive-read-v1' ? 'source-v1' : 'source-v2');
  if (task === 'archive-open-safety') {
    assert.ok(['undo', 'restored'].includes(payload.from));
    assert.match(payload.name, /^system-g[0-9]{12}-[0-9TZ-]+[a-f0-9-]{36}-[a-f0-9]{64}\.aicalendar-backup$/);
    const bytes = fs.readFileSync(join(root, payload.from, 'backups', payload.name));
    assert.equal(digest(bytes), payload.sha256);
    const data = backups.decryptBackup(bytes, password);
    assert.equal(data.version, 2);
    assert.ok(payload.name.endsWith(data.manifest.snapshotId + '-' + payload.sha256 + '.aicalendar-backup'));
    backups.restoreSystemSnapshot(bytes, confirmation);
    return { verified: payload.from, sha256: digest(bytes) };
  }
  if (task === 'archive-check-empty') {
    assert.equal(db.getUserById('alpha'), undefined);
    assert.equal(db.getUserById('prior'), undefined);
    assert.equal(vault.loadSecret('w3', 'alpha'), undefined);
    return { empty: true };
  }
  const inspectOldData = () => {
    assert.equal(db.getUserById(oldUser).email, 'historical@example.invalid');
    assert.equal(schedules.getSchedule('old-schedule').title, 'Earlier schedule');
    assert.equal(reminders.exportUserReminderData(oldUser).tasks[0].name, 'Earlier reminder');
    assert.equal(activity.listCompletions(oldUser)[0].note, 'Earlier completion');
    assert.equal(vault.loadSecret('historical', oldUser), undefined);
  };
  if (historical) {
    const now = new Date().toISOString();
    db.createUser({ id: oldUser, role: 'user', email: 'historical@example.invalid', password_hash: 'synthetic',
      disabled: 0, created_at: now, updated_at: now });
    schedules.createSchedule({ id: 'old-schedule', user_id: oldUser, title: 'Earlier schedule', calendar_id: 'personal',
      type: 'todo', start_time: '2026-12-10T09:00:00', all_day: false, category: 'other', priority: 'medium',
      is_completed: false, is_repeated: false, reminders: [], is_high_risk: false });
    reminders.createReminderTask({ userId: oldUser, type: 'generic', name: 'Earlier reminder', config: {
      templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2026-12-10', advancePolicy: 'calendar' },
      reminderOffsets: [1], reminderTime: '09:00', actionGuide: 'synthetic', priority: 'medium' } });
    activity.createCompletion({ userId: oldUser, sourceType: 'schedule', sourceId: 'old-schedule', note: 'Earlier completion' });
    vault.saveSecret('historical', oldUser, { notInV1: true });
  }
  if (historical || task === 'archive-pack') {
    const snapshot = backups.createSystemSnapshot(false);
    const bytes = fs.readFileSync(snapshot.path);
    const archive = backups.decryptBackup(bytes, password);
    assert.equal(archive.version, historical ? 1 : 2);
    assert.equal(Object.keys(archive.databases).length, 4);
    if (historical) assert.ok(!archive.manifest && !archive.vaultFiles);
    else {
      if (payload.fromV1) inspectOldData();
      assert.equal(archive.manifest.vaultKey.id, 'synthetic-vault');
      assert.equal(archive.manifest.files.filter(f => f.path.startsWith('.orbit-secrets/') && f.path.endsWith('.enc')).length, 2);
    }
    fs.copyFileSync(snapshot.path, exchange, fs.constants.COPYFILE_EXCL);
    return { version: archive.version, bytes: bytes.length, sha256: digest(bytes) };
  }
  if (task === 'archive-check-old') {
    inspectOldData();
    return { historicalData: true };
  }
  if (task === 'archive-check-rollback') {
    assert.deepEqual(vault.loadSecret('undo', 'prior'), { revision: 0 });
    assert.equal(vault.loadSecret('w3', 'alpha'), undefined);
    assert.equal(db.getUserById('alpha'), undefined);
    assert.equal(db.getUserById('prior').email, 'prior@example.invalid');
    assert.equal(fs.readFileSync(join(directory, 'attachments', 'earlier.txt'), 'utf8'), 'earlier');
    assert.equal(fs.readFileSync(join(directory, 'daily-report-media', 'earlier.png'), 'utf8'), 'prior media');
    assert.equal(JSON.parse(fs.readFileSync(join(directory, 'caldav-bridge', 'state.json'), 'utf8')).generation, 'old');
    assert.ok(!fs.existsSync(join(directory, '.system-restore.json')));
    recovery.releaseRuntimeDirectory();
    return { rollback: true };
  }
  const bytes = fs.readFileSync(exchange);
  const data = backups.decryptBackup(bytes, password);
  if (task === 'archive-interrupt') {
    const now = new Date().toISOString();
    db.createUser({ id: 'prior', role: 'user', email: 'prior@example.invalid', password_hash: 'synthetic',
      disabled: 0, created_at: now, updated_at: now });
    vault.saveSecret('undo', 'prior', { revision: 0 });
    fs.mkdirSync(join(directory, 'attachments'), { recursive: true });
    fs.writeFileSync(join(directory, 'attachments', 'earlier.txt'), 'earlier');
    fs.mkdirSync(join(directory, 'daily-report-media'), { recursive: true });
    fs.writeFileSync(join(directory, 'daily-report-media', 'earlier.png'), 'prior media');
    fs.mkdirSync(join(directory, 'caldav-bridge'), { recursive: true });
    fs.writeFileSync(join(directory, 'caldav-bridge', 'state.json'), JSON.stringify({ generation: 'old' }));
    fs.writeFileSync(join(directory, 'caldav-bridge', 'control.json'), JSON.stringify({ globalEnabled: false, revision: 0 }));
    const baseline = join(root, 'before-undo');
    fs.mkdirSync(baseline, { mode: 0o700 });
    const { acquireDataDirectory } = await load('runtime/data-directory-lock');
    const lease = acquireDataDirectory(directory);
    try {
      for (const name of fs.readdirSync(directory)) {
        if (name !== 'operations') fs.cpSync(join(directory, name), join(baseline, name), { recursive: true, force: false });
      }
      lease.assertHeld();
    } finally { lease.release(); }
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (String(from).includes('.restore-') && to === join(directory, '.orbit-secrets')) {
        fs.writeSync(2, 'interrupted after vault rename\n');
        process.exit(86);
      }
    };
    backups.restoreSystemSnapshot(bytes, confirmation);
    assert.fail('interruption not reached');
  }
  const v1 = task === 'archive-read-v1';
  assert.ok(v1 || task === 'archive-restore');
  assert.equal(data.version, v1 ? 1 : 2);
  if (!v1) {
    // Prior backup history stays local. Seed the same inventory on the fresh target to detect clobbering.
    for (const name of ['backups', 'migration-backups']) {
      const previous = join(root, 'reverse', name);
      if (fs.existsSync(previous)) {
        assert.ok(!fs.existsSync(join(directory, name)));
        fs.cpSync(previous, join(directory, name), { recursive: true, force: false, errorOnExist: true });
      }
    }
    const wrong = Buffer.from(bytes);
    wrong[wrong.length - 1] ^= 1;
    assert.throws(() => backups.restoreSystemSnapshot(wrong, confirmation), /密码错误|损坏|认证失败/);
    const key = process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY;
    process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY = 'synthetic-wrong-key';
    assert.throws(() => backups.restoreSystemSnapshot(bytes, confirmation), /凭据密钥无法验证/);
    process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY = key;
    const malformed = structuredClone(data);
    malformed.manifest.files.pop();
    assert.throws(() => backups.restoreSystemSnapshot(backups.encryptBackup(malformed, password), confirmation), /清单|manifest/);
    assert.equal(db.getUserById('alpha'), undefined);
  }
  backups.restoreSystemSnapshot(bytes, confirmation);
  if (!v1) {
    for (const file of data.manifest.files) {
      if (file.path === 'caldav-bridge/control.json') continue;
      const actual = fs.readFileSync(join(directory, file.path));
      assert.equal(actual.length, file.size, file.path);
      assert.equal(digest(actual), file.sha256, file.path);
    }
    const control = JSON.parse(fs.readFileSync(join(directory, 'caldav-bridge/control.json'), 'utf8'));
    assert.equal(control.enabled, false);
    assert.equal(control.lastError, 'RESTORE_REVIEW_REQUIRED');
  }
  return { restored: data.version, files: data.manifest?.files.length, rejected: v1 ? 0 : 3, sha256: digest(bytes) };
}
