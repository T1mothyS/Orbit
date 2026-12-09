import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyUiSpec, uiTestDir, uiTestScope } from './ui-test-scope.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const repoPath = file => path.relative(root, file).split(path.sep).join('/');

function filesInScope(scope) {
  return fs.readdirSync(path.join(root, uiTestDir), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => repoPath(path.join(entry.parentPath, entry.name)))
    .filter(file => {
      const group = classifyUiSpec(file);
      return group && (scope === 'all' || scope === group);
    }).sort();
}

function reportedTests(report) {
  const cases = new Map();
  function visit(suite) {
    for (const spec of suite.specs ?? []) {
      // Playwright's JSON paths are relative to its config root, usually testDir.
      const file = repoPath(path.resolve(report.config.rootDir, spec.file));
      for (const test of spec.tests) {
        const id = JSON.stringify([file, spec.id, test.projectId]);
        if (cases.has(id)) throw new Error(`Duplicate Playwright test ID in ${spec.file}: ${id}`);
        cases.set(id, { ...test, file });
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  for (const suite of report?.suites ?? []) visit(suite);
  return cases;
}

const fileSet = cases => [...new Set([...cases].map(test => test.file))].sort();
const missing = (list, found) => list.filter(item => !found.has(item));

export function inspectUiExecution({ scope, expectedFiles, discovery, execution }) {
  const planned = reportedTests(discovery);
  const reported = reportedTests(execution);
  // Playwright can report skipped placeholders, including for workers that never ran.
  const completed = new Map([...reported].filter(([, test]) => test.results.some(attempt =>
    ['passed', 'failed', 'timedOut'].includes(attempt.status))));
  const executedFiles = fileSet(completed.values());
  const missingDiscoveredFiles = missing(expectedFiles, new Set(fileSet(planned.values())));
  const unexpectedDiscoveredFiles = missing(fileSet(planned.values()), new Set(expectedFiles));
  const missingExecutedFiles = missing(expectedFiles, new Set(executedFiles));
  const missingTestIds = missing([...planned.keys()], completed);
  const unexpectedTestIds = missing([...reported.keys()], planned);
  const skipped = [...reported.values()].filter(test =>
    test.status === 'skipped' || test.results.some(attempt => attempt.status === 'skipped')).length;
  const issues = [];
  if (!discovery || !planned.size) issues.push('No Playwright tests discovered');
  if (!execution || !completed.size) issues.push('No Playwright tests completed');
  if (missingDiscoveredFiles.length || unexpectedDiscoveredFiles.length) issues.push('Playwright discovery does not match files in scope');
  if (missingExecutedFiles.length) issues.push('Expected Playwright files did not execute');
  if (missingTestIds.length || unexpectedTestIds.length || completed.size !== planned.size) issues.push('Playwright execution does not match discovery');
  if (skipped) issues.push('Unexpected skipped Playwright tests');
  if (discovery?.errors?.length || execution?.errors?.length) issues.push('Playwright reported runner errors');
  const receipt = {
    scope, expectedFiles, executedFiles,
    expected: planned.size, executed: completed.size, total: reported.size,
    passed: execution?.stats?.expected ?? 0, failed: execution?.stats?.unexpected ?? 0,
    skipped, flaky: execution?.stats?.flaky ?? 0,
    missingDiscoveredFiles, unexpectedDiscoveredFiles, missingExecutedFiles, missingTestIds, unexpectedTestIds,
    issues,
  };
  if (receipt.failed) issues.push('Playwright reported test failures');
  return receipt;
}

function runPlaywright(output, scope, name, extraArgs) {
  const reportFile = path.join(output, name + '.json');
  const log = fs.openSync(path.join(output, name + '.log'), 'w');
  let child;
  try {
    child = spawnSync(process.execPath, [
      'node_modules/@playwright/test/cli.js', 'test', '--reporter=list,json', ...extraArgs,
    ], {
      cwd: root,
      env: {
        ...process.env,
        ORBIT_UI_SCOPE: scope,
        ORBIT_UI_QA_DIR: path.join(output, 'browser'),
        PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile,
      },
      stdio: ['ignore', log, log],
    });
  } finally {
    fs.closeSync(log);
  }
  return {
    exit: child.status ?? 1,
    error: child.error?.message ?? child.signal,
    report: fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')) : null,
  };
}

function main() {
  const scope = uiTestScope(process.env.ORBIT_UI_SCOPE, !!process.env.CI);
  const output = process.env.ORBIT_UI_QA_DIR
    ? path.resolve(process.env.ORBIT_UI_QA_DIR)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ui-execution-'));
  fs.mkdirSync(output, { recursive: true });
  // Separate invocations never share a JSON file, even if the second process exits before its reporter runs.
  const raw = fs.mkdtempSync(path.join(output, 'playwright-'));
  const expectedFiles = filesInScope(scope);
  const discovery = runPlaywright(raw, scope, 'discovery', ['--list']);
  const planned = fileSet(reportedTests(discovery.report).values());
  const canRun = discovery.exit === 0 && planned.length === expectedFiles.length
    && planned.every((file, index) => file === expectedFiles[index]) && planned.length > 0;
  const execution = canRun ? runPlaywright(raw, scope, 'execution', []) : null;
  const receipt = inspectUiExecution({ scope, expectedFiles, discovery: discovery.report, execution: execution?.report });
  receipt.raw = raw;
  receipt.discoveryExit = discovery.exit;
  receipt.executionExit = execution?.exit ?? null;
  for (const [name, step] of [['discovery', discovery], ['execution', execution]]) {
    if (step?.exit) receipt.issues.push(`Playwright ${name} exited with ${step.error || step.exit}`);
  }
  fs.writeFileSync(path.join(output, 'execution-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt, null, 2));
  if (receipt.issues.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
