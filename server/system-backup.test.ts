import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const fixture = fileURLToPath(new URL('./system-backup.fixture.ts', import.meta.url));
const syntheticKeys = {
  BACKUP_ENCRYPTION_KEY: 'fixture-only-backup-password',
  ORBIT_CREDENTIALS_ENCRYPTION_KEY: 'fixture-only-vault-password',
  MAIL_CREDENTIALS_ENCRYPTION_KEY: 'fixture-only-mail-credential-key',
  BACKUP_KEY_ID: 'synthetic-enclosure',
  BACKUP_KEY_VERSION: 'fixture-17',
  ORBIT_CREDENTIALS_KEY_ID: 'synthetic-vault',
  ORBIT_CREDENTIALS_KEY_VERSION: 'fixture-29',
};

function workspace(t: { after: (cleanup: () => void) => void }) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-synthetic-backup-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  fs.writeFileSync(path.join(parent, '.synthetic-backup-test'), 'synthetic');
  return {
    parent,
    run(mode: string, data: string, overrides: Record<string, string> = {}) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', fixture, mode, path.join(parent, 'exchange')], {
        env: {
          SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP,
          ...syntheticKeys, ...overrides, MAINTENANCE_MODE: 'true', BACKGROUND_JOBS_ENABLED: 'false',
          ANDROID_PUSH_ENABLED: 'false', DATA_DIR: path.join(parent, data),
        },
        encoding: 'utf8',
        timeout: 20000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr + result.stdout);
    },
  };
}

test('system v2 verifies the complete inventory and restores all stores and credentials after a clean restart', (t) => {
  const isolated = workspace(t);
  isolated.run('source', 'source');
  isolated.run('reject', 'untouched-target');
  isolated.run('restore', 'clean-target');
  isolated.run('check-restored', 'clean-target');
});

test('system v2 restores legacy raw-key credentials with the same bytes supplied off-host', (t) => {
  const isolated = workspace(t);
  isolated.run('raw-source', 'source', { ORBIT_CREDENTIALS_ENCRYPTION_KEY: '' });
  const localKey = fs.readFileSync(path.join(isolated.parent, 'source', '.orbit-secrets', 'key'));
  const overrides = { ORBIT_CREDENTIALS_KEY_FORMAT: 'raw-base64', ORBIT_CREDENTIALS_ENCRYPTION_KEY: localKey.toString('base64') };
  isolated.run('restore', 'clean-target', overrides);
  isolated.run('check-restored', 'clean-target', overrides);
});

for (const scenario of ['future', 'temporary', 'empty', 'damaged', 'late', 'quarantine', 'future-restore', 'unmarked',
  'directory-sync', 'post-decision', 'rotation-error']) {
  test('restore safety snapshot survives rotation and is checked before commit · ' + scenario, t => {
    const isolated = workspace(t);
    isolated.run('source', 'source');
    isolated.run('safety-' + scenario, 'target');
    if (scenario === 'quarantine') isolated.run('check-quarantine', 'target');
    if (scenario === 'future-restore') isolated.run('next-rotation', 'target');
    if (scenario === 'unmarked' || scenario === 'directory-sync') isolated.run('check-unmarked', 'target');
    if (scenario === 'post-decision' || scenario === 'rotation-error') isolated.run('check-prior-copies', 'target');
  });
}

for (const fault of ['staging', 'switch', 'retry', 'unknown', 'missing']) {
  test('system restore verifies the complete image and preserves each attempt · ' + fault, t => {
    const isolated = workspace(t);
    isolated.run('source', 'source');
    for (const version of ['1', '2']) isolated.run('fault-' + fault + '-' + version, 'target-' + version);
  });
}
