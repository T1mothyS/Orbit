// Run only against the synthetic, isolated data directories created by system-backup.test.ts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = process.env.DATA_DIR;
const mode = process.argv[2];
const exchange = process.argv[3];
if (!root || !exchange || path.dirname(root) !== path.dirname(exchange)
  || !fs.existsSync(path.join(path.dirname(root), '.synthetic-backup-test'))) {
  throw new Error('Synthetic fixture directory required');
}
const password = process.env.BACKUP_ENCRYPTION_KEY!;
const db = await import('./db.js');
const schedules = await import('./schedule-store.js');
const reminders = await import('./reminder-store.js');
const activity = await import('./activity-store.js');
const vault = await import('./orbit-credential-vault.js');
const backups = await import('./backup-service.js');
const mail = await import('./user-mail-service.js');
const userId = 'synthetic-restore-owner';
const sealedValue = 'synthetic-vault-credential-content';
const workBuddyKey = 'synthetic-workbuddy-credential-content';
const filename = 'archives.aicalendar-backup';
const confirmation = 'RESTORE AI CALENDAR';
const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
const write = (name: string, value: string) => {
  const target = path.join(root, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, value);
};

await db.initDb();
await schedules.initScheduleDb();
await reminders.initReminderDb();
await activity.initActivityDb();

