import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

test('cold starts preserve the no-call, uncertain, accepted and post-commit boundaries', () => {
  const directory = createTemporaryFixture('orbit-delivery-restart-');
  fs.writeFileSync(path.join(directory, 'fixture.marker'), 'delivery-recovery', { flag: 'wx' });
  const fixture = fileURLToPath(new URL('./delivery-restart.fixture.ts', import.meta.url));
  for (const [phase, expected] of Object.entries({ claim: 77, accept: 78, recover: 0, early: 0, retry: 79, verify: 0 })) {
    const child = spawnSync(process.execPath, ['--import', 'tsx', fixture, phase], {
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'test', DATA_DIR: directory, APP_ENV: 'development', APP_TIMEZONE: 'UTC', BACKGROUND_JOBS_ENABLED: 'false',
        SMTP_HOST: 'smtp.163.com', SMTP_PORT: '465', SMTP_PASS: 'synthetic-only', IMAP_PASS: '' },
      timeout: 60_000, encoding: 'utf8',
    });
    assert.ifError(child.error);
    assert.equal(child.status, expected, phase + '\n' + child.stderr);
  }
});
