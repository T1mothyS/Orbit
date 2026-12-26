import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  digestBytes, digestFile, DurabilityUnknown, pathEntryExists, removeDecision, replaceFile, syncPath, validDigest,
} from './persistence-files.js';

export const JOURNAL = '.persistence-undo.json';
export const WITNESS = '.persistence-undo.active';
export const DATABASES: ReadonlySet<string> = new Set(['chat.db', 'schedule.db', 'reminder.db', 'activity.db']);

type Entry = { before?: string; beforeDigest?: string; after: string };
type Decision = {
  version: 3; generation: string; operationId?: string; phase: 'prepared' | 'committed';
  files: Record<string, Entry>; preparedDigest?: string;
};
type Proof = { journal: string; digest: string; witness?: string };
type Change = { file: string; committed: Uint8Array; after: Uint8Array };
const witnessPath = (journal: string) => path.join(path.dirname(journal), WITNESS);

function checksum(record: Decision) {
  // The image bytes are checked against beforeDigest separately. Bind the entire
  // ordered inventory, even if several databases have identical contents.
  const entries = Object.entries(record.files).map(([name, file]) => [name, file.beforeDigest, file.after]);
  return digestBytes(Buffer.from(JSON.stringify([record.version, record.generation, record.operationId,
    record.phase, record.preparedDigest, entries])));
}

function encode(record: Decision) {
  return Buffer.from(JSON.stringify({ ...record, checksum: checksum(record) }));
}

function sqliteBytes(value: unknown): Buffer {
  if (typeof value !== 'string') throw new Error('持久化恢复数据不正确');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.subarray(0, 16).toString('binary') !== 'SQLite format 3\0' || bytes.toString('base64') !== value) {
    throw new Error('持久化恢复数据库不正确');
  }
  return bytes;
}

function fileDigest(file: string): string {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('持久化恢复目标不正确');
  return digestFile(file);
}

function checkLive(file: string, expected: string | null) {
  if (expected === null ? pathEntryExists(file) : fileDigest(file) !== expected) {
    throw new Error('持久化日志与数据库 ' + path.basename(file) + ' 不一致，拒绝启动');
  }
}

function checkStaged(file: string, expected: string) {
  if (fileDigest(file) !== expected) throw new Error('持久化暂存文件摘要不一致');
}

