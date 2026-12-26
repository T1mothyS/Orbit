import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createTemporaryFixture } from '../../scripts/temporary-fixture.ts';

export function sandbox() {
  assert.equal(process.argv.length, 2, 'This experiment accepts no data directory or other arguments');
  const root = createTemporaryFixture('orbit-w3-service-');
  const secrets = {
    ORBIT_CREDENTIALS_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    JWT_SECRET: randomBytes(32).toString('hex'),
  };
  function run(directory, task, payload = {}) {
    assert.match(directory, /^[a-z0-9-]+$/);
    const location = join(root, directory);
    const env = {
      DATA_DIR: location, NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false',
      TZ: 'UTC', APP_TIMEZONE: 'Asia/Shanghai', SMTP_PASS: randomBytes(16).toString('hex'), HOME: root, PATH: process.env.PATH, TMPDIR: tmpdir(),
      ORBIT_CREDENTIALS_KEY_ID: 'synthetic-vault', BACKUP_KEY_ID: 'synthetic-archive',
      ORBIT_BETTER_PATH: process.env.ORBIT_BETTER_PATH, ...secrets,
    };
    return new Promise((resolve, reject) => {
      // Only the bounded-volume worker needs the supervisor's two control pipes.
      const stdio = task === 'volume-attempt' ? ['ignore', 'pipe', 'pipe', 'ipc', 0, 1] : undefined;
      const child = fork(new URL('./process.mjs', import.meta.url), [], { env, execArgv: ['--import', 'tsx'], stdio, silent: true });
      let response, detail = '';
      child.stdout.resume();
      child.stderr.on('data', chunk => { detail = (detail + chunk).slice(-4000); });
      child.once('error', reject);
      child.once('message', value => { response = value; });
      child.once('close', (code, signal) => {
        if (task === 'crash' && signal === 'SIGKILL' && detail.includes('boundary ' + payload.phase + '\n')) resolve({ signal });
        else if (task === 'archive-interrupt' && code === 86 && detail.includes('interrupted after vault rename\n')) resolve({ code });
        else if (code === 0 && response) resolve(response);
        else {
          for (const secret of [env.SMTP_PASS, ...Object.values(secrets)]) detail = detail.replaceAll(secret, '[redacted]');
          detail = detail.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]');
          reject(new Error([task, code, signal, detail].join(' ')));
        }
      });
      child.send({ task, payload });
    });
  }
  return { root, run };
}

export function checkLocation(directory) {
  assert.equal(process.env.NODE_ENV, 'test');
  const root = dirname(directory);
  assert.match(basename(root), /^orbit-w3-service-[A-Za-z0-9]+$/);
  assert.equal(realpathSync(root), root);
  assert.equal(dirname(root), realpathSync(tmpdir()));
  assert.match(basename(directory), /^[a-z0-9-]+$/);
  assert.equal(realpathSync(directory), directory);
  assert.ok(lstatSync(directory).isDirectory());
  return root;
}
