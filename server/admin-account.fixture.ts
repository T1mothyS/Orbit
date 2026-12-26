import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const data = process.env.DATA_DIR;
if (!data || !fs.existsSync(path.join(data, 'operations', 'synthetic-admin-account'))) throw new Error('Synthetic account directory required');
const root = fs.realpathSync(data);
const [phase, action, fault] = process.argv.slice(2);
const { app, signUserToken, initializeServer, runtimeConfig, logServiceStarted, backgroundJobs } = await import('./application.js');
const { startRuntime } = await import('./runtime/bootstrap.js');
const db = await import('./db.js');
const { run } = await import('./database/connection.js');
const schedule = await import('./schedule-store.js');
const { syncReminderTaskToCalendar } = await import('./reminder-calendar-sync.js');
const reminder = await import('./reminder-store.js');
const activity = await import('./activity-store.js');
const vault = await import('./orbit-credential-vault.js');
const runtime = await startRuntime({ app, initializeServer, runtimeConfig, logServiceStarted, backgroundJobs,
  managedStorage: true, loopbackOnly: true });
const server = await runtime.start();
const address = server.address();
if (!address || typeof address === 'string' || address.address !== '127.0.0.1') throw new Error('Loopback port unavailable');

const id = '85000000-0000-4000-8000-000000000001';
const stamp = '2026-12-06T00:00:00.000Z';
const { stdout } = process;
const tell = (value: unknown) => stdout.write('EVIDENCE ' + JSON.stringify(value) + '\n');
const target = 'AccountA';
const protectedUser = 'AccountB';
const admin = 'operator';
const otherAdmin = 'other-operator';
const journal = path.join(root, '.persistence-undo.json');
const url = 'http://127.0.0.1:' + address.port;
const ownAttachment = 'attachments/AccountA/exclusive.pdf';

function write(name: string, value: string) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}

function attachment(userId: string, name: string, storagePath: string) {
  return activity.addAttachment({ userId, completionId: null, importId: null, originalName: name, mimeType: 'application/pdf',
    sizeBytes: 3, sha256: createHash('sha256').update(name).digest('hex'), storagePath }, name);
}

