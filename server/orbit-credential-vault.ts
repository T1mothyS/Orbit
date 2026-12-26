import { assertTestDataFile } from './runtime/test-data-directory.js';
import { assertWritable } from './runtime/maintenance.js';
import { digestBytes, digestFile, pathEntryExists, syncParent, validDigest } from './persistence-files.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash, createCipheriv, createDecipheriv, randomUUID } from 'node:crypto';
const root=path.resolve(process.env.DATA_DIR || fileURLToPath(new URL('../data', import.meta.url)), '.orbit-secrets');
function configuredVaultKey(): Buffer | undefined {
  const configured=process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY;
  if(!configured) return undefined;
  const encoding=process.env.ORBIT_CREDENTIALS_KEY_FORMAT || 'text-sha256';
  if(encoding==='text-sha256')return createHash('sha256').update(configured).digest();
  if(encoding==='raw-base64') {
    const key=Buffer.from(configured,'base64');
    if(key.length===32&&key.toString('base64')===configured)return key;
  }
  throw new Error('Orbit 凭据密钥格式不正确');
}
function localVaultKey(): Buffer | undefined {
  const file=path.join(root,'key');
  assertTestDataFile(path.dirname(root), file);
  if(!fs.existsSync(file))return undefined;
  if(!fs.lstatSync(file).isFile())throw new Error('Orbit 凭据密钥文件不正确');
  const key=fs.readFileSync(file);
  if(key.length!==32)throw new Error('Orbit 凭据密钥不可用');
  return key;
}
function vaultKey():Buffer {
  assertWritable();
  assertTestDataFile(path.dirname(root), root);
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const existing=configuredVaultKey()||localVaultKey();
  if(existing)return existing;
  const file=path.join(root,'key');
  try{fs.writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600});}catch(e){if(!fs.existsSync(file))throw e;}
  return localVaultKey()!;
}
export function credentialStoragePath(scope: string, owner: string): string {
  return '.orbit-secrets/' + createHash('sha256').update(scope + '\0' + owner).digest('hex') + '.enc';
}

const fileFor=(scope:string,owner:string)=>{
  const file = path.join(path.dirname(root), credentialStoragePath(scope, owner));
  assertTestDataFile(path.dirname(root), file);
  return file;
};
function openWithKey<T>(scope: string, owner: string, sealed: string, key: Buffer): T {
  const data = JSON.parse(sealed);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(data.iv, 'base64'));
  decipher.setAAD(Buffer.from(scope + '\0' + owner));
  decipher.setAuthTag(Buffer.from(data.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data.value, 'base64')), decipher.final()]).toString('utf8'));
}

function sealWithKey(scope: string, owner: string, value: unknown, key: Buffer): string {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(scope + '\0' + owner));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), value: bytes.toString('base64') });
}

export function openCredential<T>(scope: string, owner: string, sealed: string): T {
  const key = configuredVaultKey() || localVaultKey();
  if (!key) throw new Error('Orbit 凭据密钥不可用');
  return openWithKey<T>(scope, owner, sealed, key);
}

export function sealCredential(scope: string, owner: string, value: unknown): string {
  return sealWithKey(scope, owner, value, vaultKey());
}

const backupProofScope = 'system-backup-vault-key';
export function createVaultBackupProof(snapshotId: string, required: boolean, backupSecret: string) {
  const configured = configuredVaultKey();
  const local = localVaultKey();
  if (configured && local && !configured.equals(local)) {
    throw new Error('配置的 Orbit 凭据密钥与现有本机密钥不一致');
  }
  const key = configured || local;
  if (!key) {
    if (required) throw new Error('缺少现有 Orbit 凭据密钥，无法创建完整备份');
    return null;
  }
  assertIndependentBackupKeys(backupSecret, key);
  const mode: 'text-sha256' | 'raw-base64' = configured && process.env.ORBIT_CREDENTIALS_KEY_FORMAT !== 'raw-base64'
    ? 'text-sha256' : 'raw-base64';
  return { mode, proof: sealWithKey(backupProofScope, snapshotId, snapshotId, key) };
}

