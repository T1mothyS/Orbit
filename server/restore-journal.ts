import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { digestBytes, removeDecision, syncPath, validDigest } from './persistence-files.js';

export const SYSTEM_RESTORE_JOURNAL = '.system-restore.json';
const allowed = new Set(['chat.db', 'schedule.db', 'reminder.db', 'activity.db', 'attachments', 'daily-report-media', 'caldav-bridge', '.orbit-secrets']);
const required = ['chat.db', 'schedule.db', 'reminder.db', 'activity.db', 'attachments'];
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type LegacyRestoreEntry = { target: string; previous: string; existed: boolean };
export type RestoreEntry = LegacyRestoreEntry & { before: string | null; after: string };
type Decision = {
  version: 3;
  operationId: string;
  generation: string;
  archiveVersion: 1 | 2;
  phase: 'prepared' | 'committed';
  entries: RestoreEntry[];
};

// Cover the entire decision, including the archive format. Entry fingerprints
// alone cannot distinguish a dropped optional target from an old v1 layout.
function checksum({ version, operationId, generation, archiveVersion, phase, entries }: Decision): string {
  return digestBytes(Buffer.from(JSON.stringify([version, operationId, generation, archiveVersion, phase, entries])));
}

function checkEntries(entries: LegacyRestoreEntry[], generation?: string, archiveVersion?: 1 | 2) {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || !allowed.has(entry.target) || seen.has(entry.target)
      || typeof entry.previous !== 'string' || typeof entry.existed !== 'boolean') {
      throw new Error('全站恢复记录包含非法路径');
    }
    const prefix = `.${entry.target}.pre-restore-`;
    generation ??= entry.previous.slice(prefix.length);
    if (!idPattern.test(generation) || entry.previous !== prefix + generation) {
      throw new Error('全站恢复副本代次不一致');
    }
    seen.add(entry.target);
  }
  const full = archiveVersion === 2 || seen.has('.orbit-secrets');
  if (archiveVersion === 1 && full) throw new Error('旧版全站恢复记录包含凭据目录');
  if ((full ? [...allowed] : required).some(name => !seen.has(name))) throw new Error('全站恢复记录缺少目标');
  return { generation, seen };
}

function checkDigests(entries: RestoreEntry[]) {
  for (const entry of entries) {
    if (!validDigest(entry.after) || (entry.existed ? !validDigest(entry.before) : entry.before !== null)) {
      throw new Error('全站恢复摘要不正确');
    }
  }
}

function checkDecision(input: Decision) {
  if (typeof input.generation !== 'string' || !idPattern.test(input.generation)
    || typeof input.operationId !== 'string' || !idPattern.test(input.operationId)
    || ![1, 2].includes(input.archiveVersion) || !['prepared', 'committed'].includes(input.phase)) {
    throw new Error('全站恢复代次不正确');
  }
}

export function encodeRestoreDecision(input: Omit<Decision, 'version'>): Buffer {
  const decision: Decision = { ...input, version: 3 };
  checkDecision(decision);
  checkEntries(input.entries, input.generation, input.archiveVersion);
  checkDigests(input.entries);
  return Buffer.from(JSON.stringify({ ...decision, checksum: checksum(decision) }));
}

function directoryFingerprint(entries: string[][]) {
  return digestBytes(Buffer.from('directory\0' + JSON.stringify(entries)));
}

// Derive expected bytes and shape from the decoded archive, including deliberate
// changes to the chat database and bridge control. Never trust a short write as truth.
export function restoreImagePlan(directory: string) {
  const files = new Map<string, string>();
  const folders = new Map<string, Set<string>>();
  function add(file: string, bytes: Uint8Array | string) {
    if (!file.startsWith(directory + path.sep) || file !== path.resolve(file) || files.has(file)) {
      throw new Error('全站恢复暂存路径不正确');
    }
    files.set(file, createHash('sha256').update('file\0').update(bytes).digest('hex'));
    for (let name = file; path.dirname(name) !== directory; name = path.dirname(name)) {
      const parent = path.dirname(name);
      if (!folders.has(parent)) folders.set(parent, new Set());
      folders.get(parent)!.add(path.basename(name));
    }
  }
  function fingerprint(file: string): string {
    if (files.has(file)) return files.get(file)!;
    return directoryFingerprint([...(folders.get(file) ?? [])].sort().map(name => [name, fingerprint(path.join(file, name))]));
  }
  return { add, fingerprint };
}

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
  return directoryFingerprint(entries);
}

// Startup with no pending operation is a no-op. An active attempt, however,
// must never roll back or overwrite a missing or substituted decision.
export function readRestoreDecision(directory: string, expected?: Buffer): Buffer | undefined {
  const conflict = path.join(directory, '.system-restore.conflict.json');
  if (statIfPresent(conflict)) throw new Error('全站恢复记录冲突，须保留现场人工复核');
  const marker = path.join(directory, SYSTEM_RESTORE_JOURNAL);
  try {
    const stat = statIfPresent(marker);
    if (!stat && !expected) return;
    if (stat && !stat.isFile()) throw new Error('全站恢复记录不正确');
    const bytes = stat && fs.readFileSync(marker);
    if (!bytes || (expected && !bytes.equals(expected))) throw new Error('全站恢复记录与本次决定不一致');
    return bytes;
  } catch (error) {
    if (expected) {
      // A failed/partial evidence write also leaves a blocking file. Never
      // overwrite the on-disk decision, even if it belongs to another attempt.
      fs.writeFileSync(conflict, expected, { flag: 'wx', mode: 0o600 });
      syncPath(conflict);
      syncPath(directory, true);
    }
    throw error;
  }
}

