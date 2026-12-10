import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ownerName = /^([1-9]\d*)\.owner$/;
const operations = 'operations';
interface Owner { version: 1; host: string; pid: number; token: string }

export function runtimeDataDirectory(): string {
  return path.resolve(process.env.DATA_DIR || fileURLToPath(new URL('../../data', import.meta.url)));
}

let host: string | undefined;
function localHost(): string {
  if (host) return host;
  let machine: string | undefined;
  if (process.platform === 'linux') machine = fs.readFileSync('/etc/machine-id', 'utf8').trim();
  else if (process.platform === 'darwin') {
    machine = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(
      execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 5000 }),
    )?.[1];
  } else if (process.platform === 'win32') {
    machine = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(execFileSync('reg.exe', [
      'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid',
    ], { encoding: 'utf8', timeout: 5000, windowsHide: true }))?.[1];
  }
  if (!machine || !/^[a-f0-9-]{32,36}$/i.test(machine)) throw new Error('DATA_DIR_LOCK_HOST_UNKNOWN');
  host = createHash('sha256').update(machine.toLowerCase() + '\n' + os.hostname()).digest('hex');
  return host;
}

function readOwner(file: string): Owner {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 2048) throw new Error();
    const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (owner?.version !== 1 || typeof owner.host !== 'string' || !/^[0-9a-f]{64}$/.test(owner.host)
      || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || owner.pid > 2147483647
      || typeof owner.token !== 'string' || !/^[0-9a-f-]{36}$/.test(owner.token)) throw new Error();
    return owner;
  } catch {
    throw new Error('DATA_DIR_LOCK_INVALID');
  }
}

function dead(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

function exists(file: string): boolean {
  try { fs.lstatSync(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function acquireDataDirectory(directory = runtimeDataDirectory()): { assertHeld(): void; release(): void; directory: string } {
  const identity = localHost();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const real = fs.realpathSync(directory);
  const root = path.join(real, operations);
  if (!exists(root)) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = path.join(root, 'data-writer');
  if (!fs.lstatSync(root).isDirectory()) throw new Error('DATA_DIR_LOCK_INVALID');
  if (!exists(lock)) fs.mkdirSync(lock, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(lock).isDirectory()) throw new Error('DATA_DIR_LOCK_INVALID');

  // Generations are immutable. Two contenders for a dead owner can only publish
  // the same successor; neither can remove or replace the other's live record.
  const names = fs.readdirSync(lock);
  const nameSet = new Set(names);
  let generation = 0;
  for (const name of names) {
    const match = ownerName.exec(name);
    if (!match) {
      if (!/^([1-9]\d*)\.released$/.test(name) && !/^stage-[a-f0-9-]{36}$/.test(name)) throw new Error('DATA_DIR_LOCK_INVALID');
      if (name.endsWith('.released') && !nameSet.has(name.replace(/\.released$/, '.owner'))) throw new Error('DATA_DIR_LOCK_INVALID');
      continue;
    }
    const number = Number(match[1]);
    if (!Number.isSafeInteger(number)) throw new Error('DATA_DIR_LOCK_INVALID');
    generation = Math.max(generation, number);
  }
  if (generation) {
    const current = readOwner(path.join(lock, generation + '.owner'));
    const released = path.join(lock, generation + '.released');
    if (exists(released)) {
      const previous = readOwner(released);
      if (previous.host !== current.host || previous.pid !== current.pid || previous.token !== current.token) {
        throw new Error('DATA_DIR_LOCK_INVALID');
      }
    } else {
      if (current.host !== identity) throw new Error('DATA_DIR_LOCK_FOREIGN_HOST');
      // A reused PID is conservatively treated as alive. An age or an inability
      // to inspect a process never indicates that a writer is dead.
      if (!dead(current.pid)) throw new Error('DATA_DIR_LOCK_BUSY');
    }
  }

  if (!Number.isSafeInteger(generation + 1)) throw new Error('DATA_DIR_LOCK_INVALID');
  const owner: Owner = { version: 1, host: identity, pid: process.pid, token: randomUUID() };
  const staged = path.join(lock, 'stage-' + owner.token);
  const current = path.join(lock, (generation + 1) + '.owner');
  const released = path.join(lock, (generation + 1) + '.released');
  fs.writeFileSync(staged, JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
  try { fs.linkSync(staged, current); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('DATA_DIR_LOCK_BUSY');
    throw error;
  } finally { fs.unlinkSync(staged); }

  let open = true;
  function assertHeld() {
    if (!open || !fs.lstatSync(lock).isDirectory() || exists(released)) throw new Error('DATA_DIR_LOCK_INVALID');
    const live = readOwner(current);
    const hasSuccessor = fs.readdirSync(lock).some(name => Number(ownerName.exec(name)?.[1]) > generation + 1);
    if (hasSuccessor || live.token !== owner.token || live.pid !== owner.pid || live.host !== owner.host) {
      throw new Error('DATA_DIR_LOCK_INVALID');
    }
  }
  return {
    directory: real,
    assertHeld,
    release() {
      if (!open) return;
      assertHeld();
      fs.linkSync(current, released);
      open = false;
    },
  };
}
