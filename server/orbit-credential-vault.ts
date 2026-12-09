import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, createHash, createCipheriv, createDecipheriv, randomUUID } from 'node:crypto';
const root=path.resolve(process.env.DATA_DIR||'data','.orbit-secrets');
function vaultKey():Buffer {
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const configured=process.env.ORBIT_CREDENTIALS_ENCRYPTION_KEY;
  if(configured)return createHash('sha256').update(configured).digest();
  const file=path.join(root,'key');
  if(!fs.existsSync(file)){try{fs.writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600});}catch(e){if(!fs.existsSync(file))throw e;}}
  const key=fs.readFileSync(file);if(key.length!==32)throw new Error('Orbit 凭据密钥不可用');return key;
}
const fileFor=(scope:string,owner:string)=>path.join(root,createHash('sha256').update(scope+'\0'+owner).digest('hex')+'.enc');
export function openCredential<T>(scope: string, owner: string, sealed: string): T {
  const data = JSON.parse(sealed);
  const decipher = createDecipheriv('aes-256-gcm', vaultKey(), Buffer.from(data.iv, 'base64'));
  decipher.setAAD(Buffer.from(scope + '\0' + owner));
  decipher.setAuthTag(Buffer.from(data.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data.value, 'base64')), decipher.final()]).toString('utf8'));
}

export function sealCredential(scope: string, owner: string, value: unknown): string {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', vaultKey(), iv);
  cipher.setAAD(Buffer.from(scope + '\0' + owner));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), value: bytes.toString('base64') });
}

export function loadSecret<T>(scope: string, owner: string): T | undefined {
  const file = fileFor(scope, owner);
  return fs.existsSync(file) ? openCredential<T>(scope, owner, fs.readFileSync(file, 'utf8')) : undefined;
}
export function saveSecret(scope: string, owner: string, value: unknown): void {
  const sealed = sealCredential(scope, owner, value);
  const file=fileFor(scope,owner),temp=file+'.'+randomUUID()+'.tmp';
  const fd=fs.openSync(temp,'wx',0o600);
  try{fs.writeFileSync(fd,sealed);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
export function removeSecret(scope:string,owner:string):void {const f=fileFor(scope,owner);if(fs.existsSync(f))fs.unlinkSync(f);}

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
