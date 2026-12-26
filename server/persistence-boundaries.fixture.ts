// Invoked by persistence-boundaries.test.ts with an isolated, marked DATA_DIR.
import fs from 'node:fs';
import path from 'node:path';

const root = process.env.DATA_DIR;
if (!root || !fs.existsSync(path.join(root, 'operations', 'synthetic-boundaries'))) throw new Error('Synthetic directory required');
const directory = fs.realpathSync(root);
const [phase, fault] = process.argv.slice(2);
const db = await import('./db.js');
const schedules = await import('./schedule-store.js');
const reminders = await import('./reminder-store.js');
const activity = await import('./activity-store.js');
const persistence = await import('./persistence.js');
const maintenance = await import('./runtime/maintenance.js');
const operations = await import('./operation-service.js');

const owner = 'synthetic-owner';
const op = '10000000-0000-4000-8000-000000000001';
const restoreOp = '10000000-0000-4000-8000-000000000002';
const input = operations.operationDigest?.({ title: 'original' });
const systemOwner = '$system';
const restoreScope = 'system-restore';
const stamp = '2026-01-01T00:00:00.000Z';
const undo = path.join(directory, '.persistence-undo.json');
const witness = path.join(directory, '.persistence-undo.active');
const restore = path.join(directory, '.system-restore.json');
const scheduleFile = path.join(directory, 'schedule.db');
const say = (value: unknown) => console.log('EVIDENCE ' + JSON.stringify(value));
const lookup = (id: string, system = false) => operations.lookupOperation
  ? operations.lookupOperation(system ? systemOwner : owner, system ? restoreScope : 'ai-plan', id)
  : { state: db.getOperationResult(system ? systemOwner : owner, system ? restoreScope : 'ai-plan', id) ? 'committed' : 'missing' };

function change(id: string) {
  schedules.createSchedule({
    id, user_id: owner, calendar_id: 'personal', title: id, type: 'todo', start_time: '2026-01-01T09:00:00',
    all_day: false, category: 'other', priority: 'medium', reminders: [], is_repeated: false,
    is_completed: false, is_high_risk: false,
  });
  activity.createCompletion({ userId: owner, sourceType: 'schedule', sourceId: id });
  return { id };
}

async function initialize() {
  await db.initDb();
  await schedules.initScheduleDb();
  await reminders.initReminderDb();
  await activity.initActivityDb();
}