function seed() {
  for (const userId of [admin, otherAdmin, target, protectedUser]) {
    db.createUser({ id: userId, email: userId.toLowerCase() + '@example.invalid', role: userId.includes('operator') ? 'admin' : 'user',
      password_hash: 'synthetic-password-hash', disabled: 0, auth_version: 7, preferred_model: 'test-model',
      created_at: stamp, updated_at: stamp });
  }
  for (const userId of [target, protectedUser]) {
    schedule.createSchedule({ id: userId + '-schedule', user_id: userId, title: 'synthetic plan', calendar_id: 'personal',
      start_time: '2026-12-12T09:00:00', type: 'todo', all_day: false, category: 'other', priority: 'medium',
      is_completed: false, is_repeated: false, is_high_risk: false, reminders: [] });
    const task = reminder.createReminderTask({ userId, name: 'synthetic reminder', type: 'generic', config: {
      templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2026-12-12', advancePolicy: 'calendar' },
      reminderOffsets: [0], reminderTime: '12:00', actionGuide: '', priority: 'high',
    } });
    syncReminderTaskToCalendar(task);
    activity.createCompletion({ userId, sourceType: 'schedule', sourceId: userId + '-schedule' });
    run("INSERT INTO sessions (id,user_id,title,model,created_at,updated_at) VALUES (?,?, 'synthetic','model',?,?)", [userId + '-session', userId, stamp, stamp]);
    run("INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,'user','synthetic',?)", [userId + '-message', userId + '-session', stamp]);
    db.createAiScheduleMessage({ id: userId + '-ai', user_id: userId, role: 'assistant', type: 'text',
      content: 'synthetic AI history', intent: null, plan: null, schedule_items: null, created_at: stamp });
    db.saveOperationResult(userId, 'ai-plan', userId + '-receipt', { success: true });
    run("INSERT INTO daily_report_tokens (id,user_id,token_hash,token_prefix,created_at) VALUES (?,?,?,?,?)",
      [userId + '-token', userId, userId + '-token-hash', 'synthetic', stamp]);
    vault.saveSecret('chatgpt', userId, { synthetic: userId });
  }

  const paths = {
    exclusive: ownAttachment, multi: 'attachments/AccountA/multi.pdf', shared: 'attachments/AccountA/shared.pdf',
    linked: 'attachments/AccountA/linked.pdf', other: 'attachments/AccountB/own.pdf',
  };
  for (const [name, file] of Object.entries(paths)) write(file, 'synthetic ' + name);
  attachment(target, 'excl', paths.exclusive);
  attachment(target, 'multi-one', paths.multi);
  attachment(target, 'multi-two', paths.multi);
  attachment(target, 'shared-a', paths.shared);
  attachment(protectedUser, 'shared-b', 'attachments/AccountB/../AccountA/shared.pdf');
  attachment(target, 'linked-a', paths.linked);
  run("INSERT INTO orbit_profiles(user_id,avatar_id) VALUES (?,'linked-a')", [protectedUser]);
  attachment(protectedUser, 'independent', paths.other);
  attachment(target, 'missing', 'attachments/AccountA/missing.pdf');
  if (fault === 'ownership') {
    write('attachments/AccountB/unindexed.pdf', 'other account unindexed attachment');
    write('attachments/legacy.pdf', 'ambiguous legacy attachment');
    write('attachments/AccountA/legacy/nested.pdf', 'ambiguous nested attachment');
    attachment(target, 'foreign-location', 'attachments/AccountB/unindexed.pdf');
    attachment(target, 'legacy-location', 'attachments/legacy.pdf');
    attachment(target, 'legacy-nested-location', 'attachments/AccountA/legacy/nested.pdf');
    run('INSERT INTO orbit_profiles(user_id,avatar_id) VALUES (?,?)', [target, 'excl']);
    run('UPDATE orbit_profiles SET avatar_id = ? WHERE user_id = ?', ['independent', protectedUser]);
    // A surviving cross-account link is separate from the protected account's own avatar.
    run('INSERT INTO note_item_images(user_id,note_id,image_id,position) VALUES (?,?,?,0)', [protectedUser, 'protected-note', 'linked-a']);
    run('UPDATE users SET disabled = 1, admin_shared_api_enabled = 1 WHERE id = ?', [target]);
  }
  if (fault === 'cleanup-error') attachment(target, 'anomaly', 'attachments/../operations/proof-outside');
  write('operations/proof-outside', 'do not delete');

  const media = ['1'.repeat(64) + '.png', '2'.repeat(64) + '.png'];
  for (const name of media) write('daily-report-media/' + name, 'synthetic media');
  activity.createDailyReport({ userId: target, reportDate: '2026-12-06', contentHash: 'alpha',
    markdown: media.map(name => '![proof](/daily-report-media/' + name + ')').join('\n') });
  activity.createDailyReport({ userId: protectedUser, reportDate: '2026-12-06', contentHash: 'beta',
    markdown: '![proof](/daily-report-media/' + media[1] + ')' });
}

function authentication(userId: string) {
  return { Authorization: 'Bearer ' + signUserToken(db.getUserById(userId)!), 'Content-Type': 'application/json' };
}
const requestMutation = (method = action, targetId = target, confirmEmail = 'accounta@example.invalid', operator = admin) =>
  fetch(url + '/api/admin/users/' + targetId + (method === 'clear' ? '/clear-data' : ''),
    { method: method === 'clear' ? 'POST' : 'DELETE', headers: { ...authentication(operator), 'Idempotency-Key': id },
      body: JSON.stringify({ confirmEmail }) });

