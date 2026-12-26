import fs from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import initSqlJs, { type Database } from 'sql.js';
import { assertPersistenceReady, assertStoreChangeAllowed, persistDatabase, registerPersistence } from '../persistence.js';
import { measureRequestPhase } from '../request-timing.js';
import { assertWritable } from '../runtime/maintenance.js';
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
  let live: Database | undefined = openCopy(fs.existsSync(file) ? fs.readFileSync(file) : undefined);
  function release() {
    const db = live;
    live = undefined;
    db?.close();
  }
  function current() {
    if (!live) throw new Error('数据库连接已关闭');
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
    const bytes = current().export();
    configure();
    return bytes;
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
    }, release);
  } catch (error) {
    release();
    throw error;
  }
  return {
    run: (sql, params) => { current().run(sql, params); },
    prepare: sql => current().prepare(sql),
    getRowsModified: () => current().getRowsModified(),
    export: snapshot,
    close,
    persist: () => { current(); persistDatabase(file); },
    openCopy: bytes => { current(); return openCopy(bytes); },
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
