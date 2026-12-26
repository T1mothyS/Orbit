import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { measureRequestPhase } from './request-timing.js';

export type CommitState = 'uncommitted' | 'committed' | 'durability_unknown';

export class DurabilityUnknown extends Error {
  readonly code = 'ORBIT_DURABILITY_UNKNOWN';
  readonly state = 'durability_unknown';

  constructor(cause: unknown, readonly operationId?: string, message = '无法确认操作是否已持久化。请在恢复后查核原操作 ID。') {
    super(message, { cause });
  }
}

export function digestBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function digestFile(file: string): string {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (let size: number; (size = fs.readSync(fd, buffer, 0, buffer.length, null)); ) hash.update(buffer.subarray(0, size));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

export const validDigest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function pathEntryExists(file: string): boolean {
  try { fs.lstatSync(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function syncPath(target: string, directory = false): void {
  // Node on Windows does not open directory handles for fsync. Keep its
  // process-crash recovery protocol, with no claim about power-loss durability.
  if (directory && process.platform === 'win32') return;
  const fd = fs.openSync(target, 'r');
  try { measureRequestPhase('syncMs', () => fs.fsyncSync(fd)); }
  finally { fs.closeSync(fd); }
}

export function syncParent(target: string): void { syncPath(path.dirname(target), true); }

export function replaceFile(target: string, bytes: Uint8Array, verifyTemporary?: (temporary: string) => void): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.pending-${randomUUID()}`;
  let fd: number | undefined;
  let published = false;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    const file = fd;
    measureRequestPhase('writeMs', () => fs.writeFileSync(file, bytes));
    measureRequestPhase('syncMs', () => fs.fsyncSync(file));
    fd = undefined;
    fs.closeSync(file);
    verifyTemporary?.(temporary);
    fs.renameSync(temporary, target);
    published = true;
    syncParent(target);
  } catch (error) {
    if (published) throw new DurabilityUnknown(error);
    throw error;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* Keep the original write error. */ }
    }
    if (!published) {
      try { fs.unlinkSync(temporary); } catch { /* A staging file never decides commit. */ }
    }
  }
}

/** A failed unlink leaves the decision. Once unlinked, the parent must be flushed. */
export function removeDecision(file: string): void {
  fs.unlinkSync(file);
  try { syncParent(file); } catch (error) { throw new DurabilityUnknown(error); }
}