if (mode === 'source' || mode === 'raw-source') {
  const now = new Date().toISOString();
  db.createUser({ id: userId, email: 'snapshot@example.invalid', password_hash: 'fixture-hash',
    role: 'user', disabled: 0, created_at: now, updated_at: now });
  db.upsertUserApiKey({ id: 'synthetic-key', user_id: userId, api_key: workBuddyKey,
    base_url: null, created_at: now, updated_at: now });
  mail.saveUserMailAccount(userId, { username: 'fixture@example.invalid', authCode: 'synthetic-mail-auth-code', enabled: false });
  schedules.createSchedule({ id: 'snapshot-todo', user_id: userId, title: 'from schedule.db', calendar_id: 'personal',
    type: 'todo', start_time: '2026-09-15T09:00:00', all_day: false, category: 'other', priority: 'medium',
    is_completed: false, is_repeated: false, reminders: [], is_high_risk: false });
  reminders.createReminderTask({ userId, type: 'generic', name: 'from reminder.db', config: {
    templateKey: 'vehicle_inspection', rule: { frequency: 'yearly', anchorDate: '2027-04-18', month: 4, dayOfMonth: 18,
      interval: 1, advancePolicy: 'calendar' }, reminderOffsets: [7], reminderTime: '09:00', actionGuide: 'fixture', priority: 'medium',
  } });
  activity.createCompletion({ userId, sourceType: 'schedule', sourceId: 'snapshot-todo', note: 'from activity.db' });
  write('attachments/fixture/proof.txt', 'attachment bytes');
  write('daily-report-media/proof.png', 'report media bytes');
  write('caldav-bridge/state.json', JSON.stringify({ version: 2, binding: 'from backup', entries: {} }));
  write('caldav-bridge/control.json', JSON.stringify({ version: 1, enabled: true, failures: 0 }));
  write('caldav-bridge/migration-123.json', '{}');
  vault.saveSecret('synthetic', userId, sealedValue);
  fs.mkdirSync(exchange);

  const snapshot = backups.createSystemSnapshot(false);
  assert.equal(snapshot.ossStatus, 'disabled');
  assert.match(snapshot.filename, /\.aicalendar-backup$/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(snapshot.path).mode & 0o777, 0o600);
  const bytes = fs.readFileSync(snapshot.path);
  fs.writeFileSync(path.join(exchange, filename), bytes);
  const archive = backups.decryptBackup<any>(bytes, password);
  assert.equal(archive.version, 2);
  assert.equal(archive.manifest.backupKey.id, 'synthetic-enclosure');
  assert.equal(archive.manifest.backupKey.version, 'fixture-17');
  assert.equal(archive.manifest.vaultKey.id, 'synthetic-vault');
  assert.equal(archive.manifest.vaultKey.version, 'fixture-29');
  assert.equal(archive.manifest.vaultKey.mode, mode === 'raw-source' ? 'raw-base64' : 'text-sha256');
  assert.equal(archive.manifest.requiresLocalMailKey, true);
  const vaultPath = '.orbit-secrets/' + createHash('sha256').update('synthetic\0' + userId).digest('hex') + '.enc';
  assert.deepEqual(archive.manifest.files.map((item: { path: string }) => item.path), [
    vaultPath, 'activity.db', 'attachments/fixture/proof.txt', 'caldav-bridge/control.json', 'caldav-bridge/migration-123.json',
    'caldav-bridge/state.json', 'chat.db', 'daily-report-media/proof.png', 'reminder.db', 'schedule.db',
  ]);
  assert.equal(archive.vaultFiles[0].base64, fs.readFileSync(path.join(root, vaultPath)).toString('base64'));
  assert.equal(archive.manifest.files.find((item: { path: string }) => item.path === vaultPath).sha256,
    createHash('sha256').update(fs.readFileSync(path.join(root, vaultPath))).digest('hex'));
  const serialized = JSON.stringify(archive);
  assert(!serialized.includes(password) && !serialized.includes(sealedValue));
  assert(!Buffer.from(archive.databases['chat.db'], 'base64').includes(workBuddyKey));
  assert(!Buffer.from(archive.databases['chat.db'], 'base64').includes('synthetic-mail-auth-code'));
  if (mode === 'raw-source') {
    const raw = fs.readFileSync(path.join(root, '.orbit-secrets/key')).toString('base64');
    assert(!serialized.includes(raw) && !serialized.includes('.orbit-secrets/key'));
  } else {
    const configured = process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY!;
    assert(!serialized.includes(configured));
    write('unclassified-business.bin', 'source inventory must reject');
    assert.throws(() => backups.createSystemSnapshot(false), /未归类/);
    fs.unlinkSync(path.join(root, 'unclassified-business.bin'));
    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(root, '.orbit-secrets'), path.join(root, 'attachments', 'link'));
      assert.throws(() => backups.createSystemSnapshot(false), /符号链接/);
      fs.unlinkSync(path.join(root, 'attachments', 'link'));
    }
    process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY = password;
    assert.throws(() => backups.createSystemSnapshot(false), /独立密钥/);
    process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY = configured;
    assert.deepEqual(backups.listSystemSnapshots().map(item => item.filename), [snapshot.filename]);

    const rename = fs.renameSync;
    try {
      fs.renameSync = (from, to) => {
        if (String(to).endsWith('.aicalendar-backup')) throw new Error('synthetic atomic publish failure');
        rename(from, to);
      };
      assert.throws(() => backups.createSystemSnapshot(false), /synthetic atomic publish failure/);
    } finally {
      fs.renameSync = rename;
    }
    assert.deepEqual(fs.readdirSync(path.join(root, 'backups')), [snapshot.filename]);

    // Re-encrypt incomplete fixtures to exercise manifest validation after envelope authentication.
    for (const [type, mutate] of [
      ['missing-vault', (copy: any) => { copy.vaultFiles = []; }],
      ['missing-media', (copy: any) => { copy.dailyReportMedia = []; }],
      ['missing-caldav', (copy: any) => { delete copy.caldavBridge['state.json']; }],
      ['changed-asset', (copy: any) => { copy.files[0].base64 = Buffer.from('other bytes').toString('base64'); }],
      ['missing-manifest', (copy: any) => { delete copy.manifest; }],
    ] as const) {
      const copy = structuredClone(archive);
      mutate(copy);
      fs.writeFileSync(path.join(exchange, type), backups.encryptBackup(copy, password));
    }
  }
} else if (mode === 'check-restored') {
  assert.equal(db.getUserById(userId)?.email, 'snapshot@example.invalid');
  assert.equal(db.getUserApiKey(userId)?.api_key, workBuddyKey);
  assert.equal(db.getUserMailAccount(userId)?.enabled, 0);
  assert.equal(schedules.getSchedule('snapshot-todo')?.title, 'from schedule.db');
  assert.equal(reminders.exportUserReminderData(userId).tasks[0]?.name, 'from reminder.db');
  assert.equal(activity.listCompletions(userId)[0]?.note, 'from activity.db');
  assert.equal(read('attachments/fixture/proof.txt'), 'attachment bytes');
  assert.equal(read('daily-report-media/proof.png'), 'report media bytes');
  assert.equal(JSON.parse(read('caldav-bridge/state.json')).binding, 'from backup');
  assert.equal(JSON.parse(read('caldav-bridge/control.json')).enabled, false);
  assert.equal(read('caldav-bridge/migration-123.json'), '{}');
  assert.equal(vault.loadSecret('synthetic', userId), sealedValue);
  assert(!fs.existsSync(path.join(root, '.orbit-secrets/key')));
} else if (mode === 'restore') {
  assert(!db.getUserById(userId));
  assert(!fs.existsSync(path.join(root, '.orbit-secrets')));
  backups.restoreSystemSnapshot(fs.readFileSync(path.join(exchange, filename)), confirmation);
  assert(!fs.existsSync(path.join(root, '.system-restore.json')));
} else if (mode === 'reject') {
  const original = fs.readFileSync(path.join(exchange, filename));
  const configuredVault = process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY!;
  write('caldav-bridge/control.json', JSON.stringify({ version: 1, enabled: true, failures: 0 }));
  write('attachments/current.txt', 'target data');
  vault.saveSecret('synthetic', userId, 'target credential');
  const before = fs.readFileSync(path.join(root, 'chat.db'));
  delete process.env.BACKUP_ENCRYPTION_KEY;
  assert.throws(() => backups.restoreSystemSnapshot(original, confirmation), /提供 BACKUP_ENCRYPTION_KEY/);
  process.env.BACKUP_ENCRYPTION_KEY = 'synthetic-wrong-backup';
  assert.throws(() => backups.restoreSystemSnapshot(original, confirmation), /密码错误/);
  process.env.BACKUP_ENCRYPTION_KEY = password;
  delete process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY;
  assert.throws(() => backups.restoreSystemSnapshot(original, confirmation), /提供 ORBIT_CREDENTIALS_ENCRYPTION_KEY/);
  process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY = 'synthetic-wrong-credential-key';
  assert.throws(() => backups.restoreSystemSnapshot(original, confirmation), /凭据密钥无法验证/);
  process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY = configuredVault;
  const mailKey = process.env.MAIL_CREDENTIALS_ENCRYPTION_KEY;
  delete process.env.MAIL_CREDENTIALS_ENCRYPTION_KEY;
  assert.throws(() => backups.restoreSystemSnapshot(original, confirmation), /提供 MAIL_CREDENTIALS_ENCRYPTION_KEY/);
  process.env.MAIL_CREDENTIALS_ENCRYPTION_KEY = mailKey!;
  for (const kind of ['missing-vault', 'missing-media', 'missing-caldav', 'changed-asset', 'missing-manifest']) {
    assert.throws(() => backups.restoreSystemSnapshot(fs.readFileSync(path.join(exchange, kind)), confirmation), /清单|manifest/, kind);
  }
  assert.deepEqual(fs.readFileSync(path.join(root, 'chat.db')), before);
  assert.equal(read('attachments/current.txt'), 'target data');
  assert.equal(JSON.parse(read('caldav-bridge/control.json')).enabled, true);
  assert.equal(vault.loadSecret('synthetic', userId), 'target credential');
  assert(!fs.existsSync(path.join(root, '.system-restore.json')));
  assert(!fs.existsSync(path.join(root, 'backups')));
} else if (mode.startsWith('fault-')) {
  const { operationDigest } = await import('./operation-service.js');
  const { assertPersistenceReady, DurabilityUnknown } = await import('./persistence.js');
  const [_, fault, version] = mode.split('-');
  const bytes = fs.readFileSync(path.join(exchange, filename));
  const { manifest, vaultFiles, ...prior } = backups.decryptBackup<any>(bytes, password);
  delete prior.caldavBridge['migration-123.json'];
  const archive = version === '1' ? backups.encryptBackup({ ...prior, version: 1 }, password) : bytes;
  const operation = { id: '83060624-21ad-49c3-83b8-9c86930318d6', inputDigest: operationDigest({ version }) };
  const restore = () => backups.restoreSystemSnapshot(archive, confirmation, operation);
  const proof = 'attachments/fixture/proof.txt';
  write(proof, 'before');
  const otherAttempt = '.attachments.restore-' + operation.id + '/readonly.txt';
  write(otherAttempt, 'earlier attempt');
  const rename = fs.renameSync, save = fs.writeFileSync;
  let triggered = false;
  let journal: any;
  fs.writeFileSync = (file, data, options) => {
    if (fault === 'staging' && String(file).includes('.attachments.restore-') && path.basename(String(file)) === 'proof.txt') {
      triggered = true;
      save(file, 'short', options);
    } else save(file, data, options);
  };
  fs.renameSync = (from, to) => {
    if (fault === 'unknown' && !triggered && String(from).includes('.chat.db.restore-') && to === path.join(root, 'chat.db')) {
      triggered = true;
      journal = JSON.parse(read('.system-restore.json'));
      const chat = journal.entries.find((e: { target: string }) => e.target === 'chat.db');
      save(path.join(root, chat.previous), 'untrusted old image');
      throw new Error('interrupted switch');
    }
    if (!triggered && String(from).includes('.attachments.restore-') && to === path.join(root, 'attachments')) {
      journal = JSON.parse(read('.system-restore.json'));
      triggered = true;
      if (fault === 'missing') {
        fs.unlinkSync(path.join(root, '.system-restore.json'));
        throw new Error('fixture lost the decision');
      }
      if (fault === 'retry') throw new Error('fixture rename interrupted');
      rename(from, to);
      if (fault === 'switch') save(path.join(root, proof), 'corrupt');
      return;
    }
    rename(from, to);
  };
  try {
    if (fault === 'staging') assert.throws(restore, /暂存.*不一致/);
    else if (['switch', 'unknown', 'missing'].includes(fault)) {
      assert.throws(restore, error => error instanceof DurabilityUnknown && error.operationId === operation.id);
    }
    else assert.throws(restore, /fixture rename interrupted/);
    assert.ok(triggered);
  } finally {
    fs.writeFileSync = save;
    fs.renameSync = rename;
  }
  if (['switch', 'unknown', 'missing'].includes(fault)) {
    assert.deepEqual(JSON.parse(read(fault === 'missing' ? '.system-restore.conflict.json' : '.system-restore.json')), journal);
    assert.equal(journal.phase, 'prepared');
    assert.throws(assertPersistenceReady, DurabilityUnknown);
    if (fault === 'unknown') {
      for (const entry of journal.entries) {
        assert.ok(fs.existsSync(path.join(root, '.' + entry.target + '.restore-' + journal.generation)));
      }
    }
  } else {
    assert.ok(!fs.existsSync(path.join(root, '.system-restore.json')));
    assert.equal(read(proof), 'before');
  }
  if (fault === 'retry') {
    restore();
    assert.equal(read(proof), 'attachment bytes');
    assert.ok(!fs.existsSync(path.join(root, '.system-restore.json')));
  }
  if (journal) {
    const saved = journal.entries.find((e: { target: string }) => e.target === 'attachments');
    assert.equal(read(path.join(saved.previous, 'fixture/proof.txt')), 'before');
    assert.equal(journal.operationId, operation.id);
    assert.notEqual(journal.generation, operation.id);
    assert.ok(saved.previous.endsWith(journal.generation));
  }
  assert.equal(read(otherAttempt), 'earlier attempt');
} else {
  throw new Error('Unknown synthetic backup test mode');
}