// A later, slower digest must not hide a change to an earlier file. This
// complements the single-writer lease, it cannot replace it.
function identity(file: string) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile()) throw new Error('持久化目标类型不正确');
  return [stat.dev, stat.ino, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function remember(files: string[]) {
  const signatures = files.map(identity);
  return () => {
    if (files.some((file, index) => identity(file) !== signatures[index])) {
      throw new Error('持久化复核期间文件发生变化');
    }
  };
}

// Store the prepared digest separately. A second name for the same inode
// would silently follow an in-place overwrite with an earlier valid record.
function checkDecision({ journal, digest, witness }: Proof) {
  const file = witnessPath(journal);
  const unchanged = remember(witness ? [journal, file] : [journal]);
  if (fileDigest(journal) !== digest) throw new Error('持久化决定与预期不一致');
  if (!witness) {
    if (pathEntryExists(file)) throw new Error('持久化在途见证冲突');
  } else if (fileDigest(file) !== digestBytes(Buffer.from(witness))) throw new Error('持久化决定与在途见证不一致');
  unchanged();
}

function verifyGroup(proof: Proof, targets: { file: string; final: string }[]) {
  const unchanged = remember(targets.map(item => item.file));
  for (const { file, final } of targets) checkLive(file, final);
  checkDecision(proof);
  unchanged();
  return unchanged;
}

function cleanup(proof: Proof, targets: { file: string; final: string }[], unchanged: () => void,
  tolerateRemovalFailure = false): boolean {
  function retire(file: string) {
    try { removeDecision(file); return true; }
    catch (error) {
      if (!tolerateRemovalFailure || (error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
      return false;
    }
  }
  unchanged();
  if (proof.witness) {
    if (!retire(witnessPath(proof.journal))) return false;
    verifyGroup({ ...proof, witness: undefined }, targets);
    unchanged();
  }
  return retire(proof.journal);
}

function requireKnown<T>(verify: () => T): T {
  try { return verify(); } catch (error) { throw new DurabilityUnknown(error); }
}

export function replaceDatabase(file: string, bytes: Uint8Array, expected = digestBytes(bytes), check?: () => void) {
  replaceFile(file, bytes, temporary => {
    checkStaged(temporary, expected);
    check?.();
  });
  requireKnown(() => checkLive(file, expected));
}

export function prepareUndo(directory: string, changes: Change[], operationId?: string) {
  if (!changes.length || new Set(changes.map(item => item.file)).size !== changes.length
      || changes.some(({ file }) => path.dirname(file) !== directory || !DATABASES.has(path.basename(file)))) {
    throw new Error('跨库目录或清单不一致');
  }
  const journal = path.join(directory, JOURNAL);
  const witness = witnessPath(journal);
  const empty = () => {
    if (pathEntryExists(journal) || pathEntryExists(witness)) throw new Error('持久化日志清理尚未完成');
  };
  requireKnown(empty);
  const record: Decision = {
    version: 3, generation: randomUUID(), phase: 'prepared', operationId,
    files: Object.fromEntries(changes.map(({ file, committed, after }) => {
      const beforeDigest = digestBytes(committed);
      requireKnown(() => checkLive(file, beforeDigest));
      const before = Buffer.from(committed.buffer, committed.byteOffset, committed.byteLength).toString('base64');
      return [path.basename(file), { before, beforeDigest, after: digestBytes(after) }];
    })),
  };
  const bytes = encode(record);
  const digest = digestBytes(bytes);
  const prepared: Proof = { journal, digest, witness: digest };
  const receipt = Object.fromEntries(Object.entries(record.files).map(([name, file]) => [name, { after: file.after }]));
  const decision = encode({ ...record, phase: 'committed', files: receipt, preparedDigest: digest });
  const committed: Proof = { journal, digest: digestBytes(decision), witness: digest };
  replaceFile(journal, bytes, temporary => {
    checkStaged(temporary, digest);
    requireKnown(empty);
  });
  requireKnown(() => {
    const evidence = Buffer.from(digest);
    replaceFile(witness, evidence, temporary => {
      checkStaged(temporary, digestBytes(evidence));
      checkDecision({ journal, digest });
    });
    checkDecision(prepared);
  });
  const targets = changes.map(({ file }) => ({ file, final: receipt[path.basename(file)].after }));
  let unchanged: (() => void) | undefined;
  return {
    commit() {
      for (const { file, after } of changes) {
        const entry = record.files[path.basename(file)];
        replaceDatabase(file, after, entry.after, () => requireKnown(() => {
          checkDecision(prepared);
          checkLive(file, entry.beforeDigest!);
        }));
      }
      replaceFile(journal, decision, temporary => {
        checkStaged(temporary, committed.digest);
        requireKnown(() => verifyGroup(prepared, targets));
      });
      unchanged = requireKnown(() => verifyGroup(committed, targets));
    },
    rollback() { recoverUndo(directory, prepared); },
    cleanup() {
      if (!unchanged) throw new Error('持久化提交尚未确认');
      checkDecision(committed);
      return cleanup(committed, targets, unchanged, true);
    },
  };
}

function exactFields(value: object, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('持久化记录包含意外字段');
}

export function recoverUndo(directory: string, expected?: Proof): void {
  const journal = path.join(directory, JOURNAL);
  const witnessed = pathEntryExists(witnessPath(journal));
  if (!pathEntryExists(journal)) {
    if (expected || witnessed) throw new Error('持久化在途决定缺失，拒绝启动');
    return;
  }
  if (expected) checkDecision(expected);
  if (!fs.lstatSync(journal).isFile()) throw new Error('持久化恢复记录不正确，拒绝启动');
  const source = fs.readFileSync(journal);
  const record = JSON.parse(source.toString('utf8'));
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('持久化恢复记录不正确，拒绝启动');
  const modern = 'version' in record;
  const v3 = record.version === 3;
  const committed = record.phase === 'committed';
  if (modern) {
    if ((!v3 && record.version !== 2) || !['prepared', 'committed'].includes(record.phase)
      || typeof record.generation !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(record.generation)
      || ('operationId' in record && typeof record.operationId !== 'string')) throw new Error('持久化提交代次不正确');
    exactFields(record, ['version', 'generation', 'operationId', 'phase', 'files',
      ...(v3 ? ['checksum'] : []), ...(v3 && committed ? ['preparedDigest'] : [])]);
    if (v3 && committed && !validDigest(record.preparedDigest)) throw new Error('持久化提交缺少在途摘要');
  }
  if (!v3 && witnessed) throw new Error('持久化在途见证与旧版日志冲突');
  const files = modern ? record.files : record;
  if (!files || typeof files !== 'object' || Array.isArray(files) || !Object.keys(files).length ||
      Object.keys(files).some(name => !DATABASES.has(name))) throw new Error('持久化恢复记录不正确，拒绝启动');

  // Validate every image and the complete decision before changing any path.
  const entries = Object.entries(files).map(([name, value]) => {
    const file = path.join(directory, name);
    const actual = pathEntryExists(file) ? fileDigest(file) : null;
    if (!modern) {
      const before = sqliteBytes(value);
      return { file, before, actual, final: digestBytes(before) };
    }
    const entry = value as Entry | null;
    if (!entry || !validDigest(entry.after)) throw new Error('持久化提交摘要不正确');
    exactFields(entry, committed ? ['after'] : ['after', 'before', 'beforeDigest']);
    if (committed) {
      if (actual !== entry.after) throw new Error('持久化日志与数据库 ' + name + ' 不一致，拒绝启动');
      return { file, before: null, actual, final: entry.after };
    }
    const before = sqliteBytes(entry.before);
    const old = digestBytes(before);
    if (entry.beforeDigest !== old) throw new Error('持久化日志的 ' + name + ' 撤回镜像摘要不一致');
    if (actual !== old && (actual !== entry.after || (v3 && !witnessed))) {
      throw new Error('持久化日志与数据库 ' + name + ' 不一致，拒绝启动');
    }
    return { file, before: actual === old ? null : before, actual, final: old };
  });
  if (v3 && (record.checksum !== checksum(record) || !source.equals(Buffer.from(JSON.stringify(record))))) {
    throw new Error('持久化日志整代校验失败');
  }
  const digest = digestBytes(source);
  const proof: Proof = { journal, digest,
    witness: witnessed ? (committed ? record.preparedDigest : digest) : undefined };
  if (expected && digest !== expected.digest) throw new Error('持久化回滚决定不一致');
  checkDecision(proof);
  syncPath(directory, true);
  for (const { file, before, actual, final } of entries) {
    if (before) replaceDatabase(file, before, final, () => {
      checkDecision(proof);
      checkLive(file, actual);
    });
  }
  cleanup(proof, entries, verifyGroup(proof, entries));
}
