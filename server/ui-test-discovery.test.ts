import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

const { selectChecks } = await import(new URL('../scripts/verify.mjs', import.meta.url).href);
const { checkVisualBaselines, inspectUiExecution } = await import(new URL('../scripts/verify-ui-execution.mjs', import.meta.url).href);

test('Quick routes gallery, app and mixed changes, and CI always selects all', () => {
  const gallery = 'tests/ui/design-system-primitives.spec.ts';
  const app = 'tests/ui/mobile-gestures-noteboard.spec.ts';
  for (const [files, ui, build] of [
    [[gallery], 'gallery', false],
    [['src/ui/Button.tsx'], 'gallery', false],
    [['src/design/tokens.css'], 'gallery', false],
    [['src/dev/ui/fixture.tsx'], 'gallery', false],
    [[app], 'app', true],
    [['tests/ui/new/interaction.spec.ts'], 'app', true],
    [[gallery, app], 'all', true],
    [[app, gallery], 'all', true],
  ] as const) {
    const selected = selectChecks(files);
    assert.deepEqual([selected.mode, selected.ui, selected.build], ['quick', ui, build], files.join(', '));
  }
  const ci = selectChecks([gallery], { ci: true });
  assert.deepEqual([ci.mode, ci.ui, ci.build], ['full', 'all', true]);
});

test('Playwright discovers a new nested spec by default and rejects CI scope overrides', t => {
  const root = fs.realpathSync(process.cwd());
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ui-discovery-')));
  t.after(() => fs.rmSync(temporary, { recursive: true }));
  const alias = path.join(temporary, 'alias');
  fs.symlinkSync(temporary, alias, 'junction');
  const fixture = fs.realpathSync(fs.mkdtempSync(path.join(alias, 'checkout-')));
  fs.mkdirSync(path.join(fixture, 'tests/ui/new'), { recursive: true });
  fs.mkdirSync(path.join(fixture, 'scripts'));
  fs.copyFileSync('package.json', path.join(fixture, 'package.json'));
  fs.copyFileSync('playwright.config.ts', path.join(fixture, 'playwright.config.ts'));
  fs.copyFileSync('scripts/ui-test-scope.mjs', path.join(fixture, 'scripts/ui-test-scope.mjs'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(fixture, 'tests/ui/auth-fixture.ts'), 'export default function setup() {}');
  const spec = "import { test } from '@playwright/test'; test('discovery fixture', () => {});";
  fs.writeFileSync(path.join(fixture, 'tests/ui/design-system-primitives.spec.ts'), spec);
  fs.writeFileSync(path.join(fixture, 'tests/ui/new/newly-added.spec.ts'), spec);
  fs.writeFileSync(path.join(fixture, 'tests/ui/new-top-level.spec.ts'), spec);
  // The file at the root is classified as Gallery. A nested file with the same name defaults to app.
  fs.mkdirSync(path.join(fixture, 'tests/ui/new/tests/ui'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'tests/ui/new/tests/ui/gallery.spec.ts'), spec);
  const list = (scope: string, ci = false) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ORBIT_UI_SCOPE: scope };
    delete env.CI;
    delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
    delete env.PLAYWRIGHT_JSON_OUTPUT_DIR;
    delete env.PLAYWRIGHT_JSON_OUTPUT_NAME;
    if (ci) env.CI = 'true';
    return spawnSync(process.execPath, [
      path.join(root, 'node_modules/@playwright/test/cli.js'), 'test', '--list', '--reporter=json',
    ], { cwd: fixture, env, encoding: 'utf8' });
  };
  const found = (scope: string, ci = false) => {
    const result = list(scope, ci);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    return report.suites.map((suite: { file: string }) =>
      path.relative(fixture, fs.realpathSync(path.resolve(report.config.rootDir, suite.file))).split(path.sep).join('/')).sort();
  };
  const app = ['tests/ui/new-top-level.spec.ts', 'tests/ui/new/newly-added.spec.ts', 'tests/ui/new/tests/ui/gallery.spec.ts'];
  const gallery = ['tests/ui/design-system-primitives.spec.ts'];
  assert.deepEqual(found('app'), app);
  assert.deepEqual(found('gallery'), gallery);
  assert.deepEqual(found('all', true), [...gallery, ...app].sort());
  for (const scope of ['app', 'gallery']) {
    const denied = list(scope, true);
    assert.notEqual(denied.status, 0);
    assert.match(denied.stdout + denied.stderr, /CI requires the complete UI scope/);
  }
});