export function assertIndependentBackupKeys(backupSecret: string, vaultKey = configuredVaultKey()): void {
  const configured = process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY;
  if (vaultKey && (configured === backupSecret || vaultKey.equals(createHash('sha256').update(backupSecret).digest())
    || vaultKey.toString('base64') === backupSecret)) {
    throw new Error('系统备份与 Orbit 凭据必须使用独立密钥');
  }
}

export function assertVaultBackupProof(snapshotId: string, mode: string, sealed: string): void {
  const key = configuredVaultKey();
  if (!key) throw new Error('恢复凭据需要由所有者提供 ORBIT_CREDENTIALS_ENCRYPTION_KEY');
  const localMode = process.env.ORBIT_CREDENTIALS_KEY_FORMAT || 'text-sha256';
  if (localMode !== mode) throw new Error('恢复提供的凭据密钥格式与清单不一致');
  try {
    if (openWithKey(backupProofScope, snapshotId, sealed, key) !== snapshotId) throw new Error('proof mismatch');
  } catch {
    throw new Error('凭据密钥无法验证此备份');
  }
}

let isRevokedCredential: ((relativePath: string, digest: string) => boolean) | undefined;
export function registerCredentialRevocationCheck(check: typeof isRevokedCredential): void {
  isRevokedCredential = check;
}

