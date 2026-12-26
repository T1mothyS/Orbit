import { AsyncLocalStorage } from 'node:async_hooks';
import { assertTransactionScope, transactionScopeOpen } from './synchronous-transaction.js';
import fs from 'node:fs';
import path from 'node:path';
import { acquireDataDirectory, runtimeDataDirectory } from './data-directory-lock.js';

type State = 'NORMAL' | 'ENTERING_MAINTENANCE' | 'MAINTENANCE' | 'RECOVERING' | 'RESUMING' | 'FAILED_SAFE';
type Permit = { kind: 'writer' | 'exclusive'; refs: number; done: Promise<void>; release(): void };

export class MaintenanceError extends Error {
  readonly status = 503;
  readonly code = 'ORBIT_MAINTENANCE';
  constructor(message = 'Orbit 正在维护，请稍后重试') { super(message); }
}

const context = new AsyncLocalStorage<Permit>();
const writers = new Set<Permit>();
let state: State = 'NORMAL';
let failure: string | undefined;
let restartRequired = false;
let lease: ReturnType<typeof acquireDataDirectory> | undefined;
let transition: Promise<unknown> | undefined;
let shutdown = false;
let drainTimeoutMs = 310_000;
let pause: () => Promise<void> = async () => {};
let resumeScheduling: () => void = () => {};
let verify: () => void = () => {};
let resumeQueue: () => void = () => {};
let restartRuntime: () => void = () => {};

export function setRuntimeRestart(handler: () => void) { restartRuntime = handler; }
export function requestRuntimeRestart() { restartRuntime(); }

export function maintenanceStatus() {
  return { state, activeWriters: writers.size, restartRequired, ...(failure ? { failure } : {}) };
}

export function coordinateMaintenance(hooks: {
  pause?: () => Promise<void>; resumeScheduling?: () => void; verify?: () => void; resumeQueue?: () => void; drainTimeoutMs?: number;
}) {
  if (hooks.pause) pause = hooks.pause;
  if (hooks.resumeScheduling) resumeScheduling = hooks.resumeScheduling;
  if (hooks.verify) verify = hooks.verify;
  if (hooks.resumeQueue) resumeQueue = hooks.resumeQueue;
  if (hooks.drainTimeoutMs !== undefined) drainTimeoutMs = hooks.drainTimeoutMs;
}

export function ownRuntimeDirectory() {
  if (lease) return;
  lease = acquireDataDirectory();
  state = 'RECOVERING';
  shutdown = false;
  failure = undefined;
  restartRequired = false;
  process.once('exit', releaseOnExit);
}

function releaseOnExit() {
  try { lease?.release(); } catch { /* An unreleased generation is reclaimed only after process death. */ }
}

export function releaseRuntimeDirectory() {
  if (writers.size || transition) throw new MaintenanceError('仍有操作使用数据目录');
  lease?.release();
  lease = undefined;
  process.removeListener('exit', releaseOnExit);
  state = 'FAILED_SAFE';
}

function newPermit(kind: Permit['kind']): Permit {
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const permit = { kind, refs: 1, done, release() {
    if (--permit.refs === 0) {
      writers.delete(permit);
      finish();
    }
  }};
  if (kind === 'writer') writers.add(permit);
  return permit;
}

function runWithPermit<T>(permit: Permit, work: () => T): T {
  try {
    const result = context.run(permit, work);
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      return Promise.resolve(result).finally(() => permit.release()) as T;
    }
    permit.release();
    return result;
  } catch (error) {
    permit.release();
    throw error;
  }
}

export function canStartWriter(): boolean { return state === 'NORMAL' && !shutdown && transactionScopeOpen(); }
export function canWrite(): boolean {
  if ((lease && restartRequired) || !transactionScopeOpen()) return false;
  const permit = context.getStore();
  return permit ? permit.refs > 0 : canStartWriter();
}
export function assertWritable(): void {
  assertTransactionScope();
  if (!canWrite()) throw new MaintenanceError();
}
export function holdStorageForRestart(code: string) {
  if (!lease) return;
  restartRequired = true;
  failSafe(code);
  void pause().catch(() => {});
}

export function runWriter<T>(work: () => T): T {
  if (!canStartWriter()) throw new MaintenanceError();
  return runWithPermit(newPermit('writer'), work);
}

export function runAdmittedContinuation<T>(work: () => T): T {
  const permit = context.getStore();
  if (!permit) return runWriter(work);
  if (!permit.refs) throw new MaintenanceError();
  permit.refs++;
  return runWithPermit(permit, work);
}

export function admitRequest() {
  if (!canStartWriter()) throw new MaintenanceError();
  const permit = newPermit('writer');
  return {
    invoke<T>(work: () => T): T {
      if (!permit.refs) throw new MaintenanceError('请求已结束');
      permit.refs++;
      return runWithPermit(permit, work);
    },
    finish: () => permit.release(),
  };
}

export function assertExclusiveStorageAccess(): void {
  const permit = context.getStore();
  if (!lease) return;
  if (!(permit?.kind === 'exclusive' && permit.refs > 0)) throw new MaintenanceError('备份或恢复需要先排空写入');
  try { lease.assertHeld(); }
  catch (error) { failSafe('DATA_DIRECTORY_OWNERSHIP_LOST'); throw error; }
}