test('execution receipt detects missing files and cases, skipped tests, and a zero-test report', () => {
  const first = 'tests/ui/first.spec.ts';
  const second = 'tests/ui/new/second.spec.ts';
  const spec = (file: string, id: string, status?: 'passed' | 'skipped') => ({
    file: path.relative(path.join(process.cwd(), 'tests/ui'), path.resolve(file)), id, tests: [{
      projectId: '', status: status === 'passed' ? 'expected' : 'skipped', expectedStatus: status ?? 'passed',
      results: status ? [{ status }] : [],
    }],
  });
  const report = (specs: ReturnType<typeof spec>[], expected = 0) => ({
    config: { rootDir: path.join(fs.realpathSync(process.cwd()), 'tests/ui') },
    suites: [{ suites: [{ specs }] }], errors: [], stats: { expected, unexpected: 0, skipped: specs.length - expected, flaky: 0 },
  });
  const discovery = report([spec(first, 'a'), spec(first, 'b'), spec(second, 'c')]);
  const check = (execution: ReturnType<typeof report>, plan = discovery) =>
    inspectUiExecution({ scope: 'app', expectedFiles: [first, second], discovery: plan, execution });

  const complete = check(report([spec(first, 'a', 'passed'), spec(first, 'b', 'passed'), spec(second, 'c', 'passed')], 3));
  assert.deepEqual(complete.issues, []);
  assert.deepEqual(complete.executedFiles, [first, second]);
  assert.deepEqual([complete.expected, complete.executed, complete.total, complete.passed], [3, 3, 3, 3]);

  const incomplete = check(report([spec(first, 'a', 'passed'), spec(second, 'c', 'skipped')], 1));
  assert.deepEqual(incomplete.executedFiles, [first]);
  assert.deepEqual(incomplete.missingExecutedFiles, [second]);
  assert.equal(incomplete.missingTestIds.length, 2);
  assert.equal(incomplete.skipped, 1);
  assert.match(incomplete.issues.join(' '), /execution does not match discovery.*Unexpected skipped/);
  assert.match(check(report([])).issues.join(' '), /No Playwright tests completed/);
  assert.deepEqual(check(report([]), report([spec(first, 'a')])).missingDiscoveredFiles, [second]);
  assert.match(check(report([spec(first, 'a', 'passed'), spec(first, 'b', 'passed'), spec(second, 'other', 'passed')], 3)).issues.join(' '),
    /execution does not match discovery/);
});

function gateFixture(t: TestContext) {
  const fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ui-receipt-')));
  t.after(() => fs.rmSync(fixture, { recursive: true }));
  fs.mkdirSync(path.join(fixture, 'tests/ui'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'tests/ui/visual-policy.json'),
    JSON.stringify({ galleryApproved: false, settingsApproved: false }));
  fs.mkdirSync(path.join(fixture, 'scripts'));
  for (const file of ['ui-test-scope.mjs', 'verify-ui-execution.mjs', 'test-suite.mjs']) {
    fs.copyFileSync('scripts/' + file, path.join(fixture, 'scripts', file));
  }
  for (const command of [
    ['init', '--quiet'],
    ['-c', 'user.name=Synthetic', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '--quiet', '-m', 'fixture'],
  ]) {
    const git = spawnSync('git', command, { cwd: fixture, encoding: 'utf8' });
    assert.equal(git.status, 0, git.stderr);
  }
  return fixture;
}

function runGate(fixture: string, output: string, extra: NodeJS.ProcessEnv = {}, args: string[] = []) {
  const result = spawnSync(process.execPath, ['scripts/verify-ui-execution.mjs', ...args], {
    cwd: fixture, env: {
      ...process.env, CI: '', ORBIT_UI_VISUAL: '', ORBIT_UI_VISUAL_CANDIDATES: '',
      ...extra, ORBIT_UI_SCOPE: 'all', ORBIT_UI_QA_DIR: output,
    },
    encoding: 'utf8',
  });
  const filename = path.join(output, 'execution-receipt.json');
  assert.ok(fs.existsSync(filename), result.stdout + result.stderr);
  const receipt = JSON.parse(fs.readFileSync(filename, 'utf8'));
  return { result, receipt };
}

