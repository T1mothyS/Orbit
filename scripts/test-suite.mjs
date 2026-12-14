import assert from 'node:assert/strict';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export const designValuesTest = 'tests/ui/design-values.test.ts';
export const measureBundleTest = 'scripts/measure-bundle.test.mjs';
export const factSafetyTest = 'scripts/digest-v3-d08-fact-safety-evaluate.test.ts';
export const operationsTest = 'scripts/orbit_operations_test.py';

export function regularTestFiles(directory = root) {
  const serviceTests = fs.readdirSync(path.join(directory, 'server'), { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.ts'))
    .map(entry => 'server/' + entry.name).sort();
  return [...serviceTests, designValuesTest, measureBundleTest, factSafetyTest, operationsTest];
}

export function nodeTestEnvironment(source = process.env) {
  const { DATA_DIR, ORBIT_OPERATIONS_DIR, ORBIT_SUITE_RECEIPT, ...inherited } = source;
  return { ...inherited, NODE_ENV: 'test' };
}

function run(executable, args, env) {
  const result = spawnSync(executable, args, { cwd: root, stdio: 'inherit', env });
  if (result.error) console.error(`${executable}: ${result.error.message}`);
  return result.status ?? 1;
}

// A second Node reporter records completed files, independently of the human-readable TAP stream.
export default async function* fileReporter(events) {
  const files = [];
  let total;
  for await (const { type, data } of events) {
    if (type !== 'test:summary') continue;
    if (data.file) files.push({ file: path.relative(root, data.file).split(path.sep).join('/'), ...data.counts });
    else total = data.counts;
  }
  yield JSON.stringify({ files, total });
}

export function verifySuiteReceipt(proof, commit, runId, expected = regularTestFiles()) {
  assert.equal(proof.commit, commit);
  assert.equal(proof.runId, runId);
  assert.deepEqual(proof.node.files.map(item => item.file).sort(), expected.filter(f => f !== operationsTest).sort());
  let count = 0;
  for (const entry of [...proof.node.files, proof.node.total]) {
    assert.ok(Number.isSafeInteger(entry.tests) && entry.tests > 0 && entry.tests === entry.passed, entry.file);
    assert.deepEqual([entry.failed, entry.cancelled, entry.skipped, entry.todo], [0, 0, 0, 0]);
    if (entry !== proof.node.total) count += entry.tests;
  }
  assert.equal(count, proof.node.total.tests);
  const { planned, executed, skipped, successful } = proof.python;
  assert.ok(successful === true && Array.isArray(planned) && planned.length > 0);
  assert.deepEqual(executed, planned);
  assert.equal(new Set(planned).size, planned.length);
  if (process.platform !== 'win32') assert.equal(skipped, 0);
}

function runOperations(args = [], env = process.env) {
  return run(process.platform === 'win32' ? 'python' : 'python3', ['-B', operationsTest, '-v', ...args], env);
}

function regularRun(nodeTests) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-suite-'));
  const nodeFile = path.join(temp, 'node.json');
  const pythonFile = path.join(temp, 'python.json');
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const commit = head();
  try {
    const nodeExit = run(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap',
      '--test-reporter-destination=stdout', '--test-reporter=./scripts/test-suite.mjs',
      '--test-reporter-destination=' + nodeFile, ...nodeTests], nodeTestEnvironment());
    const pythonExit = runOperations([], { ...process.env, ORBIT_PYTHON_RECEIPT: pythonFile });
    if (nodeExit || pythonExit) return nodeExit || pythonExit;
    const proof = { commit, runId: process.env.ORBIT_VERIFY_RUN_ID ?? path.basename(temp),
      node: JSON.parse(fs.readFileSync(nodeFile, 'utf8')), python: JSON.parse(fs.readFileSync(pythonFile, 'utf8')) };
    verifySuiteReceipt(proof, head(), proof.runId);
    const json = JSON.stringify(proof);
    if (process.env.ORBIT_SUITE_RECEIPT) fs.writeFileSync(process.env.ORBIT_SUITE_RECEIPT, json, { flag: 'wx' });
    console.log('Orbit suite receipt ' + json);
    return 0;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  if (args[0] === '--operations') {
    process.exitCode = runOperations(args.slice(1));
  } else {
    const files = regularTestFiles();
    const nodeTests = files.filter(file => file !== operationsTest);
    // Explicit Node filters remain a diagnostic scope and do not attest the regular suite.
    process.exitCode = args.length
      ? run(process.execPath, ['--import', 'tsx', '--test', ...args, ...nodeTests], nodeTestEnvironment())
      : regularRun(nodeTests);
  }
}
