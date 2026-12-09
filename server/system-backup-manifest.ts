import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { archivedBridgeFile } from './caldav-control.js';
import { assertIndependentBackupKeys, assertVaultBackupProof, createVaultBackupProof } from './orbit-credential-vault.js';

export const SYSTEM_BACKUP_VERSION = 2;
export const SYSTEM_DATABASES = ['chat.db', 'schedule.db', 'reminder.db', 'activity.db'] as const;
export const VAULT_DIRECTORY = '.orbit-secrets';

export interface ArchivedFile { relativePath: string; base64: string }
export interface SystemBackupContent {
  databases: Record<string, string>;
  files: ArchivedFile[];
  dailyReportMedia: ArchivedFile[];
  caldavBridge: Record<string, string>;
  vaultFiles: ArchivedFile[];
}

interface KeyReference { id: string; version: string }
interface ManifestEntry { path: string; size: number; sha256: string }
type VaultReference = KeyReference & { mode: 'text-sha256' | 'raw-base64'; proof: string };
export interface SystemBackupManifest {
  version: 1;
  snapshotId: string;
  backupKey: KeyReference;
  vaultKey: VaultReference | null;
  requiresLocalMailKey: boolean;
  files: ManifestEntry[];
}

const excludedDirectories = new Set(['backups', 'operations', 'migration-backups', 'pre-fix-backups', 'work-media-probe']);
const fileTrees = new Set(['attachments', 'daily-report-media']);
const vaultFile = (name: string) => /^[0-9a-f]{64}\.enc$/.test(name);
const keyLabel = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(value);

function keyReference(prefix: 'BACKUP' | 'ORBIT_CREDENTIALS', id: string): KeyReference {
  const reference = { id: process.env[prefix + '_KEY_ID'] ?? id, version: process.env[prefix + '_KEY_VERSION'] ?? '1' };
  if (!keyLabel(reference.id) || !keyLabel(reference.version)) throw new Error('备份密钥标识或版本不正确');
  return reference;
}

function assertKeyReference(actual: KeyReference | undefined, expected: KeyReference): void {
  if (!actual || actual.id !== expected.id || actual.version !== expected.version) {
    throw new Error('恢复配置中的密钥标识或版本与系统备份清单不一致');
  }
}

