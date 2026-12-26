import fs from 'node:fs';
import { basename, dirname } from 'node:path';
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

export async function openStore(file: string): Promise<StoreConnection> {
  const store = basename(file);
  assertTestDataFile(dirname(file), file);
  assertWritable();
  const SQL = await initSqlJs();
  const openCopy = (bytes?: Uint8Array) => new SQL.Database(bytes);
  let live = openCopy(fs.existsSync(file) ? fs.readFileSync(file) : undefined);
  function configure() {
    if (store === 'chat.db') live.run('PRAGMA secure_delete=ON');
    if (store === 'activity.db') live.run('PRAGMA foreign_keys=ON');
  }
  function snapshot() {
    // sql.js reopens the connection on export, resetting connection-local PRAGMAs.
    const bytes = live.export();
    configure();
    return bytes;
  }
  configure();
  registerPersistence(file, snapshot, bytes => {
    live.close();
    live = openCopy(bytes);
    configure();
  });
  // The legacy in-memory loader cannot consume WAL sidecars.
  if (store === 'chat.db') live.run('PRAGMA journal_mode=DELETE');
  return {
    run: (sql, params) => live.run(sql, params),
    prepare: sql => live.prepare(sql),
    getRowsModified: () => live.getRowsModified(),
    export: snapshot,
    close: () => live.close(),
    persist: () => persistDatabase(file),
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
