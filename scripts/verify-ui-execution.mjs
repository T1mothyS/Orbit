import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyUiSpec, uiTestDir, uiTestScope } from './ui-test-scope.mjs';

const root = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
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

const completedStatuses = new Set(['passed', 'failed', 'timedOut']);
const attemptStatuses = new Set([...completedStatuses, 'skipped', 'interrupted']);
const expectedStatuses = new Set(['passed', 'failed', 'skipped']);

// Playwright's aggregate outcome ignores interrupted attempts and ordinary skip placeholders.
function playwrightOutcome(expected, attempts) {
  const matched = completedStatuses.has(expected) && attempts.includes(expected);
  const mismatched = attempts.some(status => completedStatuses.has(status) && status !== expected);
  if (!matched && !mismatched) return 'skipped';
  if (!mismatched) return 'expected';
  return matched || (expected === 'skipped' && attempts.includes('skipped')) ? 'flaky' : 'unexpected';
}

function reportedTests(report, phase, issues) {
  const cases = new Map();
  const invalid = detail => issues.push(`Playwright ${phase} report: ${detail}`);
  if (report == null) {
    invalid('report is unavailable');
    return cases;
  }

  const rootDir = report.config?.rootDir;
  const validRoot = typeof rootDir === 'string' && path.isAbsolute(rootDir);
  if (!validRoot) invalid('missing or invalid config.rootDir');
  if (!Array.isArray(report.suites)) invalid('missing or invalid suites');
  if (report.errors !== undefined && !Array.isArray(report.errors)) invalid('invalid errors list');
  if (Array.isArray(report.errors) && report.errors.length) invalid('runner reported errors');

  const counts = { expected: 0, unexpected: 0, skipped: 0, flaky: 0 };
  const stats = report.stats;
  if (!stats || Object.keys(counts).some(key => !Number.isSafeInteger(stats[key]) || stats[key] < 0)) {
    invalid('missing or invalid stats (expected, unexpected, skipped, flaky)');
  }

  function visit(suite, location) {
    if ((!Array.isArray(suite?.specs) && !Array.isArray(suite?.suites))
      || (suite.specs !== undefined && !Array.isArray(suite.specs))
      || (suite.suites !== undefined && !Array.isArray(suite.suites))) {
      invalid(`invalid suite at ${location}`);
      return;
    }
    for (const [index, spec] of (suite.specs ?? []).entries()) {
      const label = `${location}.specs[${index}]`;
      if (typeof spec?.file !== 'string' || !spec.file || typeof spec.id !== 'string' || !spec.id
        || !Array.isArray(spec.tests) || !spec.tests.length) {
        invalid(`incomplete test spec at ${label}`);
        continue;
      }
      const file = repoPath(path.resolve(rootDir, spec.file));
      for (const [testIndex, test] of spec.tests.entries()) {
        const testLabel = `${file} (${spec.id}, test #${testIndex + 1})`;
        if (typeof test?.projectId !== 'string') {
          invalid(`missing or invalid projectId for ${testLabel}`);
          continue;
        }
        const id = JSON.stringify([file, spec.id, test.projectId]);
        if (cases.has(id)) {
          invalid(`duplicate Playwright test ID ${id}`);
          continue;
        }
        if (!expectedStatuses.has(test.expectedStatus)) invalid(`unrecognized expectedStatus for ${testLabel}`);
        const knownOutcome = typeof test.status === 'string' && Object.hasOwn(counts, test.status);
        if (!knownOutcome) invalid(`unrecognized test.status for ${testLabel}`);
        if (!Array.isArray(test.results) || (phase === 'execution' && !test.results.length)) {
          invalid(`missing test attempts for ${testLabel}`);
        }
        const attempts = (Array.isArray(test.results) ? test.results : []).map((attempt, retry) => {
          if (!attemptStatuses.has(attempt?.status)) invalid(`unrecognized attempt status for ${testLabel} at attempt ${retry + 1}`);
          if (attempt?.retry !== undefined && attempt.retry !== retry) invalid(`invalid retry sequence for ${testLabel}`);
          return attempt?.status;
        });
        const outcome = playwrightOutcome(test.expectedStatus, attempts);
        if (knownOutcome && test.status !== outcome) invalid(`test.status for ${testLabel} disagrees with attempts (reported ${test.status}, computed ${outcome})`);
        counts[outcome]++;
        cases.set(id, { file, attempts, outcome, expectedStatus: test.expectedStatus });
      }
    }
    for (const [index, child] of (suite.suites ?? []).entries()) visit(child, `${location}.suites[${index}]`);
  }
  if (validRoot && Array.isArray(report.suites)) {
    for (const [index, suite] of report.suites.entries()) visit(suite, `suites[${index}]`);
    for (const [key, count] of Object.entries(counts)) {
      if (Number.isSafeInteger(stats?.[key]) && stats[key] !== count) {
        invalid(`stats.${key} disagrees with test records (reported ${stats[key]}, computed ${count})`);
      }
    }
  }
  return cases;
}

