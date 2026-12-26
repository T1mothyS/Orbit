// This module is only installed by an isolated synthetic service process.
// No driver selection, import hook or backup override in the shipped application.
import assert from 'node:assert/strict';
import { invokeSynchronous, statementGuard } from '../../server/runtime/synchronous-transaction.ts';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { assertPersistenceReady, blockPersistenceUntilRestart, DurabilityUnknown } from '../../server/persistence.ts';
import { assertExclusiveStorageAccess, assertWritable } from '../../server/runtime/maintenance.ts';
import { assertTestDataDirectory } from '../../server/runtime/test-data-directory.ts';
import { stores } from './fixture.mjs';
import { protectLegacyRows } from './ownership.mjs';
import { now } from './load-shape.mjs';

export * from '../../server/persistence.ts';
export { readRows, writeRows, checkChatWal } from '../../server/database/store-connection.ts';

const server = new URL('../../server/', import.meta.url).href;
const replaced = new Set(['database/store-connection.js', 'persistence.js'].map(name => new URL(name, server).href));
const opened = new Set();
const frames = [];
let db, engine, root, hooks, failBeforeCommit, loseReceipt;
const metrics = { commits: 0, savepoints: 0, rollbacks: 0, busy: 0, legacyPragmas: 0 };
let observe;

export function observeCommits(callback) { observe = callback; }

export function checkpoint(mode) {
  inspect();
  assert.ok(['PASSIVE', 'TRUNCATE'].includes(mode));
  return { ...db.prepare('PRAGMA wal_checkpoint(' + mode + ')').get() };
}

export function install(directory, selected) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.DATA_DIR, directory);
  assertTestDataDirectory(directory);
  assert.equal(hooks, undefined);
  assert.ok(['builtin', 'better'].includes(selected));
  root = directory;
  engine = selected;
  hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('.') && context.parentURL?.startsWith(server) &&
          replaced.has(new URL(specifier, context.parentURL).href)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
}

function isActive() {
  return engine === 'builtin' ? db.isTransaction : db.inTransaction;
}

function failClosed(cause, operationId) {
  blockPersistenceUntilRestart('STORAGE_DURABILITY_UNKNOWN');
  throw new DurabilityUnknown(cause, operationId);
}

function checkTransaction() {
  assertPersistenceReady();
  if (isActive() !== (frames.length > 0)) failClosed(new Error('transaction stack mismatch'));
}

function openFrame(kind) {
  assertWritable();
  checkTransaction();
  const savepoint = frames.length ? 'orbit_' + frames.length : null;
  try {
    db.exec(savepoint ? 'SAVEPOINT ' + savepoint : 'BEGIN IMMEDIATE');
  } catch (error) {
    if (/database is locked/.test(error.message)) metrics.busy++;
    throw error;
  }
  const frame = { kind, savepoint };
  if (savepoint) metrics.savepoints++;
  frames.push(frame);
  return frame;
}

function undo(frame, operationId) {
  try {
    if (frames.at(-1) !== frame) throw new Error('unbalanced transaction');
    // SQLITE_FULL can roll back the entire transaction without a ROLLBACK command.
    // A vanished parent can no longer be handled as a savepoint rollback.
    if (!isActive()) {
      if (frame.savepoint) throw new Error('transaction lost');
    } else if (frame.savepoint) {
      db.exec('ROLLBACK TO ' + frame.savepoint + '; RELEASE ' + frame.savepoint);
    } else db.exec('ROLLBACK');
    frames.pop();
    metrics.rollbacks++;
  } catch (error) { failClosed(error, operationId); }
}

function finish(frame, operationId) {
  assertWritable();
  checkTransaction();
  assert.equal(frame, frames.at(-1));
  if (!frame.savepoint && failBeforeCommit && failBeforeCommit === operationId) {
    failBeforeCommit = false;
    throw new Error('synthetic failure before commit');
  }
  const start = observe && now();
  try {
    db.exec(frame.savepoint ? 'RELEASE ' + frame.savepoint : 'COMMIT');
  } catch (error) {
    if (!isActive()) failClosed(error, operationId);
    throw error;
  }
  frames.pop();
  if (!frame.savepoint) metrics.commits++;
  if (observe && !frame.savepoint) observe(start, now() - start);
  if (!frame.savepoint && loseReceipt && loseReceipt === operationId) {
    failClosed(new Error('synthetic lost commit response'), operationId);
  }
}

export function withPersistenceTransaction(callback, operationId) {
  const frame = openFrame('domain');
  try {
    const result = invokeSynchronous(callback);
    finish(frame, operationId);
    return result;
  } catch (error) {
    if (error instanceof DurabilityUnknown) failClosed(error, operationId ?? error.operationId);
    undo(frame, operationId);
    throw error;
  }
}

const bindings = values => values.map(value => value == null ? null : typeof value === 'boolean' ? Number(value) : value);

