import { assertTemporaryTestPath, assertTestDataDirectory } from './test-data-directory.js';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ownerName = /^([1-9]\d*)\.owner$/;
const operations = 'operations';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const linuxScope = /^pid:\[[1-9]\d*\]$/;
const darwinStart = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?:[1-9]|[12]\d|3[01]) (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d \d{4}$/;
type ProcessIdentity = { scope: string; bootId: string; startedAt: string };
interface Owner { version: 2; host: string; pid: number; token: string; process: ProcessIdentity | null }

// Every caller in this OS process shares the token, including independent
// imports of this module. Per-acquisition staging files use a separate UUID.
const tokenKey = Symbol.for('orbit.data-directory-process-token');
const tokenSlot = process as NodeJS.Process & { [tokenKey]?: string };
const processToken = tokenSlot[tokenKey] ??= randomUUID();

export function runtimeDataDirectory(): string {
  const directory = path.resolve(process.env.DATA_DIR || fileURLToPath(new URL('../../data', import.meta.url)));
  assertTestDataDirectory(directory);
  return directory;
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

function validIdentity(value: unknown): value is ProcessIdentity {
  if (!value || typeof value !== 'object') return false;
  const { scope, bootId, startedAt } = value as Partial<ProcessIdentity>;
  if (typeof scope !== 'string' || typeof bootId !== 'string' || typeof startedAt !== 'string') return false;
  if (scope === 'darwin') return /^[1-9]\d*:\d{6}$/.test(bootId) && darwinStart.test(startedAt);
  return linuxScope.test(scope) && uuid.test(bootId) && /^(?:0|[1-9]\d*)$/.test(startedAt);
}

function readOwner(file: string): Owner {
  let owner;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 2048) throw new Error();
    owner = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('DATA_DIR_LOCK_INVALID');
  }
  if (owner?.version === 1) throw new Error('DATA_DIR_LOCK_LEGACY_OWNER: manual verification required');
  if (owner?.version !== 2 || typeof owner.host !== 'string' || !/^[0-9a-f]{64}$/.test(owner.host)
    || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || owner.pid > 2147483647
    || typeof owner.token !== 'string' || !uuid.test(owner.token)
    || (owner.process !== null && !validIdentity(owner.process))) throw new Error('DATA_DIR_LOCK_INVALID');
  return owner;
}

export function parseLinuxProcessStart(stat: string, pid: number): string {
  // comm is parenthesized and can itself contain spaces, parentheses or newlines.
  const end = stat.lastIndexOf(')');
  const fields = stat.slice(end + 1).trim().split(/\s+/);
  const start = fields[19]; // fields starts at stat field 3 (state).
  if (end < 0 || !stat.startsWith(`${pid} (`) || !/^[A-Za-z]$/.test(fields[0]) || !/^(?:0|[1-9]\d*)$/.test(start ?? '')) {
    throw new Error('DATA_DIR_LOCK_PROCESS_UNKNOWN');
  }
  return start;
}

const systemCommand = (file: string, args: string[]) => execFileSync(file, args, {
  encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
});

function startedAt(pid: number, scope: string): string {
  if (scope === 'darwin') {
    const start = systemCommand('/bin/ps', ['-p', String(pid), '-o', 'lstart=']).trim().replace(/ +/g, ' ');
    if (!darwinStart.test(start)) throw new Error('DATA_DIR_LOCK_PROCESS_UNKNOWN');
    return start;
  }
  // A parent PID namespace can see a child's PID under another number.
  if (fs.readlinkSync(`/proc/${pid}/ns/pid`) !== scope) throw new Error('DATA_DIR_LOCK_PROCESS_UNKNOWN');
  return parseLinuxProcessStart(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'), pid);
}

function inspect<T>(read: () => T): T {
  try { return read(); } catch (cause) { throw new Error('DATA_DIR_LOCK_PROCESS_UNKNOWN', { cause }); }
}

function currentProcess(): ProcessIdentity | null {
  if (process.platform === 'win32') return null; // Windows can take and release clean locks, with no automatic recovery.
  return inspect(() => {
    if (process.platform === 'linux') {
      const scope = fs.readlinkSync('/proc/self/ns/pid');
      const bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      // Refuse a procfs mounted for a different PID view.
      const selfStart = parseLinuxProcessStart(fs.readFileSync('/proc/self/stat', 'utf8'), process.pid);
      if (!linuxScope.test(scope) || selfStart !== startedAt(process.pid, scope)) throw new Error();
      const value = { scope, bootId, startedAt: selfStart };
      if (!validIdentity(value)) throw new Error();
      return value;
    }
    if (process.platform !== 'darwin') throw new Error();
    const boot = /^\{ sec = ([1-9]\d*), usec = (\d{1,6}) \}/.exec(systemCommand('/usr/sbin/sysctl', ['-n', 'kern.boottime']));
    if (!boot) throw new Error();
    const scope = 'darwin';
    const bootId = boot[1] + ':' + boot[2].padStart(6, '0');
    const value = { scope, bootId, startedAt: startedAt(process.pid, scope) };
    if (!validIdentity(value)) throw new Error();
    return value;
  });
}

function sameOwner(left: Owner, right: Owner): boolean {
  return left.host === right.host && left.pid === right.pid && left.token === right.token
    && left.process?.scope === right.process?.scope && left.process?.bootId === right.process?.bootId
    && left.process?.startedAt === right.process?.startedAt;
}

function assertOwnerExited(previous: Owner, local: Owner) {
  if (previous.host !== local.host) throw new Error('DATA_DIR_LOCK_FOREIGN_HOST');
  const oldIdentity = previous.process;
  const localIdentity = local.process;
  if (!oldIdentity || !localIdentity) throw new Error('DATA_DIR_LOCK_PROCESS_UNKNOWN');
  if (oldIdentity.scope !== localIdentity.scope) throw new Error('DATA_DIR_LOCK_FOREIGN_PROCESS_SCOPE');
  if (previous.pid === local.pid) {
    if (previous.token !== local.token) return;
    throw new Error('DATA_DIR_LOCK_BUSY');
  }
  try { process.kill(previous.pid, 0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    throw new Error('DATA_DIR_LOCK_PROCESS_UNKNOWN', { cause: error });
  }
  const currentStart = inspect(() => startedAt(previous.pid, localIdentity.scope));
  if (oldIdentity.bootId !== localIdentity.bootId || oldIdentity.startedAt !== currentStart) return;
  throw new Error('DATA_DIR_LOCK_BUSY');
}

function exists(file: string): boolean {
  try { fs.lstatSync(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function acquireDataDirectory(directory = runtimeDataDirectory()): { assertHeld(): void; release(): void; directory: string } {
  assertTemporaryTestPath(directory);
  assertTemporaryTestPath(path.join(directory, 'operations', 'data-writer'));
  if (!['linux', 'darwin', 'win32'].includes(process.platform)) throw new Error('DATA_DIR_LOCK_UNSUPPORTED_PLATFORM');
  const owner: Owner = {
    version: 2, host: localHost(), pid: process.pid, token: processToken, process: currentProcess(),
  };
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
      if (!sameOwner(readOwner(released), current)) throw new Error('DATA_DIR_LOCK_INVALID');
    } else assertOwnerExited(current, owner);
  }

  if (!Number.isSafeInteger(generation + 1)) throw new Error('DATA_DIR_LOCK_INVALID');
  const staged = path.join(lock, 'stage-' + randomUUID());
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
    if (hasSuccessor || !sameOwner(live, owner)) {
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
