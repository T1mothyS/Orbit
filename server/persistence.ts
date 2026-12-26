import { assertTemporaryTestPath } from './runtime/test-data-directory.js';
import { assertTransactionScope, invokeSynchronous } from './runtime/synchronous-transaction.js';
import { assertWritable, holdStorageForRestart } from './runtime/maintenance.js';
import fs from 'node:fs';
import path from 'node:path';
import { recoverSystemRestore, SYSTEM_RESTORE_JOURNAL } from './restore-journal.js';
import { DurabilityUnknown, pathEntryExists, replaceFile, syncPath } from './persistence-files.js';
import { DATABASES, JOURNAL, WITNESS, prepareUndo, recoverUndo, replaceDatabase } from './persistence-journal.js';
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
const stores = new Map<string, Store>();
let pending: Set<string> | null = null;
let blocked = false;

export function assertPersistenceReady(): void {
  assertTransactionScope();
  if (blocked) throw new DurabilityUnknown(undefined, undefined, '持久化恢复未完成，已停止数据库访问；请检查磁盘并重启服务。');
}

export function blockPersistenceUntilRestart(reason = 'STORAGE_RESTART_REQUIRED'): void {
  blocked = true;
  if (reason !== 'STORAGE_RESTART_REQUIRED') holdStorageForRestart(reason);
}

/** Called before loading any store, under the runtime's existing data-directory lease. */
export function recoverPersistence(directory: string): void {
  assertTemporaryTestPath(directory);
  for (const file of [...DATABASES, JOURNAL, WITNESS, SYSTEM_RESTORE_JOURNAL]) assertTemporaryTestPath(path.join(directory, file));
  assertWritable();
  const journal = path.join(directory, JOURNAL);
  try {
    if ((pathEntryExists(journal) || pathEntryExists(path.join(directory, WITNESS)))
      && pathEntryExists(path.join(directory, SYSTEM_RESTORE_JOURNAL))) {
      throw new Error('发现两份并行恢复记录，拒绝启动');
    }
    recoverSystemRestore(directory);
    recoverUndo(directory);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && /^(?:(?:chat|schedule|reminder|activity)\.db|\.persistence-undo\.(?:json|active)|\.system-restore\.json)\.pending-[0-9a-f-]{36}$/.test(entry.name)) {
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
  let batch: ReturnType<typeof prepareUndo> | undefined;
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
    const changes = files.map(file => {
      const store = stores.get(file)!;
      return { file, committed: store.committed, after: store.snapshot().slice() };
    });
    batch = prepareUndo(directory, changes, operationId);
    batch.commit();
    decided = true;
    for (const { file, after } of changes) stores.get(file)!.committed = after;
    if (!batch.cleanup()) {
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
      batch?.rollback();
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
    replaceDatabase(target, bytes);
    store.committed = bytes;
  } catch (error) {
    if (error instanceof DurabilityUnknown) throw unknown(error);
    try { store.restore(store.committed); }
    catch (restoreError) { throw unknown(restoreError); }
    throw error;
  }
}
