import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Only disposable, process-private fixtures. Never register a caller's DATA_DIR,
// resumable sandbox, shared workspace or evidence directory for removal.
const owned = new Map<string, fs.BigIntStats>();

export function createTemporaryFixture(prefix: string): string {
  if (!/^[a-zA-Z0-9_-]+-$/.test(prefix)) throw new Error('Invalid temporary fixture prefix');
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, prefix));
  if (!owned.size) process.once('exit', cleanup);
  owned.set(directory, fs.lstatSync(directory, { bigint: true }));
  return directory;
}

// Run after test teardown, including failed assertions and initialization errors.
// Do not consult mutable environment variables or walk other runs' directories.
function cleanup() {
  for (const [directory, original] of owned) {
    try {
      const current = fs.lstatSync(directory, { bigint: true, throwIfNoEntry: false });
      if (!current) continue;
      if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino
          || current.birthtimeNs !== original.birthtimeNs || fs.realpathSync.native(directory) !== directory) {
        console.warn('Temporary fixture replaced, keeping:', directory);
        continue;
      }
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.error('Temporary fixture cleanup failed:', directory, error);
      if (!process.exitCode) process.exitCode = 1;
    }
  }
}
