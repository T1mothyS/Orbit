import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const { selectChecks } = await import(new URL('../scripts/verify.mjs', import.meta.url).href);
const { inspectUiExecution } = await import(new URL('../scripts/verify-ui-execution.mjs', import.meta.url).href);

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
  const root = process.cwd();
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ui-discovery-'));
  t.after(() => fs.rmSync(fixture, { recursive: true }));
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
    return report.suites.map((suite: { file: string }) => path.relative(fixture, path.resolve(report.config.rootDir, suite.file)).split(path.sep).join('/')).sort();
  };
  const app = ['tests/ui/new/newly-added.spec.ts', 'tests/ui/new/tests/ui/gallery.spec.ts'];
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
    file: path.relative(path.join(process.cwd(), 'tests/ui'), path.resolve(file)), id, tests: [{ projectId: '', status: status === 'skipped' ? 'skipped' : 'expected',
      results: status ? [{ status }] : [] }],
  });
  const report = (specs: ReturnType<typeof spec>[], expected = 0) => ({
    config: { rootDir: path.join(process.cwd(), 'tests/ui') },
    suites: [{ suites: [{ specs }] }], errors: [], stats: { expected, unexpected: 0, skipped: 0, flaky: 0 },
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

test('the UI gate fails when Playwright exits zero after omitting a discovered spec', t => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ui-receipt-'));
  t.after(() => fs.rmSync(fixture, { recursive: true }));
  fs.mkdirSync(path.join(fixture, 'tests/ui'), { recursive: true });
  fs.mkdirSync(path.join(fixture, 'scripts'));
  for (const file of ['ui-test-scope.mjs', 'verify-ui-execution.mjs']) {
    fs.copyFileSync('scripts/' + file, path.join(fixture, 'scripts', file));
  }
  fs.symlinkSync(path.resolve('node_modules'), path.join(fixture, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(fixture, 'playwright.config.mjs'), "export default { testDir: './tests/ui' };");
  const spec = "import { test } from '@playwright/test';";
  fs.writeFileSync(path.join(fixture, 'tests/ui/stable.spec.ts'), spec + " test('always present', () => {});");
  fs.writeFileSync(path.join(fixture, 'tests/ui/discovery-only.spec.ts'),
    spec + " if (process.argv.includes('--list')) test('discovery only', () => {});");
  const output = path.join(fixture, 'evidence');
  const result = spawnSync(process.execPath, ['scripts/verify-ui-execution.mjs'], {
    cwd: fixture, env: { ...process.env, ORBIT_UI_SCOPE: 'all', ORBIT_UI_QA_DIR: output },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const receipt = JSON.parse(fs.readFileSync(path.join(output, 'execution-receipt.json'), 'utf8'));
  assert.equal(receipt.discoveryExit, 0);
  assert.equal(receipt.executionExit, 0);
  assert.deepEqual(receipt.missingExecutedFiles, ['tests/ui/discovery-only.spec.ts']);
  assert.deepEqual([receipt.expected, receipt.executed, receipt.total, receipt.passed], [2, 1, 1, 1]);
  assert.match(receipt.issues.join(' '), /Expected Playwright files did not execute/);
  t.diagnostic(JSON.stringify({
    discoveryExit: receipt.discoveryExit, executionExit: receipt.executionExit, verificationExit: result.status,
    expected: receipt.expected, executed: receipt.executed, missingExecutedFiles: receipt.missingExecutedFiles,
  }));
});
