// Executed only by persistence-crash.test.ts in a marked temporary directory.
import fs from 'node:fs';
import path from 'node:path';
const root = process.env.DATA_DIR;
if (!root || !fs.existsSync(path.join(root, 'operations', '.synthetic-crash-test'))) throw new Error('Synthetic fixture directory required');
const db = await import('./db.js');
const schedule = await import('./schedule-store.js');
const reminder = await import('./reminder-store.js');
const activity = await import('./activity-store.js');
const persistence = await import('./persistence.js');
await db.initDb(); await schedule.initScheduleDb(); await reminder.initReminderDb(); await activity.initActivityDb();
const names = ['chat.db', 'schedule.db', 'reminder.db', 'activity.db'];
const make = (id: string) => schedule.createSchedule({ id, user_id: 'synthetic', title: id, calendar_id: 'personal', type: 'todo', start_time: '2026-09-15T09:00:00', all_day: false, category: 'other', priority: 'medium', is_completed: false, is_repeated: false, reminders: [], is_high_risk: false });
const rename = fs.renameSync;
if (process.argv[2] === 'transaction') {
  fs.writeFileSync(path.join(root, 'operations', 'expected.json'), JSON.stringify(Object.fromEntries(names.map(name => [name, fs.readFileSync(path.join(root, name)).toString('base64')]))));
  fs.renameSync = ((from, to) => { rename(from, to); if (String(to) === path.join(root, 'schedule.db')) process.exit(86); }) as typeof fs.renameSync;
  persistence.withPersistenceTransaction(() => { make('interrupted'); activity.createCompletion({ userId: 'synthetic', sourceType: 'schedule', sourceId: 'interrupted' }); });
} else {
  process.env.BACKUP_ENCRYPTION_KEY = 'synthetic-crash-password';
  process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY = 'synthetic-crash-vault-key';
  process.env.MAINTENANCE_MODE = 'true';
  const backups = await import('./backup-service.js');
  const vault = await import('./orbit-credential-vault.js');
  const attachments = path.join(root, 'attachments'); fs.mkdirSync(attachments, { recursive: true });
  fs.writeFileSync(path.join(attachments, 'proof.txt'), 'snapshot');
  const bridgeRoot = path.join(root, 'caldav-bridge');
  if (process.argv[2] !== 'system-restore') {
    fs.mkdirSync(bridgeRoot); fs.writeFileSync(path.join(bridgeRoot, 'state.json'), JSON.stringify({ version: 2, binding: 'snapshot', entries: {} }));
  }
  vault.saveSecret('synthetic', 'owner', 'snapshot');
  const snapshot = backups.createSystemSnapshot(false);
  let encrypted: Buffer = fs.readFileSync(snapshot.path);
  // system-restore exercises old snapshots with no bridge field; they preserve existing ownership.
  if (process.argv[2] === 'system-restore') {
    const { format, databases, files, dailyReportMedia, exportedAt } = backups.decryptBackup<Record<string, unknown>>(encrypted, process.env.BACKUP_ENCRYPTION_KEY);
    encrypted = backups.encryptBackup({ version: 1, format, databases, files, dailyReportMedia, exportedAt }, process.env.BACKUP_ENCRYPTION_KEY);
  }
  fs.mkdirSync(bridgeRoot, { recursive: true });
  fs.writeFileSync(path.join(bridgeRoot, 'state.json'), JSON.stringify({ version: 2, binding: 'preserve-current', entries: {} }));
  fs.writeFileSync(path.join(bridgeRoot, 'control.json'), JSON.stringify({ version: 1, enabled: true, failures: 0 }));
  make('preserve-before-restore');
  vault.saveSecret('synthetic', 'owner', 'preserve current credential');
  const vaultDirectory = path.join(root, '.orbit-secrets');
  fs.writeFileSync(path.join(root, 'operations', 'expected-vault'), fs.readFileSync(path.join(vaultDirectory, fs.readdirSync(vaultDirectory)[0])));
  fs.writeFileSync(path.join(attachments, 'proof.txt'), 'preserve current file');
  fs.writeFileSync(path.join(root, 'operations', 'expected.json'), JSON.stringify(Object.fromEntries(names.map(name => [name, fs.readFileSync(path.join(root, name)).toString('base64')]))));
  const stopAfter = process.argv[2] === 'caldav-restore' ? 'caldav-bridge' : process.argv[2] === 'vault-restore' ? '.orbit-secrets' : 'schedule.db';
  fs.renameSync = ((from, to) => { rename(from, to); if (String(from).includes('.restore-') && String(to) === path.join(root, stopAfter)) process.exit(86); }) as typeof fs.renameSync;
  backups.restoreSystemSnapshot(encrypted, 'RESTORE AI CALENDAR');
}
throw new Error('Crash point was not reached');
