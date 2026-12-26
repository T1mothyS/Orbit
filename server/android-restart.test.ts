import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

test('cold starts keep the original device dispatch ID and stop after one uncertain followup', () => {
  const root = createTemporaryFixture('orbit-android-restart-');
  fs.writeFileSync(path.join(root, 'owner.marker'), 'push-recovery', { flag: 'wx' });
  const fixture = fileURLToPath(new URL('./android-restart.fixture.ts', import.meta.url));
  for (const [phase, expected] of Object.entries({ claim: 71, submit: 72, recover: 0, followup: 73, verify: 0, reopen: 0 })) {
    const child = spawnSync(process.execPath, ['--import', 'tsx', fixture, phase], {
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'test', DATA_DIR: root, APP_ENV: 'development', APP_TIMEZONE: 'UTC', BACKGROUND_JOBS_ENABLED: 'false' },
      timeout: 60_000, encoding: 'utf8',
    });
    assert.ifError(child.error);
    assert.equal(child.status, expected, phase + '\n' + child.stderr);
  }
});
