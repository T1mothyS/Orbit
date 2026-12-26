import fs from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import initSqlJs, { type Database } from 'sql.js';
import {
  assertPersistenceReady, assertStoreChangeAllowed, blockPersistenceUntilRestart,
  DurabilityUnknown, persistDatabase, registerPersistence,
} from '../persistence.js';
import { measureRequestPhase } from '../request-timing.js';
import { assertWritable } from '../runtime/maintenance.js';
import { statementGuard } from '../runtime/synchronous-transaction.js';
import { assertTestDataFile } from '../runtime/test-data-directory.js';

// The handle stays stable across an undo. Statements belong to the current database only.
export interface StoreConnection extends Database {
  persist(): void;
  openCopy(bytes: Uint8Array): Database;
}

export function checkChatWal(databasePath: string): void {
  const walPath = databasePath + '-wal';
  if (fs.existsSync(walPath) && fs.statSync(walPath).size > 0) {
    throw new Error(
      `检测到未合并的 SQLite WAL：${walPath}。为避免 sql.js 覆盖其中的数据，服务已停止启动。` +
      '请在停写后用 scripts/reconcile_chat_wal.py --output <独立快照路径> 导出待审核快照。',
    );
  }
}

// Runtime initialization already serializes the four canonical store names.
// Reject a racing second opener rather than returning an already retired handle.
const opening = new Set<string>();

export async function openStore(path: string): Promise<StoreConnection> {
  assertStoreChangeAllowed();
  assertTestDataFile(dirname(path), path);
  const store = basename(path);
  if (!['chat.db', 'activity.db', 'schedule.db', 'reminder.db'].includes(store)) throw new Error('未知的业务数据库');
  const identity = resolve(fs.realpathSync.native(dirname(path)), store);
  if (opening.has(identity)) throw new Error('数据库正在打开');
  opening.add(identity);
  try { return connect(resolve(path), identity, await initSqlJs()); }
  finally { opening.delete(identity); }
}

function connect(file: string, identity: string, SQL: Awaited<ReturnType<typeof initSqlJs>>): StoreConnection {
  const store = basename(file);
  assertTestDataFile(dirname(file), file);
  assertWritable();
  assertPersistenceReady();
  if (store === 'chat.db') {
    assertTestDataFile(dirname(file), file + '-wal');
    checkChatWal(file);
  }
  const openCopy = (bytes?: Uint8Array) => new SQL.Database(bytes);
  const source = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
  const hasData = Boolean(source?.length);
  let live: Database | undefined = openCopy(source);
  let installed = false;
  function release() {
    const db = live;
    live = undefined;
    db?.close();
  }
  function current() {
    if (!live) throw new Error('数据库连接已关闭');
    assertPersistenceReady();
    return live;
  }
  function configure() {
    const db = current();
    if (store === 'chat.db') {
      db.run('PRAGMA journal_mode=DELETE');
      db.run('PRAGMA secure_delete=ON');
    }
    if (store === 'activity.db') db.run('PRAGMA foreign_keys=ON');
  }
  function snapshot() {
    // sql.js reopens the connection on export, resetting connection-local PRAGMAs.
    const db = current();
    try {
      const bytes = db.export();
      configure();
      return bytes;
    } catch (error) {
      if (!installed) throw error;
      // A live connection may now lack FK enforcement or secure deletion.
      // This also covers backups and the snapshot before a transaction starts.
      blockPersistenceUntilRestart('STORAGE_SNAPSHOT_FAILED');
      try { release(); } catch { /* Already invalidated. Preserve the original failure. */ }
      throw new DurabilityUnknown(error);
    }
  }
  function checkReplacement() {
    if (!hasData) throw new Error('数据库替换镜像为空，无法验证完整性');
    const check = current().prepare('PRAGMA quick_check');
    try {
      if (!check.step() || check.getAsObject().quick_check !== 'ok' || check.step()) {
        throw new Error('数据库替换镜像未通过完整性检查');
      }
    } finally { check.free(); }
  }
  let close: () => void;
  try {
    // Registration snapshots the unmodified image and configures its reopened
    // connection before swapping handles. Failure must leave the old store live.
    live.run('PRAGMA schema_version');
    close = registerPersistence(file, identity, snapshot, bytes => {
      release();
      live = openCopy(bytes);
      try { configure(); }
      catch (error) { release(); throw error; }
    }, release, checkReplacement);
    installed = true;
  } catch (error) {
    release();
    throw error;
  }
  return {
    run: (sql, params) => { current().run(sql, params); },
    prepare(sql) {
      const owner = current();
      const statement = owner.prepare(sql);
      const guard = statementGuard();
      function check() {
        guard();
        if (owner !== current()) throw new Error('数据库语句已失效');
      }
      // Expose only the four operations in the application contract. A raw
      // sql.js Statement also exposes run() and the underlying database.
      return {
        bind(params) { check(); statement.bind(params); },
        step() { check(); return statement.step(); },
        getAsObject() { check(); return statement.getAsObject(); },
        free() { statement.free(); },
      };
    },
    getRowsModified: () => current().getRowsModified(),
    export: snapshot,
    close,
    persist: () => { current(); persistDatabase(file); },
    openCopy(bytes) {
      current();
      // sql.js copies the input with slice(). Node Buffer.slice() aliases its
      // source, so give it a plain typed view of exactly the borrowed range.
      return openCopy(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    },
  };
}

export function readRows<T>(db: Database, sql: string, params: unknown[]): T[] {
  assertPersistenceReady();
  return measureRequestPhase('sqlMs', () => {
    const statement = db.prepare(sql);
    try {
      statement.bind(params);
      const rows: T[] = [];
      while (statement.step()) rows.push(statement.getAsObject() as T);
      return rows;
    } finally { statement.free(); }
  });
}

export function writeRows(db: StoreConnection, sql: string, params: unknown[], save: 'always' | 'ifChanged' = 'always'): number {
  assertWritable();
  assertPersistenceReady();
  const values = params.map(value => value === undefined ? null : value);
  measureRequestPhase('sqlMs', () => db.run(sql, values));
  const changes = db.getRowsModified();
  // Only trigger-free cleanup statements can opt out of an unchanged write.
  if (save === 'always' || changes > 0) db.persist();
  return changes;
}
