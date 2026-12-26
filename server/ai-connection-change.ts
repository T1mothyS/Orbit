import { createHash } from 'node:crypto';
import { isByokProvider, type ByokProvider } from '../src/utils/ai-selection.js';
import { queryAll, queryOne, run } from './database/connection.js';
import {
  discardSecretStage, loadSecret, prepareSecret, publishSecret, removeMatchingSecret, stagedSecretOwner, vaultFileDigest, type SecretStage,
} from './orbit-credential-vault.js';
import { assertPersistenceReady, assertStoreChangeAllowed, DurabilityUnknown, withPersistenceTransaction } from './persistence.js';
import { validDigest } from './persistence-files.js';
import { assertWritable } from './runtime/maintenance.js';

export class AiConnectionError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export const legacyConnectionId = (userId: string, slot: ByokProvider) =>
  'legacy-' + createHash('sha256').update(userId + '\0' + slot).digest('hex').slice(0, 32);
export const vaultOwner = (userId: string, id: string) => userId + ':' + id;

interface Identity {
  id: string; user_id: string; legacy_slot: ByokProvider | null; credential_version: string;
}
type Entry = Identity & { vault_transition: string | null };
type Change = Identity & { before: string | null } & (
  | { phase: 'create' | 'rotate' | 'install'; after: string; stage?: SecretStage }
  | { phase: 'delete'; legacy: string | null }
);
const scope = 'ai-conn';
const invalid = () => new AiConnectionError('连接的凭据状态无法核实，请核对后重试', 503);
const nullableDigest = (value: unknown) => value === null || validDigest(value);

function decode(row: Entry): Change {
  const change = JSON.parse(row.vault_transition!) as Change;
  if (change.id !== row.id || change.user_id !== row.user_id || change.credential_version !== row.credential_version ||
      change.legacy_slot !== row.legacy_slot || !nullableDigest(change.before) ||
      (row.legacy_slot !== null && (!isByokProvider(row.legacy_slot) || row.id !== legacyConnectionId(row.user_id, row.legacy_slot)))) {
    throw invalid();
  }
  if (change.phase === 'delete') {
    if (!nullableDigest(change.legacy) || (!change.legacy_slot && change.legacy !== null)) throw invalid();
  } else if (!['create', 'rotate', 'install'].includes(change.phase) || !validDigest(change.after) ||
      (change.phase === 'create' && change.before !== null) || (change.stage !== undefined && (
        change.phase === 'install' || !change.stage || typeof change.stage.identity !== 'string' ||
        !/^-?\d+:\d+:-?\d+$/.test(change.stage.identity) ||
        !Number.isSafeInteger(change.stage.bytes) || change.stage.bytes <= 0
      ))) throw invalid();
  return change;
}

export function credentialOwners(row: Entry): string[] {
  const owner = vaultOwner(row.user_id, row.id);
  if (row.vault_transition === null) return [owner];
  const change = decode(row);
  return change.phase === 'delete' ? [owner] : [owner, stagedSecretOwner(owner, change.after)];
}

// A local short write can be recognized by its original file identity only.
// A restore creates new files, so do not publish such a snapshot. This check
// is read-only and runs with the snapshot's exclusive storage permit.
export function assertConnectionSnapshotPortable() {
  const pending = queryAll<Entry>(`SELECT id,user_id,legacy_slot,credential_version,vault_transition
    FROM ai_connections WHERE vault_transition IS NOT NULL`);
  for (const row of pending) {
    try {
      const change = decode(row);
      const owner = vaultOwner(row.user_id, row.id);
      const current = vaultFileDigest(scope, owner);
      if (change.phase === 'delete') {
        if (current !== null && current !== change.before) throw invalid();
        if (change.legacy_slot) {
          const legacy = vaultFileDigest('byok-' + change.legacy_slot, row.user_id);
          if (legacy !== null && legacy !== change.legacy) throw invalid();
        }
        continue;
      }
      const staged = vaultFileDigest(scope, stagedSecretOwner(owner, change.after));
      const installed = current === change.after && staged === null;
      if (change.phase === 'install') {
        if (installed || (current === change.before && staged === change.after)) continue;
      } else {
        if (current === change.before && (staged === null || staged === change.after)) continue;
        if (change.phase === 'rotate' && change.legacy_slot && change.before === null && installed) continue;
      }
      throw invalid();
    } catch {
      throw new Error('连接凭据暂存状态无法迁移，请先在原目录核对并恢复连接后重试备份');
    }
  }
}

// The file stage must never escape an outer savepoint. A transition always
// has its own durable preparation and decision at the top level.
function checkWriter() {
  assertStoreChangeAllowed();
  assertPersistenceReady();
  assertWritable();
}

