import type { Response } from 'express';
import { getOperationReceipt, reserveOperation, saveOperationResult } from './database/queries/operations.js';
import { DurabilityUnknown, withPersistenceTransaction } from './persistence.js';
import { digestBytes, validDigest } from './persistence-files.js';
import { assertTransactionScope, invokeSynchronous } from './runtime/synchronous-transaction.js';

export const SYSTEM_RESTORE_OWNER = '$system';
export const SYSTEM_RESTORE_SCOPE = 'system-restore';

export class OperationConflict extends Error {
  readonly code = 'ORBIT_OPERATION_CONFLICT';
  constructor(readonly operationId: string, message = '此操作 ID 已用于不同的输入') { super(message); }
}

export function operationDigest(input: unknown): string {
  const serialized = JSON.stringify(input, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return digestBytes(Buffer.from(serialized));
}

export function lookupOperation(userId: string, scope: string, operationId: string, inputDigest?: string) {
  assertTransactionScope();
  try {
    const receipt = getOperationReceipt(userId, scope, operationId);
    if (!receipt) return { state: 'durability_unknown' as const, operationId, recorded: false };
    if (!['uncommitted', 'committed'].includes(receipt.state) ||
      (receipt.input_digest !== null && !validDigest(receipt.input_digest)) ||
      (receipt.state === 'uncommitted' && (!receipt.input_digest || receipt.result !== 'null'))) throw new Error('操作回执损坏');
    if (inputDigest !== undefined) {
      if (!receipt.input_digest) throw new OperationConflict(operationId, '历史回执缺少输入摘要，请查核已有结果');
      if (inputDigest !== receipt.input_digest) throw new OperationConflict(operationId);
    }
    if (receipt.state === 'uncommitted') return { state: 'uncommitted' as const, operationId, recorded: true };
    return { state: 'committed' as const, operationId, recorded: true, result: JSON.parse(receipt.result) as unknown };
  } catch (error) {
    if (error instanceof OperationConflict) throw error;
    throw new DurabilityUnknown(error, operationId);
  }
}

export function prepareOperation(userId: string, scope: string, operationId: string, inputDigest: string) {
  if (!validDigest(inputDigest)) throw new Error('操作输入摘要不正确');
  const receipt = lookupOperation(userId, scope, operationId, inputDigest);
  if (!receipt.recorded) {
    withPersistenceTransaction(() => reserveOperation(userId, scope, operationId, inputDigest), operationId);
  }
  return receipt;
}

export function executeOnce<T>(userId: string, scope: string, operationId: string, execute: () => T, inputDigest?: string): T {
  const receipt = inputDigest === undefined
    ? lookupOperation(userId, scope, operationId)
    : prepareOperation(userId, scope, operationId, inputDigest);
  if (receipt.state === 'committed') return receipt.result as T;
  return withPersistenceTransaction(() => {
    const result = invokeSynchronous(execute);
    saveOperationResult(userId, scope, operationId, result, inputDigest);
    return result;
  }, operationId);
}

export function sendOperationError(res: Response, error: unknown): boolean {
  if (!(error instanceof DurabilityUnknown || error instanceof OperationConflict)) return false;
  if (!res.headersSent && !res.destroyed) {
    res.set('Cache-Control', 'no-store').status(error instanceof OperationConflict ? 409 : 503).json({
      error: error.message, code: error.code, operationId: error.operationId,
      state: error instanceof DurabilityUnknown ? error.state : 'conflict',
    });
  }
  return true;
}

export function sendOperationStatus(res: Response, userId: string, scope: string, operationId: string): void {
  try {
    const { recorded: _recorded, ...receipt } = lookupOperation(userId, scope, operationId);
    res.set('Cache-Control', 'no-store').json(receipt);
  } catch (error) {
    if (!sendOperationError(res, error)) throw error;
  }
}