const fileSet = cases => [...new Set([...cases].map(test => test.file))].sort();
const missing = (list, found) => list.filter(item => !found.has(item));

export function inspectUiExecution({ scope, expectedFiles, discovery, execution }) {
  const issues = [];
  const planned = reportedTests(discovery, 'discovery', issues);
  const reported = reportedTests(execution, 'execution', issues);
  const completed = new Map();
  const counts = { passed: 0, failed: 0, timedOut: 0, skipped: 0, flaky: 0, interrupted: 0, retried: 0 };
  const attemptHistory = [];
  let skippedAttempt = false;
  let interruptedAttempt = false;
  let unexpectedExpectation = false;
  for (const [id, test] of reported) {
    const last = test.attempts.at(-1);
    if (completedStatuses.has(last)) completed.set(id, test);
    if (test.attempts.length > 1) counts.retried++;
    if (test.attempts.length !== 1 || last !== 'passed') {
      attemptHistory.push({ id, first: test.attempts[0], attempts: test.attempts, outcome: test.outcome });
    }
    skippedAttempt ||= test.attempts.includes('skipped');
    interruptedAttempt ||= test.attempts.includes('interrupted');
    unexpectedExpectation ||= test.expectedStatus === 'failed' || test.expectedStatus === 'skipped';

    if (last === 'interrupted') counts.interrupted++;
    else if (last === 'skipped') counts.skipped++;
    else if (last === 'timedOut') { counts.timedOut++; counts.failed++; }
    else if (last === 'failed' || test.outcome === 'unexpected') counts.failed++;
    else if (last === 'passed') {
      if (test.outcome === 'flaky') counts.flaky++;
      else if (test.outcome === 'expected') counts.passed++;
    }
  }
  const executedFiles = fileSet(completed.values());
  const discoveredFiles = fileSet(planned.values());
  const missingDiscoveredFiles = missing(expectedFiles, new Set(discoveredFiles));
  const unexpectedDiscoveredFiles = missing(discoveredFiles, new Set(expectedFiles));
  const missingExecutedFiles = missing(expectedFiles, new Set(executedFiles));
  const missingTestIds = missing([...planned.keys()], completed);
  const unexpectedTestIds = missing([...reported.keys()], planned);
  if (!planned.size) issues.push('No Playwright tests discovered');
  if (!completed.size) issues.push('No Playwright tests completed');
  if (missingDiscoveredFiles.length || unexpectedDiscoveredFiles.length) issues.push('Playwright discovery does not match files in scope');
  if (missingExecutedFiles.length) issues.push('Expected Playwright files did not execute');
  if (missingTestIds.length || unexpectedTestIds.length || completed.size !== planned.size) issues.push('Playwright execution does not match discovery');
  if (skippedAttempt) issues.push('Unexpected skipped Playwright tests');
  if (interruptedAttempt) issues.push('Interrupted Playwright attempts');
  if (unexpectedExpectation) issues.push('Playwright tests declared an expected failure or skip');
  if (counts.failed) issues.push('Playwright reported test failures');
  if (counts.flaky) issues.push('Playwright reported flaky tests that only passed after retry');
  if (counts.retried && !counts.flaky && !counts.failed) issues.push('Unexpected Playwright retries');
  return {
    scope, expectedFiles, executedFiles,
    expected: planned.size, executed: completed.size, total: reported.size,
    ...counts, attemptHistory,
    missingDiscoveredFiles, unexpectedDiscoveredFiles, missingExecutedFiles, missingTestIds, unexpectedTestIds,
    issues,
  };
}

function readReport(file) {
  let contents;
  try {
    contents = fs.readFileSync(file, 'utf8');
  } catch (error) {
    const detail = error.code === 'ENOENT' ? 'file is missing' : `cannot read file: ${error.message}`;
    return { report: null, reportError: detail };
  }
  if (!contents.trim()) return { report: null, reportError: 'file is empty' };
  try {
    return { report: JSON.parse(contents) };
  } catch (error) {
    return { report: null, reportError: `invalid JSON: ${error.message}` };
  }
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
    ...readReport(reportFile),
  };
}

