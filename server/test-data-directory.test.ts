import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const defaultData = path.join(root, 'data');
const storeProbe = `
const {initDb} = await import('./server/database/connection.ts');
const {initScheduleDb} = await import('./server/schedule-store.ts');
const {initReminderDb} = await import('./server/reminder-store.ts');
const {initActivityDb} = await import('./server/activity-store.ts');
for (const init of [initDb, initScheduleDb, initReminderDb, initActivityDb]) {
  try { await init(); console.log('STORE_INITIALIZED'); }
  catch (error) { console.error(String(error)); process.exitCode = 87; }
}
`;

function probe(data?: string) {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP,
    SystemRoot: process.env.SystemRoot, APP_ENV: 'development', NODE_ENV: 'test' };
  if (data !== undefined) env.DATA_DIR = data;
  return run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', storeProbe], { cwd: root, env });
}

function rejected(code: string) {
  return (error: unknown) => {
    const result = error as { code: number; stderr: string; stdout: string };
    assert.equal(result.code, 87);
    assert.equal(result.stdout.includes('STORE_INITIALIZED'), false);
    assert.equal(result.stderr.split('\n').filter(line => line.includes(code)).length, 4, result.stderr);
    return true;
  };
}

test('database tests require an explicit isolated DATA_DIR', async () => {
  await assert.rejects(probe(), rejected('ORBIT_TEST_DATA_DIR_REQUIRED'));
  await assert.rejects(probe(defaultData), rejected('ORBIT_TEST_DATA_DIR_UNSAFE'));
});

test('directory aliases and links inside a temporary DATA_DIR cannot open repository databases', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-test-paths-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const alias = path.join(temp, 'alias');
  fs.symlinkSync(defaultData, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(probe(alias), rejected('ORBIT_TEST_DATA_DIR_UNSAFE'));
  // Use a synthetic target to test escape below an otherwise valid directory.
  const real = path.join(temp, 'real'), outside = path.join(temp, 'outside');
  fs.mkdirSync(real);
  fs.mkdirSync(outside);
  for (const name of ['chat.db', 'schedule.db', 'reminder.db', 'activity.db']) {
    fs.writeFileSync(path.join(outside, name), 'synthetic original');
    fs.symlinkSync(path.join(outside, name), path.join(real, name));
  }
  await assert.rejects(probe(real), rejected('ORBIT_TEST_DATA_DIR_UNSAFE'));
  for (const name of ['chat.db', 'schedule.db', 'reminder.db', 'activity.db']) {
    assert.equal(fs.readFileSync(path.join(outside, name), 'utf8'), 'synthetic original');
  }
});

test('parallel test processes open four databases in separate temporary roots', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-test-parallel-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const first = path.join(temp, 'first'), second = path.join(temp, 'second');
  for (const result of await Promise.all([probe(first), probe(second)])) {
    assert.equal(result.stdout.split('\n').filter(line => line === 'STORE_INITIALIZED').length, 4);
  }
  for (const directory of [first, second]) {
    for (const name of ['chat.db', 'schedule.db', 'reminder.db', 'activity.db']) {
      assert(fs.statSync(path.join(directory, name)).isFile());
    }
  }
});

test('fixture exit removes only its own unchanged directories, including on failure', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-fixture-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const evidence = path.join(temp, 'orbit-ui-preview-existing');
  fs.mkdirSync(evidence);
  fs.writeFileSync(path.join(evidence, 'receipt.json'), 'keep');
  const env = { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, DATA_DIR: evidence, ORBIT_UI_QA_DIR: evidence };
  const script = `
    import { createTemporaryFixture } from './scripts/temporary-fixture.ts';
    import fs from 'node:fs';
    import path from 'node:path';
    import assert from 'node:assert/strict';
    assert.throws(() => createTemporaryFixture('../outside-'));
    const dir = createTemporaryFixture('orbit-ui-preview-');
    fs.writeFileSync(path.join(dir, 'test.db'), 'synthetic');
    const moved = createTemporaryFixture('replace-');
    fs.renameSync(moved, moved + '-saved');
    fs.mkdirSync(moved);
    fs.writeFileSync(path.join(moved, 'receipt.json'), 'replacement');
    fs.symlinkSync(process.env.DATA_DIR, path.join(dir, 'external'), 'junction');
    if (process.argv[1] === 'fail') throw new Error('fixture initialization failed');
  `;
  const probeFixture = (mode: string) => run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, mode], { cwd: root, env });
  await Promise.all([probeFixture('pass'), assert.rejects(probeFixture('fail'), /fixture initialization failed/)]);
  const entries = fs.readdirSync(temp);
  assert.deepEqual(entries.filter(name => name.startsWith('orbit-ui-preview-')), [path.basename(evidence)]);
  assert.equal(fs.readFileSync(path.join(evidence, 'receipt.json'), 'utf8'), 'keep');
  const replacements = entries.filter(name => name.startsWith('replace-') && !name.endsWith('-saved'));
  assert.equal(replacements.length, 2);
  for (const name of replacements) assert.equal(fs.readFileSync(path.join(temp, name, 'receipt.json'), 'utf8'), 'replacement');
});
