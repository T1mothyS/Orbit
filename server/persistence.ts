import { assertTemporaryTestPath } from './runtime/test-data-directory.js';
import { assertTransactionScope, invokeSynchronous } from './runtime/synchronous-transaction.js';
import { assertWritable, holdStorageForRestart } from './runtime/maintenance.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { recoverSystemRestore, SYSTEM_RESTORE_JOURNAL } from './restore-journal.js';
import { digestBytes, DurabilityUnknown, pathEntryExists, removeDecision, replaceFile, syncPath, validDigest } from './persistence-files.js';
import { measureRequestPhase } from './request-timing.js';

export { DurabilityUnknown } from './persistence-files.js';

export function atomicWriteFile(target: string, bytes: Uint8Array, verifyTemporary?: (temporary: string) => void): void {
  assertTemporaryTestPath(target);
  assertWritable();
  replaceFile(target, bytes, verifyTemporary);
}

interface Store {
  identity: string;
  snapshot: () => Uint8Array;
  restore: (bytes: Uint8Array) => void;
  close: () => void;
  committed: Uint8Array;
}
type Entry = { before?: string; beforeDigest?: string; after: string };
type Undo = { version: 2; generation: string; phase: 'prepared' | 'committed'; files: Record<string, Entry>; operationId?: string };
const stores = new Map<string, Store>();
let pending: Set<string> | null = null;
let blocked = false;
const JOURNAL = '.persistence-undo.json';
const DATABASES = new Set(['chat.db', 'schedule.db', 'reminder.db', 'activity.db']);

export function assertPersistenceReady(): void {
  assertTransactionScope();
  if (blocked) throw new DurabilityUnknown(undefined, undefined, '持久化恢复未完成，已停止数据库访问；请检查磁盘并重启服务。');
}

export function blockPersistenceUntilRestart(reason = 'STORAGE_RESTART_REQUIRED'): void {
  blocked = true;
  if (reason !== 'STORAGE_RESTART_REQUIRED') holdStorageForRestart(reason);
}

function sqliteBytes(value: unknown): Buffer {
  if (typeof value !== 'string') throw new Error('持久化恢复数据不正确');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.subarray(0, 16).toString('binary') !== 'SQLite format 3\0' || bytes.toString('base64') !== value) {
    throw new Error('持久化恢复数据库不正确');
  }
  return bytes;
}

function recoverUndo(directory: string, journal: string): void {
  const stat = fs.lstatSync(journal);
  if (!stat.isFile()) throw new Error('持久化恢复记录不正确，拒绝启动');
  const record = JSON.parse(fs.readFileSync(journal, 'utf8'));
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('持久化恢复记录不正确，拒绝启动');
  const modern = 'version' in record;
  if (modern && (record.version !== 2 || !['prepared', 'committed'].includes(record.phase)
    || typeof record.generation !== 'string' || !/^[a-f0-9-]{36}$/.test(record.generation))) throw new Error('持久化提交代次不正确');
  const files = modern ? record.files : record;
  if (!files || typeof files !== 'object' || Array.isArray(files) || !Object.keys(files).length ||
      Object.keys(files).some(name => !DATABASES.has(name))) throw new Error('持久化恢复记录不正确，拒绝启动');

  // Validate the entire generation before modifying any file.
  const entries = Object.entries(files).map(([name, value]) => {
    const file = path.join(directory, name);
    if (!modern) return { file, before: sqliteBytes(value) };
    const entry = value as Entry | null;
    if (!entry || !validDigest(entry.after)) throw new Error('持久化提交摘要不正确');
    if (!fs.lstatSync(file).isFile()) throw new Error('持久化恢复目标不正确');
    const actual = digestBytes(fs.readFileSync(file));
    if (record.phase === 'committed') {
      if (actual !== entry.after) throw new Error(`持久化日志与数据库 ${name} 不一致，拒绝启动`);
      return { file, before: null };
    }
    const before = sqliteBytes(entry.before);
    const old = digestBytes(before);
    if (entry.beforeDigest !== old) throw new Error(`持久化日志的 ${name} 撤回镜像摘要不一致`);
    if (actual !== entry.after && actual !== old) {
      throw new Error(`持久化日志与数据库 ${name} 不一致，拒绝启动`);
    }
    return { file, before: actual === old ? null : before };
  });
  // In particular, make an observed decision durable before removing it.
  syncPath(directory, true);
  for (const entry of entries) if (entry.before) replaceFile(entry.file, entry.before);
  removeDecision(journal);
}

/** Called before loading any store, under the runtime's existing data-directory lease. */
export function recoverPersistence(directory: string): void {
  assertTemporaryTestPath(directory);
  for (const file of [...DATABASES, JOURNAL, SYSTEM_RESTORE_JOURNAL]) assertTemporaryTestPath(path.join(directory, file));
  assertWritable();
  const journal = path.join(directory, JOURNAL);
  try {
    if (pathEntryExists(journal) && pathEntryExists(path.join(directory, SYSTEM_RESTORE_JOURNAL))) {
      throw new Error('发现两份并行恢复记录，拒绝启动');
    }
    recoverSystemRestore(directory);
    if (pathEntryExists(journal)) recoverUndo(directory, journal);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && /^(?:(?:chat|schedule|reminder|activity)\.db|\.persistence-undo\.json|\.system-restore\.json)\.pending-[0-9a-f-]{36}$/.test(entry.name)) {
        fs.unlinkSync(path.join(directory, entry.name));
      }
    }
    syncPath(directory, true);
    blocked = false;
  } catch (error) {
    blockPersistenceUntilRestart('STORAGE_RECOVERY_REQUIRED');
    throw error;
  }
}