export function checkVisualBaselines(directory, scope, {
  platform = process.platform,
  ci = !!process.env.CI,
  candidates = process.env.ORBIT_UI_VISUAL_CANDIDATES === '1',
  compare = process.env.ORBIT_UI_VISUAL === 'compare',
} = {}) {
  const relative = `${uiTestDir}/baselines/${platform}`;
  const summary = `Visual baseline preflight [${scope}, ${platform}]`;
  const details = { scope, platform, directory: relative };
  if (candidates && ci) {
    return { ...details, status: 'blocked', message: `${summary}: CI requires strict comparisons; ORBIT_UI_VISUAL_CANDIDATES=1 is not allowed here` };
  }
  if (candidates) return { ...details, status: 'candidate', message: `${summary}: candidate capture requested` };

  try {
    const policyPath = `${uiTestDir}/visual-policy.json`;
    const policy = JSON.parse(fs.readFileSync(path.join(directory, policyPath), 'utf8'));
    if (typeof policy?.galleryApproved !== 'boolean' || typeof policy.settingsApproved !== 'boolean') {
      throw new Error(`missing galleryApproved or settingsApproved in ${policyPath}`);
    }
    const required = [];
    if (scope !== 'app' && (compare || policy.galleryApproved)) required.push('gallery');
    // Both account.spec.ts and settings.spec.ts use settingsApproved for strict comparisons.
    if (scope !== 'gallery' && (compare || policy.settingsApproved)) required.push('account', 'settings');
    if (!required.length) return { ...details, required, status: 'not-required', message: `${summary}: no approved groups selected` };

    let files;
    try {
      files = fs.readdirSync(path.join(directory, relative), { withFileTypes: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      files = [];
    }
    const images = new Set(files.filter(file => file.isFile() && file.name.endsWith('.png')).map(file => file.name));
    const groupsMissing = required.filter(group => ![...images].some(file => file.startsWith(group + '-')));
    const inScope = file => required.some(group => file.startsWith(group + '-'))
      || (required.includes('settings') && file.startsWith('help-'));
    const approvedFiles = new Set();
    if (platform === 'linux' || platform === 'win32') {
      // The original full inventory also supplies the shared approved names for Windows.
      const provenancePath = `${uiTestDir}/baselines/linux-provenance.json`;
      const { hashes } = JSON.parse(fs.readFileSync(path.join(directory, provenancePath), 'utf8'));
      if (!hashes || typeof hashes !== 'object' || Array.isArray(hashes) || !Object.keys(hashes).length) {
        throw new Error(`missing approved image inventory in ${provenancePath}`);
      }
      for (const file of Object.keys(hashes)) if (inScope(file)) approvedFiles.add(file);
    }
    for (const review of Object.values(policy)) {
      // Older review records use "windows"; Playwright's platform directory is "win32".
      for (const platformKey of platform === 'win32' ? ['win32', 'windows'] : [platform]) {
        for (const file of Object.keys(review?.[platformKey]?.hashes ?? {})) {
          if (inScope(file)) approvedFiles.add(file);
        }
      }
    }
    const requiredFiles = [...approvedFiles].sort();
    const filesMissing = requiredFiles.filter(file => !images.has(file));
    const checked = { ...details, required, requiredFiles, availableImages: images.size, groupsMissing, filesMissing };
    if (groupsMissing.length || filesMissing.length) {
      return { ...checked, status: 'blocked', message: `${summary}: missing approved baselines in ${relative} (missing groups: ${groupsMissing.join(', ') || 'none'}, missing approved files: ${filesMissing.length})` };
    }
    return { ...checked, status: 'ready', message: `${summary}: approved baselines present for ${required.join(', ')} in ${relative}` };
  } catch (error) {
    return { ...details, status: 'blocked', message: `${summary}: cannot verify approved baselines: ${error.message}` };
  }
}

function candidateCommit() {
  return execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: root, encoding: 'utf8' }).trim();
}

// Recompute the result from this invocation's raw reports, including every attempt.
export function verifyUiReceipt(output, { scope, commit, runId }) {
  const receipt = JSON.parse(fs.readFileSync(path.join(output, 'execution-receipt.json'), 'utf8'));
  assert.equal(receipt.runId, runId, 'Stale UI receipt');
  assert.equal(receipt.commit, commit, 'UI receipt commit mismatch');
  assert.equal(candidateCommit(), commit, 'Checkout changed during UI verification');
  assert.equal(receipt.scope, scope);
  assert.equal(receipt.discoveryExit, 0);
  assert.equal(receipt.executionExit, 0);
  assert.equal(receipt.visualMode, 'strict');
  assert.equal(receipt.strictVisualVerified, true);
  const preflight = checkVisualBaselines(root, scope);
  assert.equal(preflight.status, 'ready');
  assert.deepEqual(receipt.visualPreflight, preflight);
  assert.equal(path.dirname(fs.realpathSync(receipt.raw)), fs.realpathSync(output));
  const reports = ['discovery', 'execution'].map(name => {
    const data = JSON.parse(fs.readFileSync(path.join(receipt.raw, name + '.json'), 'utf8'));
    assert.equal(data.config.rootDir, path.join(root, uiTestDir));
    return data;
  });
  const proof = inspectUiExecution({ scope, expectedFiles: filesInScope(scope), discovery: reports[0], execution: reports[1] });
  assert.deepEqual(proof.issues, []);
  for (const [key, value] of Object.entries(proof)) assert.deepEqual(receipt[key], value, 'UI receipt mismatch: ' + key);
  return receipt;
}