function run(sql, values) {
  assertWritable();
  const command = sql.trim().toUpperCase().replace(/;$/, '');
  if (/^BEGIN( TRANSACTION)?$/.test(command)) { openFrame('store'); return; }
  if (['COMMIT', 'ROLLBACK'].includes(command)) {
    const frame = frames.at(-1);
    assert.equal(frame?.kind, 'store');
    if (command === 'COMMIT') finish(frame);
    else undo(frame);
    return;
  }
  checkTransaction();
  if (/^PRAGMA JOURNAL_MODE\s*=\s*DELETE$/.test(command)) {
    // applyChatSchema is shared with the sql.js loader. Never downgrade the candidate.
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    metrics.legacyPragmas++;
    return;
  }
  const execute = () => {
    if (values) db.prepare(sql).run(...bindings(values));
    else db.exec(sql);
  };
  if (!frames.length && !command.startsWith('PRAGMA ')) withPersistenceTransaction(execute);
  else execute();
}

function prepare(sql) {
  checkTransaction();
  const statement = db.prepare(sql);
  const guard = statementGuard();
  if (engine === 'builtin') statement.setReadBigInts(true);
  else statement.safeIntegers(true);
  let values = [], iterator, row;
  return {
    bind(args) { guard(); values = bindings(args); },
    step() {
      guard();
      iterator ??= statement.iterate(...values);
      const next = iterator.next();
      row = next.value;
      return !next.done;
    },
    getAsObject() {
      guard();
      return Object.fromEntries(Object.entries(row).map(([key, value]) => {
        if (typeof value === 'bigint') {
          if (!Number.isSafeInteger(Number(value))) throw new RangeError('unsafe integer in application result');
          return [key, Number(value)];
        }
        return [key, Buffer.isBuffer(value) ? Uint8Array.from(value) : value];
      }));
    },
    free() { iterator?.return?.(); },
  };
}

export function recoverPersistence(directory) {
  assert.equal(directory, root);
  assertExclusiveStorageAccess();
  assertPersistenceReady();
  for (const name of readdirSync(root)) {
    const migrationPending = /^(?:\.persistence-undo\.(?:json|active)|\.system-restore(?:\.conflict)?\.json|(?:schedule|activity|reminder|chat)\.db)(?:$|[-.])/.test(name);
    assert.ok(!migrationPending, 'unexpected legacy state ' + name);
  }
}

const settings = { journal_mode: 'wal', synchronous: 2, foreign_keys: 1, secure_delete: 1, busy_timeout: 50, wal_autocheckpoint: 1000 };
export function configuration() {
  const actual = Object.fromEntries(Object.keys(settings).map(key => [key, Object.values(db.prepare('PRAGMA ' + key).get())[0]]));
  assert.deepEqual(actual, settings);
  return { engine, sqlite: db.prepare('SELECT sqlite_version() AS v').get().v, ...actual };
}

export async function openStore(file) {
  assertWritable();
  assertExclusiveStorageAccess();
  const label = basename(file, '.db');
  assert.ok(dirname(file) === root && stores.includes(label) && !opened.has(label));
  if (!db) {
    const target = join(root, 'orbit.db');
    const stat = lstatSync(target);
    assert.ok(stat.isFile() && stat.nlink === 1, 'unsafe candidate file');
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = lstatSync(target + suffix, { throwIfNoEntry: false });
      if (sidecar) assert.ok(sidecar.isFile() && sidecar.nlink === 1, 'unsafe candidate sidecar');
    }
    const Driver = engine === 'builtin' ? DatabaseSync : createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH);
    db = new Driver(target);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;' +
      'PRAGMA busy_timeout=50; PRAGMA wal_autocheckpoint=1000;');
    configuration();
    protectLegacyRows(db);
  }
  opened.add(label);
  return {
    run, prepare,
    getRowsModified: () => db.prepare('SELECT changes() AS n').get().n,
    persist: checkTransaction,
    export() { throw new Error('Use an exclusive online snapshot'); },
    openCopy() { throw new Error('No per-store native backup'); },
    close() { throw new Error('Shared connection'); },
  };
}

export function inspect() {
  assert.equal(opened.size, stores.length);
  assert.equal(frames.length, 0);
  assert.equal(metrics.legacyPragmas, 1);
  checkTransaction();
  return { ...configuration(), ...metrics };
}

export function interruptNextCommit(operationId) {
  inspect();
  assert.ok(operationId && !failBeforeCommit);
  failBeforeCommit = operationId;
}

export function loseNextResponse(operationId) {
  inspect();
  assert.ok(operationId && !loseReceipt);
  loseReceipt = operationId;
}

export async function onlineSnapshot(destination) {
  assertExclusiveStorageAccess();
  inspect();
  assert.equal(existsSync(destination), false);
  if (engine === 'builtin') await backup(db, destination);
  else await db.backup(destination);
}

export function shutdown() {
  try { db?.close(); }
  finally { hooks?.deregister(); }
}