export function loadSecret<T>(scope: string, owner: string): T | undefined {
  const file = fileFor(scope, owner);
  if (!fs.existsSync(file)) return undefined;
  const sealed = fs.readFileSync(file);
  if ((scope === 'chatgpt' || scope === 'ai-conn' || scope.startsWith('byok-')) &&
      isRevokedCredential?.(credentialStoragePath(scope, owner), createHash('sha256').update(sealed).digest('hex'))) return undefined;
  return openCredential<T>(scope, owner, sealed.toString('utf8'));
}
export function saveSecret(scope: string, owner: string, value: unknown): void {
  const sealed = sealCredential(scope, owner, value);
  const file=fileFor(scope,owner),temp=file+'.'+randomUUID()+'.tmp';
  const fd=fs.openSync(temp,'wx',0o600);
  try{fs.writeFileSync(fd,sealed);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
export function removeSecret(scope:string,owner:string):void {assertWritable();const f=fileFor(scope,owner);if(fs.existsSync(f))fs.unlinkSync(f);}

// Vault transitions use identities of encrypted files only. The journal never
// supplies a filesystem path. Keep the staged file in account cleanup and
// full backups alongside the live one, sealed for its final owner.
export function vaultFileDigest(scope: string, owner: string): string | null {
  const file = fileFor(scope, owner);
  if (!pathEntryExists(root)) return null;
  if (!fs.lstatSync(root).isDirectory()) throw new Error('凭据目录异常');
  if (!pathEntryExists(file)) return null;
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.nlink !== 1) throw new Error('凭据文件异常');
  return digestFile(file);
}

export function removeMatchingSecret(scope: string, owner: string, digest: string | null) {
  assertWritable();
  const actual = vaultFileDigest(scope, owner);
  if (actual !== null) {
    if (actual !== digest) throw new Error('凭据文件已更改，请核对后重试');
    fs.unlinkSync(fileFor(scope, owner));
  }
  if (pathEntryExists(root)) syncParent(fileFor(scope, owner));
}

export function stagedSecretOwner(owner: string, digest: string) {
  if (!validDigest(digest)) throw new Error('待保存凭据标识无效');
  return owner + ':pending:' + digest;
}

export type SecretStage = { identity: string; bytes: number };
const stageIdentity = (info: fs.BigIntStats) => [info.dev, info.ino, info.birthtimeNs].join(':');

export function discardSecretStage(scope: string, owner: string, after: string, stage?: SecretStage) {
  const pending = stagedSecretOwner(owner, after);
  const actual = vaultFileDigest(scope, pending);
  if (actual !== null && actual !== after) {
    // A crash can leave the exclusive, previously absent stage empty before
    // registration. Payload bytes are written only after identity registration.
    const info = fs.lstatSync(fileFor(scope, pending), { bigint: true });
    const owned = stage && stageIdentity(info) === stage.identity && Number.isSafeInteger(stage.bytes) && info.size < stage.bytes;
    if (!owned && (stage !== undefined || info.size !== 0n)) throw new Error('待保存的凭据文件已变化');
  }
  removeMatchingSecret(scope, pending, actual);
}

export function prepareSecret(scope: string, owner: string, value: unknown) {
  const before = vaultFileDigest(scope, owner);
  const sealed = Buffer.from(sealCredential(scope, owner, value));
  const after = digestBytes(sealed);
  const pending = stagedSecretOwner(owner, after);
  if (vaultFileDigest(scope, pending) !== null) throw new Error('凭据暂存位置已占用');
  return {
    before, after,
    stage(register: (stage: SecretStage) => void) {
      assertWritable();
      const file = fileFor(scope, pending);
      const fd = fs.openSync(file, 'wx', 0o600);
      try {
        register({ identity: stageIdentity(fs.fstatSync(fd, { bigint: true })), bytes: sealed.length });
        fs.writeFileSync(fd, sealed);
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      if (vaultFileDigest(scope, pending) !== after) throw new Error('凭据暂存未完成');
      syncParent(file);
    },
  };
}

export function publishSecret(scope: string, owner: string, before: string | null, after: string) {
  assertWritable();
  const pending = stagedSecretOwner(owner, after);
  const current = vaultFileDigest(scope, owner);
  const staged = vaultFileDigest(scope, pending);
  if (current === before && staged === after) {
    fs.renameSync(fileFor(scope, pending), fileFor(scope, owner));
  } else if (current !== after || staged !== null) {
    throw new Error('无法确定凭据更新状态，请核对后重试');
  }
  if (vaultFileDigest(scope, owner) !== after) throw new Error('凭据发布未完成');
  syncParent(fileFor(scope, owner));
}

function removeEmptyLock(directory: string) {
  try { fs.rmdirSync(directory); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
  }
}

function clearDeadOwner(directory: string) {
  try {
    if (!fs.lstatSync(directory).isDirectory()) return; // Includes legacy locks without an owner.
    const markers = fs.readdirSync(directory);
    if (!markers.length) return removeEmptyLock(directory);
    if (markers.length !== 1 || !/^[a-f0-9-]{36}$/.test(markers[0])) return;
    const file = path.join(directory, markers[0]);
    if (!fs.lstatSync(file).isFile()) return;
    const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!owner || owner.version !== 1 || owner.host !== os.hostname() || !Number.isSafeInteger(owner.pid)
      || owner.pid <= 0 || owner.owner !== markers[0]) return;
    try { process.kill(owner.pid, 0); return; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return;
    }
    fs.unlinkSync(file);
    removeEmptyLock(directory);
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function withSecretLock<T>(scope:string,owner:string,work:()=>Promise<T>):Promise<T> {
  vaultKey();
  const directory = fileFor(scope, owner) + '.lock';
  const staged = fs.mkdtempSync(directory + '.pending-');
  const marker = randomUUID();
  try {
    fs.writeFileSync(path.join(staged, marker),
      JSON.stringify({ version: 1, host: os.hostname(), pid: process.pid, owner: marker }), { flag: 'wx', mode: 0o600 });
    clearDeadOwner(directory);
    // Publish a lock with its immutable owner already present. A different live
    // owner always has a nonempty directory, which rename cannot replace.
    try { fs.renameSync(staged, directory); }
    catch (error) {
      if (!fs.existsSync(directory)) throw error;
      throw new Error('凭据正在更新或锁的持有者无法确认，请稍后重试');
    }
    try { return await work(); }
    finally {
      fs.unlinkSync(path.join(directory, marker));
      removeEmptyLock(directory);
    }
  } finally {
    // After publication the staged path no longer exists.
    fs.rmSync(staged, { recursive: true, force: true });
  }
}