function mark(row: Identity, change: Change, previous: string | null = null) {
  const text = JSON.stringify(change);
  const result = run(`UPDATE ai_connections SET vault_transition=?
    WHERE id=? AND user_id=? AND credential_version=? AND legacy_slot IS ? AND vault_transition IS ?`,
  [text, row.id, row.user_id, row.credential_version, row.legacy_slot, previous]);
  if (result.changes !== 1) throw invalid();
  return text;
}

// Only a decided install may replace a live file. First migration from a
// legacy-only key can populate an empty destination before the SQL decision.
// The row still selects the previous version until that decision is durable.
export function finishConnectionChange(row: Entry) {
  checkWriter();
  try {
    const change = decode(row);
    const live = queryOne(`SELECT 1 FROM ai_connections
      WHERE id=? AND user_id=? AND credential_version=? AND legacy_slot IS ? AND vault_transition=?`,
    [row.id, row.user_id, row.credential_version, row.legacy_slot, row.vault_transition]);
    if (!live) throw invalid();
    const owner = vaultOwner(row.user_id, row.id);
    if (change.phase === 'delete') {
      if (change.legacy_slot) removeMatchingSecret('byok-' + change.legacy_slot, row.user_id, change.legacy);
      removeMatchingSecret(scope, owner, change.before);
    } else if (change.phase === 'install') {
      publishSecret(scope, owner, change.before, change.after);
      const sealed = loadSecret<{ current: { version: string } }>(scope, owner);
      if (sealed?.current?.version !== row.credential_version) throw invalid();
    } else {
      const pending = stagedSecretOwner(owner, change.after);
      const actual = vaultFileDigest(scope, owner);
      if (change.phase === 'rotate' && row.legacy_slot && change.before === null && actual === change.after) {
        if (vaultFileDigest(scope, pending) !== null) throw invalid();
        removeMatchingSecret(scope, owner, change.after);
      } else {
        if (actual !== change.before) throw invalid();
        discardSecretStage(scope, owner, change.after, change.stage);
      }
    }
    const action = change.phase === 'delete' || change.phase === 'create'
      ? 'DELETE FROM ai_connections' : 'UPDATE ai_connections SET vault_transition=NULL';
    withPersistenceTransaction(() => {
      const result = run(action + ' WHERE id=? AND user_id=? AND credential_version=? AND vault_transition=?',
        [row.id, row.user_id, row.credential_version, row.vault_transition]);
      if (result.changes !== 1) throw invalid();
    });
  } catch (error) {
    if (error instanceof DurabilityUnknown) throw error;
    throw invalid();
  }
}

export function replaceConnectionKey(row: Identity, previousVersion: string | undefined, payload: unknown,
  save: (preparing: boolean) => void) {
  checkWriter();
  const owner = vaultOwner(row.user_id, row.id);
  const { before, after, stage } = prepareSecret(scope, owner, payload);
  const creating = previousVersion === undefined;
  if (creating && before !== null) throw invalid();
  const prior = { ...row, credential_version: previousVersion ?? row.credential_version };
  const reservation: Change = { ...prior, before, after, phase: creating ? 'create' : 'rotate' };
  let prepared = withPersistenceTransaction(() => {
    if (creating) save(true);
    return mark(prior, reservation);
  });
  let decision: string;
  try {
    stage(identity => {
      prepared = withPersistenceTransaction(() => mark(prior, { ...reservation, stage: identity }, prepared));
    });
    // The older reader reimports a stale slot if it sees the new version
    // before the first modern file. Publish both versions first in that case.
    if (row.legacy_slot && !creating && before === null) publishSecret(scope, owner, before, after);
    decision = withPersistenceTransaction(() => {
      save(false);
      return mark(row, { ...row, before, after, phase: 'install' }, prepared);
    });
  } catch (error) {
    if (error instanceof DurabilityUnknown) throw error;
    finishConnectionChange({ ...prior, vault_transition: prepared });
    throw new AiConnectionError('连接凭据未保存，请核对后重试', 503);
  }
  finishConnectionChange({ ...row, vault_transition: decision });
}

export function retireConnectionKey(row: Identity, clearReferences: () => void) {
  checkWriter();
  const { id, user_id, legacy_slot, credential_version } = row;
  const change: Change = {
    id, user_id, legacy_slot, credential_version, phase: 'delete',
    before: vaultFileDigest(scope, vaultOwner(user_id, id)),
    legacy: legacy_slot ? vaultFileDigest('byok-' + legacy_slot, user_id) : null,
  };
  const decision = withPersistenceTransaction(() => {
    clearReferences();
    run('UPDATE ai_connections SET enabled=0 WHERE id=? AND user_id=?', [id, user_id]);
    return mark(row, change);
  });
  finishConnectionChange({ ...row, vault_transition: decision });
}