test('the UI gate fails when Playwright exits zero after omitting a discovered spec', t => {
  const fixture = gateFixture(t);
  fs.symlinkSync(path.resolve('node_modules'), path.join(fixture, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(fixture, 'playwright.config.mjs'), "export default { testDir: './tests/ui' };");
  const spec = "import { test } from '@playwright/test';";
  fs.writeFileSync(path.join(fixture, 'tests/ui/stable.spec.ts'), spec + " test('always present', () => {});");
  fs.writeFileSync(path.join(fixture, 'tests/ui/discovery-only.spec.ts'),
    spec + " if (process.argv.includes('--list')) test('discovery only', () => {});");
  const { result, receipt } = runGate(fixture, path.join(fixture, 'evidence'));
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(receipt.discoveryExit, 0);
  assert.equal(receipt.executionExit, 0);
  assert.deepEqual(receipt.missingExecutedFiles, ['tests/ui/discovery-only.spec.ts']);
  assert.deepEqual([receipt.expected, receipt.executed, receipt.total, receipt.passed], [2, 1, 1, 1]);
  assert.match(receipt.issues.join(' '), /Expected Playwright files did not execute/);
  t.diagnostic(JSON.stringify({
    discoveryExit: receipt.discoveryExit, executionExit: receipt.executionExit, verificationExit: result.status,
    expected: receipt.expected, executed: receipt.executed, missingExecutedFiles: receipt.missingExecutedFiles,
  }));

  const discoveryOnly = path.join(fixture, 'tests/ui/discovery-only.spec.ts');
  fs.unlinkSync(discoveryOnly);
  fs.appendFileSync(path.join(fixture, 'tests/ui/stable.spec.ts'),
    " if (process.argv.includes('--list')) test('another case in the same file', () => {});");
  const oneFile = runGate(fixture, path.join(fixture, 'same-file'));
  assert.equal(oneFile.result.status, 1);
  assert.equal(oneFile.receipt.executionExit, 0);
  assert.deepEqual(oneFile.receipt.missingExecutedFiles, []);
  assert.equal(oneFile.receipt.missingTestIds.length, 1);
  t.diagnostic(JSON.stringify({ id: 'CE4', gateExit: oneFile.result.status, executionExit: oneFile.receipt.executionExit,
    missingExecutedFiles: oneFile.receipt.missingExecutedFiles, missingTestIds: oneFile.receipt.missingTestIds }));
});

const stats = (counts: Record<string, number> = {}) => ({ expected: 0, unexpected: 0, skipped: 0, flaky: 0, ...counts });

function oneTestReport(rootDir: string, attempts: string[], status: string, counts?: ReturnType<typeof stats>, expectedStatus = 'passed') {
  return {
    config: { rootDir }, errors: [], stats: counts,
    suites: [{ specs: [{
      file: 'gallery.spec.ts', id: 'fixture', tests: [{
        projectId: '', expectedStatus, status, results: attempts.map((status, retry) => ({ status, retry })),
      }],
    }] }],
  };
}

test('CE5b–e: incomplete or contradictory reports cannot hide failures, timeouts and interrupted retries', t => {
  const rootDir = path.join(fs.realpathSync(process.cwd()), 'tests/ui');
  const discovery = oneTestReport(rootDir, [], 'skipped', stats({ skipped: 1 }));
  const check = (execution: unknown) =>
    inspectUiExecution({ scope: 'gallery', expectedFiles: ['tests/ui/gallery.spec.ts'], discovery, execution });
  for (const [id, attempts, expected] of [
    ['CE5b', ['failed'], { failed: 1, timedOut: 0, interrupted: 0, retried: 0 }],
    ['CE5c', ['timedOut'], { failed: 1, timedOut: 1, interrupted: 0, retried: 0 }],
    ['CE5d', ['failed', 'interrupted'], { failed: 0, timedOut: 0, interrupted: 1, retried: 1 }],
  ] as const) {
    const receipt = check(oneTestReport(rootDir, [...attempts], 'unexpected'));
    for (const [field, count] of Object.entries(expected)) assert.equal(receipt[field], count, id);
    assert.match(receipt.issues.join(' '), /missing or invalid stats/, id);
    assert.equal(receipt.passed, 0, id);
    t.diagnostic(JSON.stringify({ id, ...expected, issues: receipt.issues }));
  }
  const tampered = check(oneTestReport(rootDir, ['failed'], 'expected', stats({ expected: 1 })));
  assert.equal(tampered.failed, 1);
  assert.match(tampered.issues.join(' '), /test.status .* disagrees with attempts.*stats.expected disagrees/);
  const noRoot = check({ ...oneTestReport(rootDir, ['passed'], 'expected', stats({ expected: 1 })), config: {} });
  assert.match(noRoot.issues.join(' '), /config.rootDir/);
  t.diagnostic(JSON.stringify({ id: 'CE5e', issues: noRoot.issues }));

  const unknownAttempt = check(oneTestReport(rootDir, ['unrecognized'], 'skipped', stats({ skipped: 1 })));
  assert.match(unknownAttempt.issues.join(' '), /unrecognized attempt status/);
  const skipped = check(oneTestReport(rootDir, ['skipped'], 'skipped', stats({ skipped: 1 }), 'skipped'));
  assert.equal(skipped.skipped, 1);
  assert.match(skipped.issues.join(' '), /Unexpected skipped/);
  const interrupted = check(oneTestReport(rootDir, ['interrupted'], 'skipped', stats({ skipped: 1 })));
  assert.deepEqual([interrupted.interrupted, interrupted.skipped], [1, 0]);
  assert.match(interrupted.issues.join(' '), /Interrupted Playwright attempts/);
  assert.doesNotMatch(interrupted.issues.join(' '), /stats.skipped disagrees/);
});

test('the gate preserves malformed or missing reports and writes a failed receipt', async t => {
  const fixture = gateFixture(t);
  const rootDir = path.join(fixture, 'tests/ui');
  fs.writeFileSync(path.join(rootDir, 'gallery.spec.ts'), '');
  const cli = path.join(fixture, 'node_modules/@playwright/test');
  fs.mkdirSync(cli, { recursive: true });
  fs.writeFileSync(path.join(cli, 'cli.js'), `
    const fs = require('node:fs');
    const input = process.argv.includes('--list') ? process.env.DISCOVERY_REPORT : process.env.EXECUTION_REPORT;
    if (input !== undefined) fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, input);
  `);
  const discovery = JSON.stringify(oneTestReport(rootDir, [], 'skipped', stats({ skipped: 1 })));
  const valid = oneTestReport(rootDir, ['passed'], 'expected', stats({ expected: 1 }));
  const control = runGate(fixture, path.join(fixture, 'intact'), {
    DISCOVERY_REPORT: discovery, EXECUTION_REPORT: JSON.stringify(valid),
  });
  assert.equal(control.result.status, 0);
  assert.deepEqual(control.receipt.issues, []);
  for (const [name, payload, issue] of [
    ['missing', undefined, /execution.json: file is missing/],
    ['empty', '', /execution.json: file is empty/],
    ['truncated', '{"config":', /execution.json: invalid JSON/],
    ['illegal', 'not JSON', /execution.json: invalid JSON/],
    ['root', JSON.stringify({ ...valid, config: {} }), /config.rootDir/],
    ['suites', JSON.stringify({ ...valid, suites: undefined }), /invalid suites/],
    ['stats', JSON.stringify({ ...valid, stats: undefined }), /invalid stats/],
    ['incomplete spec', JSON.stringify({ ...valid, suites: [{ specs: [{ file: 'gallery.spec.ts' }] }] }), /incomplete test spec/],
    ['missing results', JSON.stringify({ ...valid, suites: [{ specs: [{ file: 'gallery.spec.ts', id: 'fixture',
      tests: [{ projectId: '', status: 'expected', expectedStatus: 'passed' }] }] }] }), /missing test attempts/],
  ] as const) {
    await t.test(name, () => {
      const { result, receipt } = runGate(fixture, path.join(fixture, name), {
        DISCOVERY_REPORT: discovery, EXECUTION_REPORT: payload,
      });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal(receipt.executionExit, 0);
      assert.match(receipt.issues.join(' '), issue);
      const raw = path.join(receipt.raw, 'execution.json');
      if (payload === undefined) assert.equal(fs.existsSync(raw), false);
      else assert.equal(fs.readFileSync(raw, 'utf8'), payload);
      t.diagnostic(JSON.stringify({ defect: name, executionExit: receipt.executionExit, gateExit: result.status, issues: receipt.issues }));
    });
  }
  const damagedDiscovery = runGate(fixture, path.join(fixture, 'damaged-discovery'), { DISCOVERY_REPORT: '{"suites":' });
  assert.equal(damagedDiscovery.result.status, 1);
  assert.equal(damagedDiscovery.receipt.executionExit, null);
  assert.match(damagedDiscovery.receipt.issues.join(' '), /discovery.json: invalid JSON/);

  fs.copyFileSync('scripts/verify.mjs', path.join(fixture, 'scripts/verify.mjs'));
  const npmStub = path.join(fixture, 'npm-test-entry.mjs');
  fs.writeFileSync(npmStub, '// Only the Playwright step is exercised in this fixture.\n');
  const verify = spawnSync(process.execPath, [
    'scripts/verify.mjs', '--mode', 'quick', '--files', 'tests/ui/gallery.spec.ts',
  ], {
    cwd: fixture, encoding: 'utf8',
    env: { ...process.env, CI: '', ORBIT_UI_VISUAL: '', ORBIT_UI_VISUAL_CANDIDATES: '', npm_execpath: npmStub,
      DISCOVERY_REPORT: discovery, EXECUTION_REPORT: '{"config":' },
  });
  assert.equal(verify.status, 1, verify.stdout + verify.stderr);
  const resultPath = verify.stdout.match(/^Evidence: (.+)$/m)?.[1]?.trim();
  assert.ok(resultPath, verify.stdout + verify.stderr);
  t.after(() => fs.rmSync(path.dirname(resultPath), { recursive: true }));
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  assert.equal(result.status, 'failed');
  assert.match(result.uiExecution.issues.join(' '), /execution.json: invalid JSON/);
  t.diagnostic(JSON.stringify({ verifyExit: verify.status, uiExecution: result.uiExecution.issues }));
});

test('a real Playwright retry is flaky, and an expected failure does not pass the gate', t => {
  const fixture = gateFixture(t);
  fs.symlinkSync(path.resolve('node_modules'), path.join(fixture, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(fixture, 'playwright.config.mjs'), "export default { testDir: './tests/ui', retries: 1 };");
  fs.writeFileSync(path.join(fixture, 'tests/ui/retry.spec.ts'), `
    import { expect, test } from '@playwright/test';
    test('passes normally', () => {});
    test('passes on retry', ({}, info) => expect(info.retry).toBe(1));
    test('expected failure', () => { test.fail(); throw new Error('synthetic expected failure'); });
  `);
  const { result, receipt } = runGate(fixture, path.join(fixture, 'evidence'));
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(receipt.executionExit, 0);
  assert.deepEqual([receipt.passed, receipt.flaky, receipt.retried, receipt.failed, receipt.executed], [1, 1, 1, 1, 3]);
  assert.match(receipt.issues.join(' '), /expected failure.*flaky tests/);
  const retry = receipt.attemptHistory.find((row: { outcome: string }) => row.outcome === 'flaky');
  assert.equal(retry.first, 'failed');
  assert.deepEqual(retry.attempts, ['failed', 'passed']);
  assert.doesNotMatch(receipt.issues.join(' '), /disagrees/);
  const raw = JSON.parse(fs.readFileSync(path.join(receipt.raw, 'execution.json'), 'utf8'));
  assert.equal(raw.config.projects[0].retries, 1);
  assert.deepEqual(raw.suites[0].specs[1].tests[0].results.map((attempt: { retry: number }) => attempt.retry), [0, 1]);

  // The same fixture still discovers with its configured retry, even during formal verification.
  const formal = runGate(fixture, path.join(fixture, 'formal'), {}, ['--formal-zero-retries']);
  assert.equal(formal.result.status, 1);
  assert.equal(formal.receipt.executionExit, 1);
  assert.notEqual(formal.receipt.raw, receipt.raw);
  const discovery = JSON.parse(fs.readFileSync(path.join(formal.receipt.raw, 'discovery.json'), 'utf8'));
  const execution = JSON.parse(fs.readFileSync(path.join(formal.receipt.raw, 'execution.json'), 'utf8'));
  assert.equal(discovery.config.projects[0].retries, 1);
  assert.equal(discovery.suites[0].specs[1].tests[0].results.length, 0);
  assert.equal(execution.config.projects[0].retries, 0);
  assert.deepEqual(execution.suites[0].specs[1].tests[0].results.map(
    ({ retry, status }: { retry: number; status: string }) => [retry, status]), [[0, 'failed']]);
  assert.equal(formal.receipt.retried, 0);
  assert.equal(formal.receipt.flaky, 0);
  assert.ok(!process.argv.includes('--formal-zero-retries') && !process.argv.includes('--formal-zero-ui-retries'));
  t.diagnostic(JSON.stringify({ defaultRetries: raw.config.projects[0].retries,
    discoveryRetries: discovery.config.projects[0].retries, executionRetries: execution.config.projects[0].retries }));
  t.diagnostic(JSON.stringify({ executionExit: receipt.executionExit, gateExit: result.status, rawStats: raw.stats,
    passed: receipt.passed, failed: receipt.failed, flaky: receipt.flaky, retried: receipt.retried }));
});

test('CE6a: an unexpected runtime skip fails the gate even if Playwright exits zero', t => {
  const fixture = gateFixture(t);
  fs.symlinkSync(path.resolve('node_modules'), path.join(fixture, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(fixture, 'playwright.config.mjs'), "export default { testDir: './tests/ui' };");
  fs.writeFileSync(path.join(fixture, 'tests/ui/skip.spec.ts'), `
    import { test } from '@playwright/test';
    test('control', () => {});
    test('runtime skip', () => { test.skip(); });
  `);
  const { result, receipt } = runGate(fixture, path.join(fixture, 'evidence'));
  assert.equal(result.status, 1);
  assert.equal(receipt.executionExit, 0);
  assert.deepEqual([receipt.passed, receipt.skipped, receipt.interrupted], [1, 1, 0]);
  assert.match(receipt.issues.join(' '), /Unexpected skipped Playwright tests/);
  t.diagnostic(JSON.stringify({ id: 'CE6a', gateExit: result.status, executionExit: receipt.executionExit, skipped: receipt.skipped }));
});

test('visual receipts distinguish blocked, candidate and completed strict verification', t => {
  const fixture = gateFixture(t);
  fs.writeFileSync(path.join(fixture, 'tests/ui/visual-policy.json'),
    JSON.stringify({ galleryApproved: true, settingsApproved: true }));
  fs.writeFileSync(path.join(fixture, 'tests/ui/gallery.spec.ts'), '');
  const cliDir = path.join(fixture, 'node_modules/@playwright/test');
  fs.mkdirSync(cliDir, { recursive: true });
  const marker = path.join(fixture, 'playwright-started');
  fs.writeFileSync(path.join(cliDir, 'cli.js'), `
    const fs = require('node:fs');
    fs.writeFileSync(process.env.STARTED_MARKER, 'started');
    const listed = process.argv.includes('--list');
    const mode = process.env.EXECUTION_MODE;
    const failed = !listed && mode === 'failed';
    const status = listed ? 'skipped' : failed ? 'unexpected' : 'expected';
    const report = { config: { rootDir: require('node:path').resolve('tests/ui') }, errors: [],
      stats: { expected: status === 'expected' ? 1 : 0, unexpected: failed ? 1 : 0, skipped: listed ? 1 : 0, flaky: 0 },
      suites: [{ specs: [{ file: 'gallery.spec.ts', id: 'gallery', tests: [{ projectId: '', expectedStatus: 'passed',
        status, results: listed ? [] : [{ status: failed ? 'failed' : 'passed', retry: 0 }] }] }] }] };
    if (!listed && mode === 'incomplete') delete report.suites[0].specs[0].tests[0].results;
    fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
    if (failed || (!listed && mode === 'nonzero')) process.exitCode = 1;
  `);

  // Linux and Windows need the inventory even when the approved images are missing.
  const baselines = path.join(fixture, 'tests/ui/baselines');
  const platformDir = path.join(baselines, process.platform);
  const files = ['gallery-synthetic.png', 'account-synthetic.png', 'settings-synthetic.png'];
  fs.mkdirSync(baselines, { recursive: true });
  fs.writeFileSync(path.join(baselines, 'linux-provenance.json'),
    JSON.stringify({ hashes: Object.fromEntries(files.map(file => [file, 'synthetic'])) }));

  const strict = runGate(fixture, path.join(fixture, 'strict'), { STARTED_MARKER: marker });
  assert.equal(strict.result.status, 1);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(strict.receipt.discoveryExit, null);
  assert.equal(strict.receipt.executionExit, null);
  assert.equal(strict.receipt.visualPreflight.status, 'blocked');
  assert.equal(strict.receipt.visualMode, 'blocked');
  assert.equal(strict.receipt.strictVisualVerified, false);
  assert.deepEqual(strict.receipt.visualPreflight.groupsMissing, ['gallery', 'account', 'settings']);
  assert.ok(strict.result.stdout.startsWith(`Visual baseline preflight [all, ${process.platform}]: missing approved baselines`));

  const candidateEnv = { STARTED_MARKER: marker, ORBIT_UI_VISUAL_CANDIDATES: '1' };
  const ciCandidate = runGate(fixture, path.join(fixture, 'ci-candidate'), { ...candidateEnv, CI: 'true' });
  assert.equal(ciCandidate.result.status, 1);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(ciCandidate.receipt.visualMode, 'blocked');
  assert.equal(ciCandidate.receipt.strictVisualVerified, false);
  assert.equal(ciCandidate.receipt.discoveryExit, null);
  assert.equal(ciCandidate.receipt.executionExit, null);
  assert.match(ciCandidate.receipt.issues.join(' '), /CI requires strict comparisons.*ORBIT_UI_VISUAL_CANDIDATES/);

  const candidate = runGate(fixture, path.join(fixture, 'candidate'), candidateEnv);
  assert.equal(candidate.result.status, 0, candidate.result.stdout + candidate.result.stderr);
  assert.equal(fs.existsSync(marker), true);
  assert.equal(candidate.receipt.visualPreflight.status, 'candidate');
  assert.equal(candidate.receipt.visualMode, 'candidate');
  assert.equal(candidate.receipt.strictVisualVerified, false);
  assert.equal(candidate.receipt.executed, 1);

  fs.mkdirSync(platformDir, { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(platformDir, file), 'synthetic baseline marker');

  for (const [mode, processExit, executionExit, verified, issue] of [
    ['complete', 0, 0, true, null],
    ['failed', 1, 1, false, /reported test failures/],
    ['incomplete', 1, 0, false, /missing test attempts/],
    ['nonzero', 1, 1, false, /execution exited with 1/],
  ] as const) {
    const run = runGate(fixture, path.join(fixture, mode), { STARTED_MARKER: marker, EXECUTION_MODE: mode });
    assert.equal(run.result.status, processExit, mode);
    assert.equal(run.receipt.visualPreflight.status, 'ready', mode);
    assert.equal(run.receipt.visualMode, 'strict', mode);
    assert.equal(run.receipt.executionExit, executionExit, mode);
    assert.equal(run.receipt.strictVisualVerified, verified, mode);
    if (issue) assert.match(run.receipt.issues.join(' '), issue, mode);
    else assert.deepEqual(run.receipt.issues, [], mode);
    t.diagnostic(JSON.stringify({ mode, gateExit: processExit, executionExit, visualMode: run.receipt.visualMode,
      strictVisualVerified: run.receipt.strictVisualVerified, issues: run.receipt.issues }));
  }
});

test('approved baseline availability is scoped and known reviewed images must exist', t => {
  const fixture = gateFixture(t);
  const policy = { galleryApproved: true, settingsApproved: true,
    review: { windows: { hashes: { 'gallery-reviewed.png': 'gallery', 'settings-reviewed.png': 'settings' } } } };
  fs.writeFileSync(path.join(fixture, 'tests/ui/visual-policy.json'), JSON.stringify(policy));
  const approved = path.join(fixture, 'tests/ui/baselines/win32');
  fs.mkdirSync(approved, { recursive: true });
  const provenance = { hashes: { 'gallery-reviewed.png': 'gallery', 'account-present.png': 'account', 'settings-present.png': 'settings' } };
  fs.writeFileSync(path.join(fixture, 'tests/ui/baselines/linux-provenance.json'), JSON.stringify(provenance));
  for (const file of ['gallery-reviewed.png', 'account-present.png', 'settings-present.png']) {
    fs.writeFileSync(path.join(approved, file), 'synthetic baseline marker');
  }

  const opts = { platform: 'win32', candidates: false, compare: false };
  assert.equal(checkVisualBaselines(fixture, 'gallery', opts).status, 'ready');
  const app = checkVisualBaselines(fixture, 'app', opts);
  assert.equal(app.status, 'blocked');
  assert.deepEqual(app.groupsMissing, []);
  assert.deepEqual(app.filesMissing, ['settings-reviewed.png']);
  fs.writeFileSync(path.join(approved, 'settings-reviewed.png'), 'synthetic baseline marker');
  assert.equal(checkVisualBaselines(fixture, 'all', opts).status, 'ready');

  for (const platform of ['linux', 'win32']) {
    const actual = checkVisualBaselines(process.cwd(), 'all', { ...opts, platform });
    assert.equal(actual.status, 'ready', actual.message);
  }
});

test('every approved Linux and Windows screenshot is required in its Playwright scope', t => {
  const fixture = gateFixture(t);
  const source = path.join(process.cwd(), 'tests/ui');
  const baselines = path.join(fixture, 'tests/ui/baselines');
  fs.mkdirSync(baselines);
  for (const file of ['visual-policy.json', 'baselines/linux-provenance.json']) {
    fs.copyFileSync(path.join(source, file), path.join(fixture, 'tests/ui', file));
  }
  const provenance = JSON.parse(fs.readFileSync(path.join(baselines, 'linux-provenance.json'), 'utf8'));
  const policy = JSON.parse(fs.readFileSync(path.join(fixture, 'tests/ui/visual-policy.json'), 'utf8'));
  for (const platform of ['linux', 'win32']) {
    const dir = path.join(baselines, platform);
    fs.mkdirSync(dir);
    const expected = new Set(Object.keys(provenance.hashes));
    for (const review of Object.values(policy) as Record<string, { hashes?: Record<string, string> }>[]) {
      if (typeof review !== 'object' || !review) continue;
      for (const key of platform === 'win32' ? ['win32', 'windows'] : [platform]) {
        for (const name of Object.keys(review[key]?.hashes ?? {})) expected.add(name);
      }
    }
    const all = [...expected].sort();
    const gallery = all.filter(name => name.startsWith('gallery-'));
    const app = all.filter(name => !name.startsWith('gallery-'));
    const opts = { platform, candidates: false, compare: false };
    for (const name of all) fs.writeFileSync(path.join(dir, name), 'synthetic filename marker');
    for (const [scope, files] of [['gallery', gallery], ['app', app], ['all', all]] as const) {
      const result = checkVisualBaselines(fixture, scope, opts);
      assert.equal(result.status, 'ready', result.message);
      assert.deepEqual(result.requiredFiles, files, `${platform} ${scope}`);
    }

    const detected: string[] = [];
    for (const name of all) {
      const target = path.join(dir, name);
      const affected = name.startsWith('gallery-') ? 'gallery' : 'app';
      const unaffected = affected === 'gallery' ? 'app' : 'gallery';
      fs.unlinkSync(target);
      for (const scope of ['all', affected]) {
        const result = checkVisualBaselines(fixture, scope, opts);
        assert.equal(result.status, 'blocked', `${platform} ${scope} ${name}: ${result.message}`);
        assert.deepEqual(result.filesMissing, [name]);
      }
      assert.equal(checkVisualBaselines(fixture, unaffected, opts).status, 'ready', `${platform} ${unaffected} ${name}`);
      detected.push(name);
      fs.writeFileSync(target, 'synthetic filename marker');
    }
    for (const name of ['gallery-surfaces-390-dark.png', 'gallery-controls-1440-light.png']) {
      assert.ok(detected.includes(name), `${platform} original AGY counterexample ${name}`);
    }
    t.diagnostic(JSON.stringify({ platform, gallery: gallery.length, app: app.length, all: all.length,
      missingDetected: detected.length }));
  }
});

test('regular receipts require the candidate, run, complete Node files and Python inventory', async () => {
  const { verifySuiteReceipt } = await import(new URL('../scripts/test-suite.mjs', import.meta.url).href);
  const counts = { tests: 1, failed: 0, passed: 1, cancelled: 0, skipped: 0, todo: 0 };
  const file = 'server/sample.test.ts';
  const node = { files: [{ file, ...counts }], total: counts };
  const python = { planned: ['ops.test'], executed: ['ops.test'], skipped: 0, successful: true };
  const proof = { node, python, commit: 'candidate', runId: 'run' };
  const verify = (input: unknown) => verifySuiteReceipt(input, 'candidate', 'run', [file, 'scripts/orbit_operations_test.py']);
  verify(proof);
  for (const invalid of [
    {}, { ...proof, commit: 'old' }, { ...proof, runId: 'old' },
    { ...proof, node: { ...node, files: [] } }, { ...proof, node: { ...node, files: [...node.files, ...node.files] } },
    { ...proof, node: { ...node, total: { ...counts, tests: 2, passed: 2 } } },
    { ...proof, python: { ...python, executed: ['different'] } },
    { ...proof, python: { ...python, planned: [], executed: [] } },
  ]) assert.throws(() => verify(invalid));
});

test('zero exit cannot replace current UI evidence, including through a directory alias', t => {
  const fixture = gateFixture(t);
  const scripts = path.join(fixture, 'scripts');
  const alias = path.join(fixture, 'alias');
  fs.symlinkSync(scripts, alias, 'junction');
  fs.copyFileSync('scripts/verify.mjs', path.join(scripts, 'verify.mjs'));
  fs.writeFileSync(path.join(fixture, 'tests/ui/gallery.spec.ts'), '');
  const npm = path.join(fixture, 'noop.mjs');
  fs.writeFileSync(npm, '');
  // This stub returns 0 without running Playwright. Keep the real consumer for the evidence check.
  const entry = path.join(scripts, 'verify-ui-execution.mjs');
  const original = fs.readFileSync(entry, 'utf8');
  const env = { ...process.env, CI: '', npm_execpath: npm, ORBIT_UI_VISUAL_CANDIDATES: '' };
  for (const stale of [false, true]) {
    fs.writeFileSync(entry, `if (process.argv[1].endsWith('verify-ui-execution.mjs')) {
      if (${stale}) {
        fs.mkdirSync(process.env.ORBIT_UI_QA_DIR, { recursive: true });
        fs.writeFileSync(path.join(process.env.ORBIT_UI_QA_DIR, 'execution-receipt.json'),
          JSON.stringify({ runId: 'stale', strictVisualVerified: true }));
      }
      process.exit(0);
    }\n` + original);
    const child = spawnSync(process.execPath, [path.join(alias, 'verify.mjs'), '--files', 'tests/ui/gallery.spec.ts'],
      { cwd: fixture, env, encoding: 'utf8' });
    const file = child.stdout.match(/^Evidence: (.+)$/m)?.[1]?.trim();
    assert.ok(file, child.stdout + child.stderr);
    t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(child.status, 1);
    assert.equal(result.steps.at(-1).exit, 0);
    assert.equal(result.status, 'failed');
    assert.match(child.stderr, stale ? /Stale UI receipt/ : /execution-receipt.json/);
  }
  fs.writeFileSync(entry, original);
  const output = path.join(fixture, 'blocked');
  const child = spawnSync(process.execPath, [path.join(alias, 'verify-ui-execution.mjs')], { cwd: fixture,
    env: { ...env, CI: 'true', ORBIT_UI_VISUAL_CANDIDATES: '1', ORBIT_UI_QA_DIR: output }, encoding: 'utf8' });
  assert.equal(child.status, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(output, 'execution-receipt.json'), 'utf8')).visualMode, 'blocked');
});