export function withSynchronousStorageAccess<T>(directory: string, work: () => T): T {
  if (lease) {
    assertExclusiveStorageAccess();
    if (fs.realpathSync(directory) !== lease.directory) throw new MaintenanceError('数据目录与当前写入锁不一致');
    return work();
  }
  const permit = context.getStore();
  if (permit?.kind === 'exclusive' && permit.refs) return work();
  if (!canStartWriter() || writers.size) throw new MaintenanceError('备份或恢复需要先排空写入');
  // Standalone callers (including disaster recovery tools) also obey the
  // on-disk owner protocol; these storage routines are strictly synchronous.
  const owner = acquireDataDirectory(directory);
  try { return runWithPermit(newPermit('exclusive'), work); }
  finally { owner.release(); }
}

export function runtimeOwnsDirectory(): boolean { return !!lease; }
const holdMarker = () => path.join(lease?.directory ?? runtimeDataDirectory(), 'operations', 'maintenance-hold');

function savedHold(): boolean {
  try {
    const filename = holdMarker();
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.size !== 7 || fs.readFileSync(filename, 'utf8') !== 'paused\n') throw new Error('INVALID_MAINTENANCE_HOLD');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function setHold(): void {
  if (lease && !savedHold()) fs.writeFileSync(holdMarker(), 'paused\n', { flag: 'wx', mode: 0o600 });
}

function failSafe(code: string) {
  failure = code;
  state = 'FAILED_SAFE';
}

export async function startManagedStorage(initialize: () => Promise<void>) {
  ownRuntimeDirectory();
  try {
    await runWithPermit(newPermit('exclusive'), initialize);
    lease?.assertHeld();
    verify();
    if (shutdown) return;
    if (savedHold() || process.env.MAINTENANCE_MODE === 'true') state = 'MAINTENANCE';
    else await openAdmission(false);
  } catch (error) {
    failSafe('STARTUP_RECOVERY_FAILED');
    throw error;
  }
}

async function openAdmission(clearHold: boolean) {
  if (shutdown || restartRequired) throw new MaintenanceError('需要重启后恢复写入');
  state = 'RESUMING';
  try {
    lease?.assertHeld();
    verify();
    resumeScheduling();
    if (clearHold && savedHold()) fs.unlinkSync(holdMarker());
    state = 'NORMAL';
    resumeQueue();
  } catch (error) {
    failSafe('RESUME_FAILED');
    throw error;
  }
}

async function pauseAndDrain() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const draining = Promise.all([pause(), ...[...writers].map(writer => writer.done)]);
    await Promise.race([draining, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new MaintenanceError('写入排空超时，维护操作尚未开始')), drainTimeoutMs);
    })]);
    if (writers.size) throw new MaintenanceError('仍有写入尚未排空');
    lease?.assertHeld();
    if (!restartRequired) verify();
  } catch (error) {
    failSafe('DRAIN_FAILED');
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function serialize<T>(work: () => Promise<T>): Promise<T> {
  if (transition || shutdown) throw new MaintenanceError('已有维护或关闭操作进行中');
  const pending = work();
  transition = pending;
  return pending.finally(() => { transition = undefined; });
}

export function enterMaintenance() {
  return serialize(async () => {
    if (state === 'MAINTENANCE') { setHold(); return; }
    if (state !== 'NORMAL') throw new MaintenanceError('当前状态无法进入维护');
    state = 'ENTERING_MAINTENANCE';
    try { setHold(); await pauseAndDrain(); state = 'MAINTENANCE'; }
    catch (error) { failSafe('DRAIN_FAILED'); throw error; }
  });
}

export function exitMaintenance() {
  return serialize(async () => {
    if (state !== 'MAINTENANCE') throw new MaintenanceError('当前状态无法恢复正常运行');
    await openAdmission(true);
  });
}

export async function withExclusiveStorage<T>(work: () => T | Promise<T>, mode: 'snapshot' | 'business' | 'restore' = 'snapshot'): Promise<T> {
  if (!lease) return work(); // Offline store library callers own their isolated directories.
  if (context.getStore()?.kind === 'writer') throw new MaintenanceError('写入任务不能升级为独占维护');
  const restore = mode === 'restore';
  return serialize(async () => {
    const wasNormal = state === 'NORMAL';
    if (mode === 'business' && !wasNormal) throw new MaintenanceError();
    if ((restore && state !== 'MAINTENANCE') || (!wasNormal && state !== 'MAINTENANCE')) throw new MaintenanceError('需要先进入已排空的维护状态');
    if (wasNormal) {
      state = 'ENTERING_MAINTENANCE';
      await pauseAndDrain();
      if (shutdown) throw new MaintenanceError('服务正在关闭');
      state = 'MAINTENANCE';
    }
    if (restore) state = 'RECOVERING';
    try { lease?.assertHeld(); }
    catch (error) { failSafe('DATA_DIRECTORY_OWNERSHIP_LOST'); throw error; }
    try {
      const result = await runWithPermit(newPermit('exclusive'), work);
      if (restore) restartRequired = true;
      return result;
    } finally {
      if (!restartRequired && !shutdown && state !== 'FAILED_SAFE') {
        try {
          lease?.assertHeld();
          verify();
          if (wasNormal) await openAdmission(false);
          else state = 'MAINTENANCE';
        } catch (error) {
          failSafe('STORAGE_CHECK_FAILED');
          throw error;
        }
      }
    }
  });
}

export function beginShutdown() {
  shutdown = true;
  if (!restartRequired) state = 'ENTERING_MAINTENANCE';
}

export async function drainForShutdown() {
  beginShutdown();
  const pending = transition;
  if (pending) await pending.catch(() => {});
  // Failed or restored storage stays closed while already-admitted work settles.
  await pauseAndDrain();
  state = 'MAINTENANCE';
}