function describe(response: Response) {
  return response.text().then(text => {
    let body;
    try { body = JSON.parse(text); } catch { body = null; }
    return { status: response.status, header: response.headers.get('X-Orbit-Operation-Id'), body };
  });
}
function inject() {
  const rename = fs.renameSync, unlink = fs.unlinkSync, sync = fs.fsyncSync, open = fs.openSync, close = fs.closeSync;
  let failed = false, unknown = false;
  const fds = new Map<number, string>();
  const crash = (point: string) => { console.error('SIGKILL ' + point); process.kill(process.pid, 'SIGKILL'); };
  fs.renameSync = (source, dest) => {
    if (!failed && ((fault === 'second' && String(dest) === path.join(root, 'reminder.db'))
      || (fault === 'third' && String(dest) === path.join(root, 'activity.db')))) {
      failed = true;
      console.error('INJECTED ' + fault + ' database');
      throw Object.assign(new Error('fixture database write failure'), { code: 'EIO' });
    }
    rename(source, dest);
    if (fault === 'pre-commit' && String(dest) === path.join(root, 'activity.db')) crash('activity published before business decision');
    if (fault === 'unknown' && String(dest) === journal) {
      const decision = JSON.parse(fs.readFileSync(journal, 'utf8'));
      if (decision.phase === 'committed' && decision.files?.['schedule.db']) unknown = true;
    }
  };
  fs.unlinkSync = filename => {
    let businessCommitted = false;
    if (fault === 'after-commit' && String(filename) === journal) {
      const decision = JSON.parse(fs.readFileSync(journal, 'utf8'));
      businessCommitted = decision.phase === 'committed' && !!decision.files?.['schedule.db'];
    }
    const userCredential = '.orbit-secrets/' + createHash('sha256').update('chatgpt\0' + target).digest('hex') + '.enc';
    if (fault === 'cleanup-error' && [ownAttachment, userCredential].some(file => String(filename) === path.join(root, file))) {
      console.error('INJECTED EACCES attachment');
      throw Object.assign(new Error('fixture file permission'), { code: 'EACCES' });
    }
    unlink(filename);
    if (businessCommitted) crash('committed before response');
    if (fault === 'cleanup-kill' && String(filename) === path.join(root, ownAttachment)) crash('cleanup before progress');
  };
  fs.openSync = ((file, flags, mode) => {
    const fd = open(file, flags, mode);
    fds.set(fd, String(file));
    return fd;
  }) as typeof fs.openSync;
  fs.closeSync = fd => { fds.delete(fd); close(fd); };
  fs.fsyncSync = fd => {
    if (unknown && !failed && fds.get(fd) === root) {
      failed = true;
      console.error('INJECTED directory fsync after commit rename');
      throw Object.assign(new Error('fixture directory fsync'), { code: 'EIO' });
    }
    sync(fd);
  };
  return () => { fs.renameSync = rename; fs.unlinkSync = unlink; fs.fsyncSync = sync; fs.openSync = open; fs.closeSync = close; };
}

try {
  if (phase === 'seed') {
    seed();
    tell({ seeded: true });
  } else if (phase === 'run' || phase === 'run-existing') {
    if (phase === 'run') seed();
    if (fault === 'validation') {
      const secret = process.env.BACKUP_ENCRYPTION_KEY;
      delete process.env.BACKUP_ENCRYPTION_KEY;
      const noBackup = await describe(await requestMutation());
      process.env.BACKUP_ENCRYPTION_KEY = secret;
      const results = [
        await describe(await requestMutation(action, admin, 'operator@example.invalid')),
        await describe(await requestMutation(action, otherAdmin, 'other-operator@example.invalid')),
        await describe(await requestMutation(action, target, 'wrong@example.invalid')),
        await describe(await requestMutation(action, target, 'accounta@example.invalid', protectedUser)),
      ];
      tell({ results, noBackup });
    } else {
      const restore = inject();
      const response = await requestMutation();
      restore();
      const ready = await fetch(url + '/api/ready');
      const credentialAccessible = ready.ok ? !!vault.loadSecret('chatgpt', target) : undefined;
      tell({ mutation: await describe(response), ready: ready.status, credentialAccessible });
    }
  } else {
    const status = () => fetch(url + '/api/admin/account-operations/' + id, { headers: authentication(admin) }).then(describe);
    const before = await status();
    const beforeCredential = !!vault.loadSecret('chatgpt', target);
    const foreign = await fetch(url + '/api/admin/account-operations/' + id, { headers: authentication(otherAdmin) }).then(describe);
    let resume, repeat, conflict;
    if (phase === 'retry-uncommitted') {
      conflict = await requestMutation(action === 'clear' ? 'delete' : 'clear').then(describe);
      repeat = await requestMutation().then(describe);
    }
    if (phase === 'verify' && before.body?.state === 'committed') {
      if (before.body.cleanup?.pending) {
        if (fault === 'cleanup-error' && action === 'clear') {
          // Reconfiguring an account after commit must protect the new credential.
          vault.saveSecret('chatgpt', target, { synthetic: 'replacement' });
        }
        resume = await fetch(url + '/api/admin/account-operations/' + id + '/cleanup', {
          method: 'POST', headers: authentication(admin), body: '{}',
        }).then(describe);
      }
      repeat = await requestMutation().then(describe);
      conflict = await requestMutation(action === 'clear' ? 'delete' : 'clear').then(describe);
    }
    tell({ before, foreign, resume, repeat, conflict, beforeCredential,
      credentialAccessible: !!vault.loadSecret('chatgpt', target) });
  }
} finally { await runtime.stop(); }