function installFault() {
  const open = fs.openSync, close = fs.closeSync, write = fs.writeFileSync, sync = fs.fsyncSync;
  const rename = fs.renameSync, unlink = fs.unlinkSync;
  const files = new Map<number, string>();
  let directoryFault = false;
  let triggered = false;
  let originalSchedule: Buffer | undefined;
  let compensating = false;
  const io = (where: string): never => {
    triggered = true;
    console.error('INJECTED ' + where);
    throw Object.assign(new Error('injected ' + where), { code: 'EIO' });
  };
  const crash = (where: string): never => {
    console.error('SIGKILL ' + where);
    process.kill(process.pid, 'SIGKILL');
    throw new Error('SIGKILL did not terminate');
  };
  const temp = (name: string | undefined, target: string) => name?.startsWith(target + '.pending-');
  fs.openSync = ((file, flags, mode) => {
    if (fault === 'journal-create' && !triggered && temp(String(file), undo)) io('journal-create');
    const fd = open(file, flags, mode);
    files.set(fd, String(file));
    return fd;
  }) as typeof fs.openSync;
  fs.closeSync = fd => { files.delete(fd); close(fd); };
  fs.writeFileSync = ((file, bytes, options) => {
    const name = typeof file === 'number' ? files.get(file) : String(file);
    if (fault === 'journal-write-kill' && temp(name, undo)) {
      write(file, Buffer.from(bytes as Uint8Array).subarray(0, 43));
      crash('journal-write');
    }
    if (fault === 'db-write' && temp(name, scheduleFile) && !triggered) io('db-write');
    if ((fault === 'witness-write-kill' || fault === 'short-witness') && temp(name, witness)) {
      write(file, Buffer.from(bytes as Uint8Array).subarray(0, 43));
      if (fault === 'witness-write-kill') crash('witness-write');
      console.error('INJECTED short-witness');
      return;
    }
    if ((fault === 'short-prepared' && temp(name, undo) && !fs.existsSync(undo))
        || (fault === 'short-committed' && temp(name, undo) && fs.existsSync(undo))
        || ((fault === 'short-db' || (fault === 'short-rollback' && compensating)) && temp(name, scheduleFile))) {
      console.error('INJECTED ' + fault);
      write(file, Buffer.from(bytes as Uint8Array).subarray(0, 43));
      return;
    }
    write(file, bytes, options);
  }) as typeof fs.writeFileSync;
  fs.fsyncSync = fd => {
    const name = files.get(fd);
    if (fault === 'journal-fsync' && temp(name, undo) && !triggered) io('journal-file-fsync');
    if (fault === 'witness-fsync' && temp(name, witness) && !triggered) io('witness-file-fsync');
    if (fault === 'db-fsync' && temp(name, scheduleFile) && !triggered) io('database-file-fsync');
    if (directoryFault && name === directory && !triggered) io('directory-fsync');
    sync(fd);
  };
  fs.renameSync = (from, to) => {
    if (String(to) === scheduleFile && temp(String(from), scheduleFile) && fault === 'before-rename-kill') crash('before-database-rename');
    if (fault.startsWith('mismatch-') && to === scheduleFile && !originalSchedule) originalSchedule = fs.readFileSync(scheduleFile);
    if (to === path.join(directory, 'activity.db') && (fault === 'drop-rollback' || fault === 'short-rollback')) {
      compensating = true;
      io('force-rollback');
    }
    rename(from, to);
    if (to === witness && fault === 'witness-directory-fsync') directoryFault = true;
    if (String(to) === scheduleFile && temp(String(from), scheduleFile)) {
      if (fault === 'after-rename-kill') crash('after-database-rename');
      if (fault === 'db-directory-fsync' || fault === 'journal-mismatch') directoryFault = true;
      if (fault === 'missing-kill' || fault === 'missing-during') {
        unlink(undo);
        if (fault === 'missing-kill') crash('lost-undo');
        console.error('INJECTED lost-undo');
      }
      if (fault === 'drop-rollback' || fault === 'replace-prepared') {
        const marker = JSON.parse(fs.readFileSync(undo, 'utf8'));
        if (fault === 'drop-rollback') delete marker.files['schedule.db'];
        else marker.generation = '10000000-0000-4000-8000-000000000099';
        write(undo, JSON.stringify(marker));
        console.error('INJECTED ' + fault);
      }
    }
    const last = (fault === 'before-decision-kill' || fault === 'mismatch-before')
      && String(to).endsWith('.db') && path.basename(String(to)) === Object.keys(JSON.parse(fs.readFileSync(undo, 'utf8')).files).at(-1);
    if ((fault === 'mismatch-before' && last)
        || (fault === 'mismatch-after' && to === undo && JSON.parse(fs.readFileSync(undo, 'utf8')).phase === 'committed')) {
      write(scheduleFile, originalSchedule!);
      console.error('INJECTED ' + fault);
    }
    if (fault === 'before-decision-kill' && last) crash('all-renamed');
    if (String(to) === undo && fault === 'decision-fsync' && JSON.parse(fs.readFileSync(undo, 'utf8')).phase === 'committed') directoryFault = true;
    if (String(to) === scheduleFile && String(from).includes('.schedule.db.restore-') && fault === 'restore-kill') crash('restore-activate');
  };
  fs.unlinkSync = file => {
    if (file === witness && fault === 'witness-unlink' && !triggered) io('witness-unlink');
    if (String(file) === undo && fault === 'journal-unlink' && !triggered) io('undo-unlink');
    if (String(file) === restore && fault === 'restore-unlink' && !triggered) io('restore-unlink');
    if (String(file) === restore && fault === 'restore-unlink-sync-reappears') {
      write(path.join(directory, 'operations', 'observed-restore-marker'), fs.readFileSync(restore));
    }
    unlink(file);
    if (file === witness && fault === 'witness-unlink-sync') directoryFault = true;
    if (String(file) === undo && fault === 'journal-unlink-sync') directoryFault = true;
    if (String(file) === restore && fault.startsWith('restore-unlink-sync')) directoryFault = true;
  };
  return () => {
    fs.openSync = open;
    fs.closeSync = close;
    fs.writeFileSync = write;
    fs.fsyncSync = sync;
    fs.renameSync = rename;
    fs.unlinkSync = unlink;
  };
}

function statusOf(error: unknown) {
  return { result: 'error', ...(error instanceof Error ? { message: error.message } : {}),
    code: (error as { code?: string })?.code, operationId: (error as { operationId?: string })?.operationId };
}

