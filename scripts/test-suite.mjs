import { spawnSync } from 'node:child_process';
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
  const { DATA_DIR, ORBIT_OPERATIONS_DIR, ...inherited } = source;
  return { ...inherited, NODE_ENV: 'test' };
}

function run(executable, args, env) {
  const result = spawnSync(executable, args, { cwd: root, stdio: 'inherit', env });
  if (result.error) console.error(`${executable}: ${result.error.message}`);
  return result.status ?? 1;
}

function runOperations(args = []) {
  return run(process.platform === 'win32' ? 'python' : 'python3', ['-B', operationsTest, '-v', ...args]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--operations') {
    process.exitCode = runOperations(args.slice(1));
  } else {
    const files = regularTestFiles();
    const nodeTests = files.filter(file => file !== operationsTest);
    const nodeExit = run(process.execPath, ['--import', 'tsx', '--test', ...args, ...nodeTests], nodeTestEnvironment());
    // Node-specific filters remain usable; the default suite also runs Python.
    const operationsExit = args.length ? 0 : runOperations();
    process.exitCode = nodeExit || operationsExit;
  }
}