function saveReceipt(output, receipt, identity) {
  const status = receipt.visualPreflight.status;
  const visualMode = status === 'candidate' || status === 'blocked' ? status : 'strict';
  // Readiness only describes the files on disk. Attest after both Playwright phases and receipt validation.
  const strictVisualVerified = status === 'ready' && receipt.discoveryExit === 0 && receipt.executionExit === 0
    && receipt.expected > 0 && receipt.executed === receipt.expected && receipt.passed === receipt.expected
    && receipt.issues.length === 0;
  const result = { ...receipt, ...identity, visualMode, strictVisualVerified };
  fs.writeFileSync(path.join(output, 'execution-receipt.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  if (receipt.issues.length) process.exitCode = 1;
  else if (status === 'ready') verifyUiReceipt(output, result);
  else if (process.env.CI) throw new Error('CI requires verified visual evidence');
}

function main(args = process.argv.slice(2)) {
  const unknown = args.find(arg => arg !== '--formal-zero-retries');
  if (unknown !== undefined) throw new Error(`Unknown argument: ${unknown}`);
  const executionArgs = args.includes('--formal-zero-retries') ? ['--retries=0'] : [];
  const ci = !!process.env.CI;
  const candidates = process.env.ORBIT_UI_VISUAL_CANDIDATES === '1';
  // Candidate mode in CI receives a blocked receipt even with a valid non-full scope.
  const scope = uiTestScope(process.env.ORBIT_UI_SCOPE, ci && !candidates);
  const output = process.env.ORBIT_UI_QA_DIR
    ? path.resolve(process.env.ORBIT_UI_QA_DIR)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ui-execution-'));
  fs.mkdirSync(output, { recursive: true });
  const identity = { commit: candidateCommit(), runId: process.env.ORBIT_VERIFY_RUN_ID || randomUUID() };
  const expectedFiles = filesInScope(scope);
  const visualPreflight = checkVisualBaselines(root, scope, { ci, candidates });
  console.log(visualPreflight.message);
  if (visualPreflight.status === 'blocked') {
    saveReceipt(output, {
      scope, expectedFiles, executedFiles: [], expected: null, executed: 0, total: 0,
      passed: 0, failed: 0, timedOut: 0, skipped: 0, flaky: 0, interrupted: 0, retried: 0,
      visualPreflight, discoveryExit: null, executionExit: null, issues: [visualPreflight.message],
    }, identity);
    return;
  }
  // Separate invocations never share a JSON file, even if the second process exits before its reporter runs.
  const raw = fs.mkdtempSync(path.join(output, 'playwright-'));
  const discovery = runPlaywright(raw, scope, 'discovery', ['--list']);
  const discoveryIssues = [];
  const planned = fileSet(reportedTests(discovery.report, 'discovery', discoveryIssues).values());
  const canRun = discovery.exit === 0 && !discoveryIssues.length && planned.length === expectedFiles.length
    && planned.every((file, index) => file === expectedFiles[index]) && planned.length > 0;
  const execution = canRun ? runPlaywright(raw, scope, 'execution', executionArgs) : null;
  const receipt = inspectUiExecution({ scope, expectedFiles, discovery: discovery.report, execution: execution?.report });
  receipt.raw = raw;
  receipt.visualPreflight = visualPreflight;
  receipt.discoveryExit = discovery.exit;
  receipt.executionExit = execution?.exit ?? null;
  for (const [name, step] of [['discovery', discovery], ['execution', execution]]) {
    if (step?.reportError) receipt.issues.push(`Playwright ${name}.json: ${step.reportError}`);
    if (step?.exit) receipt.issues.push(`Playwright ${name} exited with ${step.error || step.exit}`);
  }
  saveReceipt(output, receipt, identity);
  if (process.env.ORBIT_UI_GITHUB_STRICT === '1' && !receipt.issues.length) {
    // Keep successful CI timings queryable without publishing test data or traces.
    // Spec IDs map back to the discovery report for this commit.
    const timings = [];
    function collect(suite) {
      for (const spec of suite.specs ?? []) {
        for (const test of spec.tests) {
          timings.push([spec.id, test.results.reduce((ms, result) => ms + result.duration, 0)]);
        }
      }
      for (const child of suite.suites ?? []) collect(child);
    }
    collect(execution.report);
    console.log('::group::UI timings by spec ID (slowest first)');
    for (const row of timings.sort((a, b) => b[1] - a[1])) console.log('UI timing (ms)', JSON.stringify(row));
    console.log('::endgroup::');
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
