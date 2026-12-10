import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultData = fileURLToPath(new URL('../../data', import.meta.url));

export function isTestStorage(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
}

function isWithin(parent: string, target: string): boolean {
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
  const relative = caseInsensitive ? path.relative(parent.toLowerCase(), target.toLowerCase()) : path.relative(parent, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

// Resolve existing ancestors too, so an absent leaf below a symlink is checked
// before mkdir. A dangling symlink is invalid rather than an absent directory.
function realLocation(target: string): string {
  try { fs.lstatSync(target); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = path.dirname(target);
    if (parent === target) throw error;
    return path.join(realLocation(parent), path.basename(target));
  }
  return fs.realpathSync.native(target);
}

export function assertTemporaryTestPath(target: string): void {
  if (!isTestStorage()) return;
  const absolute = path.resolve(target);
  if (isWithin(defaultData, absolute)) throw new Error('ORBIT_TEST_DATA_DIR_UNSAFE: repository data');
  let real: string;
  try { real = realLocation(absolute); }
  catch (cause) { throw new Error('ORBIT_TEST_DATA_DIR_UNSAFE: path cannot be resolved', { cause }); }
  const temporary = fs.realpathSync.native(os.tmpdir());
  if (real === temporary || !isWithin(temporary, real) || isWithin(realLocation(defaultData), real)) {
    throw new Error('ORBIT_TEST_DATA_DIR_UNSAFE: use an isolated temporary directory');
  }
}

export function assertTestDataDirectory(directory: string): void {
  if (!isTestStorage()) return;
  const configured = process.env.DATA_DIR?.trim();
  if (!configured) throw new Error('ORBIT_TEST_DATA_DIR_REQUIRED: configure DATA_DIR before loading stores');
  assertTemporaryTestPath(configured);
  assertTemporaryTestPath(directory);
  if (realLocation(path.resolve(configured)) !== realLocation(path.resolve(directory))) {
    throw new Error('ORBIT_TEST_DATA_DIR_MISMATCH: DATA_DIR changed after a store was loaded');
  }
}

export function assertTestDataFile(directory: string, file: string): void {
  if (!isTestStorage()) return;
  assertTestDataDirectory(directory);
  assertTemporaryTestPath(file);
  if (!isWithin(realLocation(path.resolve(directory)), realLocation(path.resolve(file)))) {
    throw new Error('ORBIT_TEST_DATA_DIR_UNSAFE: a store file escapes its test directory');
  }
}
