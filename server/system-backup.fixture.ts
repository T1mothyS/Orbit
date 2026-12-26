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
} else if (mode.startsWith('safety-')) {
  const bytes = fs.readFileSync(path.join(exchange, filename));
  const year = mode.startsWith('safety-future') ? '2099' : '2000';
  const names = Array.from({ length: 7 }, (_, i) => 'system-' + year + '-01-01T00-00-00-00' + i +
    'Z-00000000-0000-4000-8000-000000000001.aicalendar-backup');
  fs.mkdirSync(path.join(root, 'backups'), { recursive: true });
  for (const name of names) fs.writeFileSync(path.join(root, 'backups', name), bytes);
  write('attachments/kept.txt', 'current');
  const snapshotPaths = () => backups.listSystemSnapshots().map(row => row.filename).sort();
  if (mode === 'safety-post-decision' || mode === 'safety-rotation-error') {
    const unlink = fs.unlinkSync;
    let triggered = false;
    fs.unlinkSync = file => {
      if (mode === 'safety-post-decision' && file === path.join(root, '.system-restore.json')) {
        assert.equal(JSON.parse(read('.system-restore.json')).phase, 'committed');
        const added = snapshotPaths().filter(name => !names.includes(name));
        assert.equal(added.length, 1);
        const target = path.join(root, 'backups', added[0]);
        const damaged = fs.readFileSync(target);
        damaged[damaged.length - 1] ^= 1;
        fs.writeFileSync(target, damaged);
        triggered = true;
      } else if (mode === 'safety-rotation-error' && file === path.join(root, 'backups', names[0])) {
        triggered = true;
        throw new Error('fixture cannot rotate');
      }
      unlink(file);
    };
    try { backups.restoreSystemSnapshot(bytes, confirmation); }
    finally { fs.unlinkSync = unlink; }
    assert.ok(triggered);
    assert.ok(!fs.existsSync(path.join(root, '.system-restore.json')));
    for (const name of names) assert.deepEqual(backups.readSystemSnapshot(name), bytes);
  } else if (mode === 'safety-future-restore') {
    backups.restoreSystemSnapshot(bytes, confirmation);
    const added = snapshotPaths().filter(name => !names.includes(name));
    assert.equal(added.length, 1);
    assert.equal(snapshotPaths().length, 7);
    fs.writeFileSync(path.join(exchange, 'previous'), added[0]);
  } else if (mode === 'safety-future') {
    const snapshot = backups.createSystemSnapshot(false);
    assert.ok(fs.existsSync(snapshot.path));
    assert.deepEqual(snapshotPaths(), [snapshot.filename, ...names.slice(1)].sort());
    const saved = backups.decryptBackup<any>(fs.readFileSync(snapshot.path), password);
    assert.equal(Buffer.from(saved.files[0].base64, 'base64').toString(), 'current');
  } else {
    const rename = fs.renameSync, save = fs.writeFileSync, sync = fs.fsyncSync;
    const { DurabilityUnknown, assertPersistenceReady } = await import('./persistence.js');
    let published: string | undefined;
    let triggered = false;
    try {
      fs.writeFileSync = (file, data, options) => {
        if (mode === 'safety-temporary' && typeof file === 'number' && Buffer.isBuffer(data)
            && data.subarray(0, 8).toString() === 'AICALBK1') {
          triggered = true;
          save(file, data.subarray(0, 31), options);
        } else save(file, data, options);
      };
      fs.renameSync = (from, to) => {
        if (mode === 'safety-quarantine' && String(to).includes('.unverified-')) throw new Error('fixture EIO');
        if (mode === 'safety-unmarked' && String(to).includes('.unverified')) throw new Error('fixture EIO');
        rename(from, to);
        if (String(to).endsWith('.aicalendar-backup')) published = String(to);
        const damage = mode === 'safety-late' ? String(from).includes('.attachments.restore-')
          && String(to) === path.join(root, 'attachments') : String(to) === published;
        if (!triggered && damage && published) {
          triggered = true;
          const original = fs.readFileSync(published);
          original[original.length - 1] ^= 1;
          fs.writeFileSync(published, mode === 'safety-empty' ? '' : original);
          if (mode === 'safety-directory-sync' && process.platform === 'win32') {
            // On Windows directory fsync is unavailable. Inject the same unknown publication outcome.
            throw new DurabilityUnknown(new Error('fixture directory EIO'));
          }
        }
      };
      fs.fsyncSync = (fd) => {
        if (mode === 'safety-directory-sync' && triggered) throw new Error('fixture directory EIO');
        sync(fd);
      };
      if (mode === 'safety-directory-sync' || mode === 'safety-unmarked' || mode === 'safety-quarantine') {
        assert.throws(() => backups.restoreSystemSnapshot(bytes, confirmation), DurabilityUnknown);
        assert.throws(assertPersistenceReady, DurabilityUnknown);
      } else assert.throws(() => backups.restoreSystemSnapshot(bytes, confirmation), /系统备份.*核对/);
    } finally { fs.renameSync = rename; fs.writeFileSync = save; fs.fsyncSync = sync; }
    assert.ok(triggered);
    if (mode === 'safety-directory-sync' || mode === 'safety-unmarked') {
      assert.ok(published && fs.existsSync(published));
      fs.writeFileSync(path.join(exchange, 'unverified'), path.basename(published));
    } else if (mode === 'safety-quarantine') {
      assert.ok(published && fs.existsSync(published));
      assert.ok(fs.existsSync(published + '.unverified'));
      assert.deepEqual(snapshotPaths(), names);
      assert.throws(() => backups.readSystemSnapshot(path.basename(published!)), /不存在/);
    } else {
      if (mode === 'safety-temporary') {
        assert.equal(published, undefined);
        assert.deepEqual(fs.readdirSync(path.join(root, 'backups')).sort(), names);
      } else {
        assert.ok(published && !fs.existsSync(published));
        const rejected = fs.readdirSync(path.join(root, 'backups')).filter(name => name.includes('.unverified-'));
        assert.equal(rejected.length, 1);
        assert.throws(() => backups.readSystemSnapshot(rejected[0]), /不存在/);
      }
      assert.equal(db.getUserById(userId), undefined);
      assert.deepEqual(snapshotPaths(), names);
    }
    assert.ok(!fs.existsSync(path.join(root, '.system-restore.json')));
    assert.equal(read('attachments/kept.txt'), 'current');
    for (const name of names) assert.deepEqual(backups.readSystemSnapshot(name), bytes);
  }
} else if (mode === 'check-prior-copies') {
  assert.ok(db.getUserById(userId));
  assert.equal(read('attachments/fixture/proof.txt'), 'attachment bytes');
  const previous = fs.readdirSync(root).filter(name => name.startsWith('.attachments.pre-restore-'));
  assert.equal(previous.length, 1);
  assert.equal(read(path.join(previous[0], 'kept.txt')), 'current');
  const generation = previous[0].slice('.attachments.pre-restore-'.length);
  for (const store of ['chat', 'schedule', 'reminder', 'activity']) {
    assert.ok(fs.statSync(path.join(root, '.' + store + '.db.pre-restore-' + generation)).size > 0);
  }
} else if (mode === 'next-rotation') {
  const name = fs.readFileSync(path.join(exchange, 'previous'), 'utf8');
  const saved = backups.readSystemSnapshot(name);
  for (let index = 0; index < 6; index++) {
    const added = backups.createSystemSnapshot(false);
    assert.ok(fs.existsSync(added.path));
    assert.equal(backups.listSystemSnapshots().length, 7);
    assert.deepEqual(backups.readSystemSnapshot(name), saved);
  }
  const previous = backups.decryptBackup<any>(saved, password);
  assert.equal(Buffer.from(previous.files[0].base64, 'base64').toString(), 'current');
  backups.createSystemSnapshot(false);
  assert.equal(backups.listSystemSnapshots().length, 7);
  assert.throws(() => backups.readSystemSnapshot(name), /不存在/);
} else if (mode === 'check-unmarked') {
  const name = fs.readFileSync(path.join(exchange, 'unverified'), 'utf8');
  assert.ok(fs.existsSync(path.join(root, 'backups', name)));
  assert.equal(backups.listSystemSnapshots().length, 7);
  assert.throws(() => backups.readSystemSnapshot(name), /不存在/);
} else if (mode === 'check-quarantine') {
  const names = fs.readdirSync(path.join(root, 'backups'));
  const marker = names.filter(name => name.endsWith('.unverified'));
  assert.equal(marker.length, 1);
  const name = marker[0].slice(0, -'.unverified'.length);
  assert.equal(backups.listSystemSnapshots().length, 7);
  assert.throws(() => backups.readSystemSnapshot(name), /不存在/);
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