function portablePath(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.split('/').some(part => !part || part === '.' || part === '..'
    || /[\\<>:"|?*\u0000-\u001f\u007f]|[. ]$|^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('系统备份包含不可移植的文件路径');
  }
}

function base64Bytes(value: unknown): Buffer {
  if (typeof value !== 'string') throw new Error('系统备份文件内容不正确');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('系统备份文件编码不正确');
  return bytes;
}

function contentEntries(content: SystemBackupContent): ManifestEntry[] {
  const entries = new Map<string, ManifestEntry>();
  const directories = new Map<string, string>();
  const portableKey = (name: string) => name.normalize('NFC').toLowerCase();
  const add = (name: string, bytes: Buffer) => {
    portablePath(name);
    const folded = portableKey(name);
    if (entries.has(folded) || directories.has(folded)) throw new Error('系统备份包含冲突的文件路径');
    const parts = name.split('/');
    for (let index = 1; index < parts.length; index++) {
      const parent = parts.slice(0, index).join('/');
      const parentKey = portableKey(parent);
      const existing = directories.get(parentKey);
      if (entries.has(parentKey) || (existing && existing !== parent)) throw new Error('系统备份包含冲突的目录路径');
      directories.set(parentKey, parent);
    }
    entries.set(folded, { path: name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  };
  if (!content.databases || Object.keys(content.databases).length !== SYSTEM_DATABASES.length) throw new Error('系统备份数据库清单不完整');
  for (const name of SYSTEM_DATABASES) add(name, base64Bytes(content.databases[name]));
  for (const [directory, files] of [
    ['attachments', content.files], ['daily-report-media', content.dailyReportMedia], [VAULT_DIRECTORY, content.vaultFiles],
  ] as const) {
    if (!Array.isArray(files)) throw new Error('系统备份文件清单不完整');
    for (const file of files) {
      portablePath(file?.relativePath);
      if (directory === VAULT_DIRECTORY && !vaultFile(file.relativePath)) throw new Error('系统备份包含未声明的凭据文件');
      add(directory + '/' + file.relativePath, base64Bytes(file.base64));
    }
  }
  if (!content.caldavBridge || typeof content.caldavBridge !== 'object' || Array.isArray(content.caldavBridge)) {
    throw new Error('系统备份 CalDAV 文件清单不完整');
  }
  for (const [name, value] of Object.entries(content.caldavBridge)) {
    if (!archivedBridgeFile(name) || typeof value !== 'string' || Buffer.byteLength(value) > 1024 * 1024) throw new Error('CalDAV 备份结构不正确');
    JSON.parse(value);
    add('caldav-bridge/' + name, Buffer.from(value, 'utf8'));
  }
  return [...entries.values()].sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
}

// Enumerate persistent paths independently from the export routines before opening any of the files.
export function scanSystemBackupPaths(directory: string): Set<string> {
  const files = new Set<string>();
  const scan = (prefix: string) => {
    for (const entry of fs.readdirSync(path.join(directory, prefix), { withFileTypes: true })) {
      const name = entry.name;
      const relative = prefix ? prefix + '/' + name : name;
      if (!prefix && excludedDirectories.has(name) && entry.isDirectory()) continue;
      if (!prefix && /^application(?:\.\d+)?\.log$/.test(name) && entry.isFile()) continue;
      if (!prefix && /^\.(?:(?:chat|schedule|reminder|activity)\.db|attachments|daily-report-media|caldav-bridge|\.orbit-secrets)\.(?:pre-restore|restore)-[a-f0-9-]{36}$/.test(name)
        && (entry.isFile() || entry.isDirectory())) continue; // Inactive copies preserved by crash recovery.
      if (entry.isSymbolicLink()) throw new Error(`系统备份拒绝符号链接：${relative}`);
      if (!prefix && entry.isDirectory() && (fileTrees.has(name) || name === 'caldav-bridge' || name === VAULT_DIRECTORY)) {
        scan(relative);
      } else if (fileTrees.has(prefix.split('/')[0]) && entry.isDirectory()) {
        scan(relative);
      } else if (prefix === VAULT_DIRECTORY && name === 'key' && entry.isFile()) {
        continue; // Legacy local key remains outside the snapshot.
      } else if (entry.isFile() && (
        (!prefix && SYSTEM_DATABASES.some(database => database === name))
        || fileTrees.has(prefix.split('/')[0])
        || (prefix === VAULT_DIRECTORY && vaultFile(name))
        || (prefix === 'caldav-bridge' && archivedBridgeFile(name))
      )) {
        files.add(relative);
      } else {
        throw new Error(`系统备份发现未归类的运行文件：${relative}`);
      }
    }
  };
  if (!fs.lstatSync(directory).isDirectory()) throw new Error('系统备份的数据目录必须是真实目录');
  scan('');
  return files;
}

export interface BackupCredentialDependencies { workBuddy: boolean; localMail: boolean }

export function buildSystemBackupManifest(content: SystemBackupContent, paths: Set<string>, backupSecret: string,
  dependencies: BackupCredentialDependencies): SystemBackupManifest {
  const files = contentEntries(content);
  if (paths.size !== files.length || files.some(file => !paths.has(file.path))) {
    throw new Error('系统备份文件清单与数据目录不一致');
  }
  const snapshotId = randomUUID();
  const proof = createVaultBackupProof(snapshotId, content.vaultFiles.length > 0 || dependencies.workBuddy, backupSecret);
  return {
    version: 1,
    snapshotId,
    backupKey: keyReference('BACKUP', 'orbit-system-backup'),
    vaultKey: proof ? { ...keyReference('ORBIT_CREDENTIALS', 'orbit-credentials'), ...proof } : null,
    requiresLocalMailKey: dependencies.localMail,
    files,
  };
}

export function validateSystemBackupManifest(content: SystemBackupContent, manifest: SystemBackupManifest, backupSecret: string,
  dependencies: BackupCredentialDependencies): void {
  if (manifest?.version !== 1 || typeof manifest.snapshotId !== 'string' || !/^[a-f0-9-]{36}$/.test(manifest.snapshotId)
    || manifest.requiresLocalMailKey !== dependencies.localMail || !Array.isArray(manifest.files)) {
    throw new Error('系统备份缺少有效的 manifest');
  }
  const files = contentEntries(content);
  if (manifest.files.length !== files.length || files.some(({ path, size, sha256 }, index) => {
    const recorded = manifest.files[index];
    return recorded?.path !== path || recorded.size !== size || recorded.sha256 !== sha256;
  })) throw new Error('系统备份文件清单或校验值不一致');
  assertKeyReference(manifest.backupKey, keyReference('BACKUP', 'orbit-system-backup'));
  if (manifest.vaultKey) {
    assertKeyReference(manifest.vaultKey, keyReference('ORBIT_CREDENTIALS', 'orbit-credentials'));
    assertIndependentBackupKeys(backupSecret);
    assertVaultBackupProof(manifest.snapshotId, manifest.vaultKey.mode, manifest.vaultKey.proof);
  } else if (manifest.vaultKey !== null || content.vaultFiles.length || dependencies.workBuddy) {
    throw new Error('系统备份缺少凭据密钥恢复依赖');
  }
  if (manifest.requiresLocalMailKey && !process.env.MAIL_CREDENTIALS_ENCRYPTION_KEY?.trim()) {
    throw new Error('恢复本地邮箱凭据需要由所有者提供 MAIL_CREDENTIALS_ENCRYPTION_KEY');
  }
}