function unknown(error: unknown, operationId?: string, message?: string): DurabilityUnknown {
  blockPersistenceUntilRestart('STORAGE_DURABILITY_UNKNOWN');
  return new DurabilityUnknown(error, operationId, message);
}

/** Synchronous only. Nested calls are memory savepoints inside one durable decision. */
export function withPersistenceTransaction<T>(callback: () => T, operationId?: string): T {
  assertWritable();
  assertPersistenceReady();
  const before = new Map([...stores].map(([file, store]) => [file, store.snapshot().slice()]));
  const parent = pending;
  const changed = new Set<string>();
  pending = changed;
  let journal: string | undefined;
  let prepared = false;
  let decided = false;
  try {
    const result = invokeSynchronous(callback);
    if (parent) {
      changed.forEach(file => parent.add(file));
      return result;
    }
    if (!changed.size) return result;
    const files = [...changed];
    const directory = path.dirname(files[0]);
    if (files.some(file => path.dirname(file) !== directory || !DATABASES.has(path.basename(file)))) throw new Error('跨库目录不一致');
    journal = path.join(directory, JOURNAL);
    if (pathEntryExists(journal)) throw unknown(new Error('持久化日志清理尚未完成'), operationId);
    const after = new Map(files.map(file => [file, stores.get(file)!.snapshot().slice()]));
    const record: Undo = {
      version: 2, generation: randomUUID(), phase: 'prepared', operationId,
      files: Object.fromEntries(files.map(file => {
        const live = fs.readFileSync(file);
        if (!live.equals(stores.get(file)!.committed)) throw unknown(new Error('正式库与上次提交镜像不一致'), operationId);
        return [path.basename(file), {
          before: live.toString('base64'), beforeDigest: digestBytes(live), after: digestBytes(after.get(file)!),
        }];
      })),
    };
    replaceFile(journal, Buffer.from(JSON.stringify(record)));
    prepared = true;
    for (const file of files) replaceFile(file, after.get(file)!);
    const receipt = Object.fromEntries(Object.entries(record.files).map(([name, entry]) => [name, { after: entry.after }]));
    replaceFile(journal, Buffer.from(JSON.stringify({ ...record, phase: 'committed', files: receipt })));
    decided = true;
    for (const file of files) stores.get(file)!.committed = after.get(file)!;
    try { removeDecision(journal); }
    catch {
      // The directory-synced decision remains authoritative, even if its unlink
      // is not durable. Resolve cleanup before allowing a newer generation.
      blocked = true;
      holdStorageForRestart('STORAGE_COMMITTED_CLEANUP_REQUIRED');
    }
    return result;
  } catch (error) {
    if (error instanceof DurabilityUnknown) throw unknown(error, operationId ?? error.operationId);
    if (decided) throw unknown(error, operationId);
    try {
      for (const [file, bytes] of before) stores.get(file)!.restore(bytes);
      if (prepared && journal) recoverUndo(path.dirname(journal), journal);
    } catch (rollbackError) {
      throw unknown(rollbackError, operationId, '跨库保存失败且回滚未完成。已停止数据库访问，请重启查核。');
    }
    throw error;
  } finally {
    pending = parent;
  }
}

export function assertStoreChangeAllowed(): void {
  assertTransactionScope();
  if (pending) throw new Error('持久化事务中不能更换或关闭数据库');
}

export function registerPersistence(
  target: string, identity: string, snapshot: Store['snapshot'], restore: Store['restore'],
  close: Store['close'], checkReplacement: () => void,
): () => void {
  assertStoreChangeAllowed();
  const measuredSnapshot = () => measureRequestPhase('exportMs', snapshot);
  const store = { identity, snapshot: measuredSnapshot, restore, close, committed: measuredSnapshot().slice() };
  // Compare directory aliases by physical identity, but keep using the configured
  // file path for persistence and recovery.
  for (const [file, previous] of stores) {
    if (file !== target && previous.identity !== identity) continue;
    if (previous.committed.length) checkReplacement();
    stores.delete(file);
    previous.close();
  }
  stores.set(target, store);
  return () => {
    if (stores.get(target) !== store) return;
    assertStoreChangeAllowed();
    stores.delete(target);
    close();
  };
}

export function persistDatabase(target: string): void {
  assertWritable();
  assertPersistenceReady();
  const store = stores.get(target);
  if (!store) throw new Error('数据库尚未注册');
  if (pending) { pending.add(target); return; }
  try {
    const bytes = store.snapshot();
    replaceFile(target, bytes);
    store.committed = bytes;
  } catch (error) {
    if (error instanceof DurabilityUnknown) throw unknown(error);
    try { store.restore(store.committed); }
    catch (restoreError) { throw unknown(restoreError); }
    throw error;
  }
}
