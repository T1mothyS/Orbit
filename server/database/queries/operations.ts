import { createHash } from 'node:crypto';
import { queryOne, run } from '../connection.js';
import type { CommitState } from '../../persistence-files.js';

export type OperationReceipt = { result: string; state: Exclude<CommitState, 'durability_unknown'>; input_digest: string | null };

export const COMMIT_OPERATION_SQL = `INSERT INTO operation_results
  (user_id,scope,operation_id,result,created_at,state,input_digest) VALUES (?,?,?,?,?,'committed',?)
  ON CONFLICT(user_id,scope,operation_id) DO UPDATE SET result=excluded.result,state='committed'
  WHERE operation_results.state='uncommitted' AND operation_results.input_digest=excluded.input_digest`;

export function getOperationReceipt(userId: string, scope: string, operationId: string): OperationReceipt | undefined {
  return queryOne<OperationReceipt>(`SELECT result,state,input_digest FROM operation_results
    WHERE user_id = ? AND scope = ? AND operation_id = ?`, [userId, scope, operationId]);
}

export function getOperationResult(userId: string, scope: string, operationId: string): unknown | undefined {
  const row = getOperationReceipt(userId, scope, operationId);
  return row?.state === 'committed' ? JSON.parse(row.result) : undefined;
}

export function reserveOperation(userId: string, scope: string, operationId: string, inputDigest: string): void {
  run(`INSERT INTO operation_results (user_id,scope,operation_id,result,created_at,state,input_digest)
    VALUES (?,?,?,'null',?,'uncommitted',?)`, [userId, scope, operationId, new Date().toISOString(), inputDigest]);
}

export function saveOperationResult(userId: string, scope: string, operationId: string, result: unknown, inputDigest?: string): void {
  if (!run(COMMIT_OPERATION_SQL, [userId, scope, operationId, JSON.stringify(result), new Date().toISOString(), inputDigest ?? null]).changes) {
    throw new Error('无法提交操作回执');
  }
}

// Restoring an older personal backup cannot undo a mail handoff. Retain
// only a local denial, never an address, body, receipt or authority to send.
const manualMailScope = 'manual-digest-reservation';
function reservationKey(userId: string, operationId: string) {
  return createHash('sha256').update(JSON.stringify([userId, operationId])).digest('hex');
}

export function manualMailReserved(userId: string, operationId: string): boolean {
  return !!getOperationReceipt(userId, manualMailScope, reservationKey(userId, operationId));
}

export function reserveManualMail(userId: string, operationId: string) {
  saveOperationResult(userId, manualMailScope, reservationKey(userId, operationId), true);
}

export function clearReplacedOperationResults(userId: string) {
  run('DELETE FROM operation_results WHERE user_id = ? AND scope <> ?', [userId, manualMailScope]);
}

// Account erasure removes all local operation data, including mail reservations.
export function deleteUserOperationResults(userId: string): void {
  run('DELETE FROM operation_results WHERE user_id = ?', [userId]);
}

export function updateCommittedOperationResult(userId: string, scope: string, operationId: string, inputDigest: string, result: unknown): void {
  if (run(`UPDATE operation_results SET result = ?
    WHERE user_id = ? AND scope = ? AND operation_id = ? AND input_digest = ? AND state = 'committed'`,
  [JSON.stringify(result), userId, scope, operationId, inputDigest]).changes !== 1) {
    throw new Error('无法更新已提交的操作回执');
  }
}
