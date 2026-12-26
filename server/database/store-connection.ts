import fs from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import initSqlJs, { type Database } from 'sql.js';
import { assertPersistenceReady, persistDatabase, registerPersistence } from '../persistence.js';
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

export async function openStore(path: string): Promise<StoreConnection> {
  const file = resolve(path);
  const store = basename(file);
  assertTestDataFile(dirname(file), file);
  const SQL = await initSqlJs();
  assertWritable();
  assertPersistenceReady();
  if (store === 'chat.db') {
    assertTestDataFile(dirname(file), file + '-wal');
    checkChatWal(file);
  }
  const openCopy = (bytes?: Uint8Array) => new SQL.Database(bytes);
  let live = openCopy(fs.existsSync(file) ? fs.readFileSync(file) : undefined);
  let closed = false;
  function current() {
    if (closed) throw new Error('数据库连接已关闭');
    return live;
  }
  function configure() {
    if (store === 'chat.db') live.run('PRAGMA secure_delete=ON');
    if (store === 'activity.db') live.run('PRAGMA foreign_keys=ON');
  }
  function snapshot() {
    // sql.js reopens the connection on export, resetting connection-local PRAGMAs.
    const bytes = current().export();
    configure();
    return bytes;
  }
  let close: (() => void) | undefined;
  try {
    configure();
    close = registerPersistence(file, snapshot, bytes => {
      live.close();
      live = openCopy(bytes);
      configure();
    }, () => {
      closed = true;
      live.close();
    });
    // Keep the original committed snapshot for comparison with the disk image.
    if (store === 'chat.db') live.run('PRAGMA journal_mode=DELETE');
  } catch (error) {
    if (close) close();
    else live.close();
    throw error;
  }
  return {
    run: (sql, params) => { current().run(sql, params); },
    prepare: sql => current().prepare(sql),
    getRowsModified: () => current().getRowsModified(),
    export: snapshot,
    close,
    persist: () => { current(); persistDatabase(file); },
    openCopy,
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