export function recoverSystemRestore(directory: string, expected?: Buffer): void {
  const marker = path.join(directory, SYSTEM_RESTORE_JOURNAL);
  const bytes = readRestoreDecision(directory, expected);
  if (!bytes) return;
  const record = JSON.parse(bytes.toString('utf8'));
  const modern = !Array.isArray(record);
  if (modern && (![2, 3].includes(record?.version) || typeof record.operationId !== 'string' || !idPattern.test(record.operationId) ||
    !['prepared', 'committed'].includes(record.phase))) throw new Error('全站恢复代次不正确');
  const entries: RestoreEntry[] = modern ? record.entries : record;
  if (!Array.isArray(entries) || !entries.length) throw new Error('全站恢复记录不正确');
  if (record.version === 3) {
    checkDecision(record);
    if (!validDigest(record.checksum) || record.checksum !== checksum(record)) {
      throw new Error('全站恢复记录校验失败');
    }
  } else if (modern && ('checksum' in record || 'archiveVersion' in record || 'generation' in record)) {
    throw new Error('全站恢复代次不正确');
  }

  const { generation, seen } = checkEntries(entries, record.generation ?? record.operationId, record.archiveVersion);
  if (modern) checkDigests(entries);
  for (const name of allowed) {
    if (seen.has(name)) continue;
    // An old decision has no archive discriminator. If an undeclared live
    // directory is present we cannot tell a legitimate v1 exclusion from loss.
    if (record.version !== 3 && statIfPresent(path.join(directory, name))) {
      throw new Error('全站恢复记录缺少目标，旧版目录归属须人工复核');
    }
    if (['pre-restore', 'restore'].some(kind => statIfPresent(path.join(directory, `.${name}.${kind}-${generation}`)))) {
      throw new Error('全站恢复记录缺少目标');
    }
  }
  const actions = entries.map(entry => {
    const target = path.join(directory, entry.target);
    const previous = path.join(directory, entry.previous);
    if (!modern) {
      if (Object.keys(entry).some(key => !['target', 'previous', 'existed'].includes(key))) {
        throw new Error('旧版全站恢复记录格式不正确');
      }
      const saved = restoreFingerprint(previous);
      const staging = path.join(directory, `.${entry.target}.restore-${generation}`);
      if (!entry.existed && (saved || (statIfPresent(target) && statIfPresent(staging)))) {
        throw new Error('旧版全站恢复副本与原始状态矛盾');
      }
      let expected = saved;
      if (entry.existed && !saved) {
        expected = restoreFingerprint(target);
        if (!expected || !restoreFingerprint(staging)) {
          throw new Error('旧版全站恢复副本缺失，无法确认原始状态');
        }
      }
      return { name: entry.target, target, previous, expected, copy: !!saved, discard: !!saved || !entry.existed };
    }
    const actual = restoreFingerprint(target);
    if (record.phase === 'committed') {
      if (actual !== entry.after) throw new Error(`已提交的全站恢复与 ${entry.target} 不一致`);
      return { name: entry.target, target, previous, expected: entry.after, copy: false, discard: false };
    }
    const saved = restoreFingerprint(previous);
    if ((actual !== null && actual !== entry.before && actual !== entry.after)
      || (saved !== null && saved !== entry.before)
      || (entry.existed && actual !== entry.before && saved !== entry.before)) {
      throw new Error(`全站恢复记录与 ${entry.target} 不一致`);
    }
    const needsUndo = actual !== entry.before;
    return { name: entry.target, target, previous, expected: entry.before, copy: needsUndo && entry.existed, discard: needsUndo };
  });
  syncPath(directory, true);
  const discarded: string[] = [];
  for (const action of actions) {
    if (!action.discard) continue;
    let staged: string | undefined;
    if (action.copy) {
      staged = path.join(directory, `.${action.name}.restore-${randomUUID()}`);
      fs.cpSync(action.previous, staged, { recursive: true, errorOnExist: true, force: false });
      const copied = restoreFingerprint(staged, true);
      if (!copied || copied !== action.expected) throw new Error('全站恢复暂存副本与原件不一致');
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
  for (const action of actions) {
    if (restoreFingerprint(action.target) !== action.expected) {
      throw new Error(`全站恢复完成前复核失败 ${action.name}`);
    }
  }
  readRestoreDecision(directory, bytes);
  removeDecision(marker);
  // The old array format cannot prove what a displaced target contained.
  // Keep these inactive copies for inspection instead of deleting the only bytes.
  if (!modern) return;
  // Recovery copies stay available while the journal could still reappear.
  for (const file of discarded) {
    try { fs.rmSync(file, { recursive: true, force: true }); } catch { /* Retain for inspection. */ }
  }
}