if (phase === 'http' || phase === 'http-recheck') {
  const app = await import('./application.js');
  const { startRuntime } = await import('./runtime/bootstrap.js');
  const runtime = await startRuntime({ ...app, managedStorage: true, loopbackOnly: true });
  const server = await runtime.start();
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== '127.0.0.1') throw new Error('Expected loopback port');
  const authUser = db.getUserById(owner) ?? db.createUser({ id: owner, email: 'owner@example.invalid', password_hash: 'synthetic',
    role: 'admin', disabled: 0, created_at: stamp, updated_at: stamp });
  const token = app.signUserToken(authUser);
  const uri = 'http://127.0.0.1:' + address.port;
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  if (phase === 'http-recheck') {
    const other = db.createUser({ id: 'unrelated', email: 'other@example.invalid', password_hash: 'synthetic',
      role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
    const checkUrl = uri + '/api/operations/ai-import/' + fault;
    const confirmUrl = uri + '/api/ai/imports/' + fault + '/confirm';
    const check = await fetch(checkUrl, { headers });
    const foreign = await fetch(checkUrl, { headers: { Authorization: 'Bearer ' + app.signUserToken(other) } });
    const repeat = await fetch(confirmUrl, { method: 'POST', headers, body: '{}' });
    const conflict = await fetch(confirmUrl, { method: 'POST', headers, body: '{"draft":{"title":"different"}}' });
    say({ lookup: await check.json(), foreign: await foreign.json(), repeat: await repeat.json(),
      conflict: conflict.status, conflictBody: await conflict.json() });
  } else {
    const draft = activity.createAiImport({ userId: owner, sourceType: 'text', draft: {
      title: 'synthetic operation', dueDate: '2026-01-01', kind: 'todo',
    } });
    // Reserve before fault injection so the fault hits the business generation.
    operations.prepareOperation(owner, 'ai-import', draft.id, operations.operationDigest({}));
    const stopFault = installFault();
    const response = await fetch(uri + '/api/ai/imports/' + draft.id + '/confirm', { method: 'POST', headers, body: '{}' });
    stopFault();
    const health = await fetch(uri + '/api/ready');
    const check = await fetch(uri + '/api/operations/ai-import/' + draft.id, { headers });
    const repeated = await fetch(uri + '/api/ai/imports/' + draft.id + '/confirm', { method: 'POST', headers, body: '{}' });
    say({ status: response.status, body: await response.json(), expectedId: draft.id, ready: health.status,
      lookup: check.status, lookupBody: await check.json(), repeated: repeated.status, mode: maintenance.maintenanceStatus().state });
  }
  await runtime.stop();
} else if (phase === 'fault') {
  await maintenance.startManagedStorage(initialize);
  change('existing');
  if (fault.startsWith('restore-')) {
    const backups = await import('./backup-service.js');
    const attachments = path.join(directory, 'attachments');
    fs.mkdirSync(attachments, { recursive: true });
    fs.writeFileSync(path.join(attachments, 'proof.txt'), 'snapshot');
    const archive = await maintenance.withExclusiveStorage(() => fs.readFileSync(backups.createSystemSnapshot(false).path));
    fs.writeFileSync(path.join(attachments, 'proof.txt'), 'live');
    change('live-only');
    await maintenance.enterMaintenance();
    const stopFault = installFault();
    try {
      await maintenance.withExclusiveStorage(() => backups.restoreSystemSnapshot(archive, 'RESTORE AI CALENDAR',
        { id: restoreOp, inputDigest: operations.operationDigest?.('archive') }), 'restore');
      say({ result: 'committed', mode: maintenance.maintenanceStatus().state });
    } catch (error) {
      say({ ...statusOf(error), mode: maintenance.maintenanceStatus().state, writable: maintenance.canWrite() });
    } finally { stopFault(); }
  } else {
    operations.prepareOperation?.(owner, 'ai-plan', op, input);
    const stopFault = installFault();
    try {
      operations.executeOnce(owner, 'ai-plan', op, () => change('business'), input);
      say({ result: 'committed', mode: maintenance.maintenanceStatus().state, writable: maintenance.canWrite() });
    } catch (error) {
      say({ ...statusOf(error), mode: maintenance.maintenanceStatus().state, writable: maintenance.canWrite() });
      if ((error as { code?: string }).code === 'ORBIT_DURABILITY_UNKNOWN') {
        try { operations.executeOnce(owner, 'ai-plan', op, () => change('forbidden-repeat'), input); }
        catch (retryError) { say({ repeated: statusOf(retryError) }); }
      }
    } finally { stopFault(); }
  }
  maintenance.releaseRuntimeDirectory();
} else if (phase === 'recover') {
  try { await maintenance.startManagedStorage(initialize); }
  catch (error) {
    say({ ...statusOf(error), mode: maintenance.maintenanceStatus().state });
    process.exit(72);
  }
  const id = fault.startsWith('restore-') ? restoreOp : op;
  const system = id === restoreOp;
  const initial = lookup(id, system);
  const mode = maintenance.maintenanceStatus().state;
  const schedule = schedules.getSchedule('business');
  const completion = activity.listCompletions(owner, { sourceId: 'business' }).length;
  let repeat, conflict;
  if (mode === 'MAINTENANCE') await maintenance.exitMaintenance();
  if (initial.state === 'committed' && !system) {
    repeat = operations.executeOnce(owner, 'ai-plan', id, () => change('forbidden-repeat'), input);
    try { operations.executeOnce(owner, 'ai-plan', id, () => change('conflicting'), operations.operationDigest?.('different')); }
    catch (error) { conflict = statusOf(error); }
  }
  change('next-write');
  say({ state: initial.state, mode, schedule: !!schedule, completion, repeat, conflict,
    forbidden: !!schedules.getSchedule('forbidden-repeat'), next: !!schedules.getSchedule('next-write') });
  maintenance.releaseRuntimeDirectory();
} else {
  throw new Error('Unknown test phase');
}
