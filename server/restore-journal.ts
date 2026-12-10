import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { digestBytes, removeDecision, syncPath, validDigest } from './persistence-files.js';

export const SYSTEM_RESTORE_JOURNAL = '.system-restore.json';
const allowed = new Set(['chat.db', 'schedule.db', 'reminder.db', 'activity.db', 'attachments', 'daily-report-media', 'caldav-bridge', '.orbit-secrets']);
const required = ['chat.db', 'schedule.db', 'reminder.db', 'activity.db', 'attachments'];
const idPattern = /^[0-9a-f-]{36}$/;
type LegacyRestoreEntry = { target: string; previous: string; existed: boolean };
export type RestoreEntry = LegacyRestoreEntry & { before: string | null; after: string };
export type RestoreJournal = { version: 2; operationId: string; phase: 'prepared' | 'committed'; entries: RestoreEntry[] };

function statIfPresent(file: string) {
  try { return fs.lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Flush children before their directory entries. Hash both shape and content. */
export function restoreFingerprint(file: string, flush = false): string | null {
  const stat = statIfPresent(file);
  if (!stat) return null;
  if (stat.isFile()) {
    if (flush) syncPath(file);
    const hash = createHash('sha256').update('file\0');
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      for (let size: number; (size = fs.readSync(fd, buffer, 0, buffer.length, null)); ) hash.update(buffer.subarray(0, size));
    } finally { fs.closeSync(fd); }
    return hash.digest('hex');
  }
  if (!stat.isDirectory()) throw new Error('全站恢复文件类型不正确');
  const entries = fs.readdirSync(file).sort().map(name => {
    const hash = restoreFingerprint(path.join(file, name), flush);
    if (!hash) throw new Error('全站恢复文件清单发生变化');
    return [name, hash];
  });
  if (flush) syncPath(file, true);
  return digestBytes(Buffer.from('directory\0' + JSON.stringify(entries)));
}

export function recoverSystemRestore(directory: string): void {
  const marker = path.join(directory, SYSTEM_RESTORE_JOURNAL);
  const stat = statIfPresent(marker);
  if (!stat) return;
  if (!stat.isFile()) throw new Error('全站恢复记录不正确');
  const record = JSON.parse(fs.readFileSync(marker, 'utf8'));
  const modern = !Array.isArray(record);
  if (modern && (record?.version !== 2 || !idPattern.test(record.operationId) ||
    !['prepared', 'committed'].includes(record.phase))) throw new Error('全站恢复代次不正确');
  const entries: RestoreEntry[] = modern ? record.entries : record;
  if (!Array.isArray(entries) || !entries.length) throw new Error('全站恢复记录不正确');

  const seen = new Set<string>();
  const actions = entries.map(entry => {
    if (!entry || !allowed.has(entry.target) || seen.has(entry.target) || typeof entry.previous !== 'string'
      || !entry.previous.startsWith(`.${entry.target}.pre-restore-`) || path.basename(entry.previous) !== entry.previous
      || typeof entry.existed !== 'boolean') throw new Error('全站恢复记录包含非法路径');
    seen.add(entry.target);
    const target = path.join(directory, entry.target);
    const previous = path.join(directory, entry.previous);
    if (!modern) {
      const saved = restoreFingerprint(previous);
      if (entry.existed && !saved && !statIfPresent(target)) throw new Error(`恢复所需的 ${entry.target} 与恢复副本均缺失`);
      return { name: entry.target, target, previous, copy: !!saved, discard: !!saved || !entry.existed };
    }
    if (!idPattern.test(entry.previous.split('.pre-restore-').at(-1)!) || !validDigest(entry.after)
        || (entry.existed ? !validDigest(entry.before) : entry.before !== null)) throw new Error('全站恢复摘要不正确');
    const actual = restoreFingerprint(target);
    if (record.phase === 'committed') {
      if (actual !== entry.after) throw new Error(`已提交的全站恢复与 ${entry.target} 不一致`);
      return { name: entry.target, target, previous, copy: false, discard: false };
    }
    const saved = restoreFingerprint(previous);
    if ((actual !== null && actual !== entry.before && actual !== entry.after)
      || (saved !== null && saved !== entry.before)
      || (entry.existed && actual !== entry.before && saved !== entry.before)) {
      throw new Error(`全站恢复记录与 ${entry.target} 不一致`);
    }
    const needsUndo = actual !== entry.before;
    return { name: entry.target, target, previous, copy: needsUndo && entry.existed, discard: needsUndo };
  });
  if (modern && required.some(name => !seen.has(name))) throw new Error('全站恢复记录缺少目标');
  syncPath(directory, true);
  const discarded: string[] = [];
  for (const action of actions) {
    if (!action.discard) continue;
    let staged: string | undefined;
    if (action.copy) {
      staged = path.join(directory, `.${action.name}.restore-${randomUUID()}`);
      fs.cpSync(action.previous, staged, { recursive: true, errorOnExist: true, force: false });
      restoreFingerprint(staged, true);
      syncPath(directory, true);
    }
    if (statIfPresent(action.target)) {
      const oldTarget = path.join(directory, `.${action.name}.restore-${randomUUID()}`);
      fs.renameSync(action.target, oldTarget);
      discarded.push(oldTarget);
    }
    if (staged) fs.renameSync(staged, action.target);
    syncPath(directory, true);
  }
  removeDecision(marker);
  // Recovery copies stay available while the journal could still reappear.
  for (const file of discarded) {
    try { fs.rmSync(file, { recursive: true, force: true }); } catch { /* Retain for inspection. */ }
  }
}
