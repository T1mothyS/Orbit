// Run from a clean Linux checkout after the client and product help build.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import ts from 'typescript';

const [destination, commit] = process.argv.slice(2);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (process.platform !== 'linux' || process.arch !== 'x64' ||
    !/^[a-f0-9]{40}$/.test(commit) || git('rev-parse', 'HEAD') !== commit ||
    git('status', '--porcelain', '--untracked-files=no')) throw new Error('Expected a clean frozen Linux x64 source tree');
const root = path.resolve(destination);
fs.mkdirSync(root); // Refuse an existing tree, including an existing node_modules.
const tracked = new Set(git('ls-files', '-z').split('\0').filter(Boolean));
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const files = new Set([
  'package.json', 'package-lock.json', 'tsconfig.json',
  'assets/fonts/NotoSansSC.ttf', 'assets/fonts/OFL.txt', 'protected-tools',
  'project-evolution/generated.json', 'scripts/verify-linux-release.mjs',
  'scripts/operations/sample-linux-resources.py',
]);

// Resolve local .js specifiers back to their TypeScript sources, as tsx does.
function visit(file) {
  if (files.has(file)) return;
  if (!tracked.has(file) || !/^(server|src)\//.test(file) || /\.(test|fixture)\.ts$/.test(file))
    throw new Error('Unexpected Linux runtime source: ' + file);
  files.add(file);
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  function walk(node) {
    let spec = node.moduleSpecifier;
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(source) === 'require')) spec = node.arguments[0];
    if (spec && !node.importClause?.isTypeOnly && !node.isTypeOnly) {
      if (!ts.isStringLiteral(spec)) throw new Error('Review dynamic runtime import in ' + file);
      const name = spec.text;
      if (name.startsWith('.')) {
        const target = path.join(path.dirname(file), name);
        const base = target.replace(/\.js$/, '');
        const resolved = [target, base + '.ts', base + '.tsx', base + '.js', base + '/index.ts'].find(p => tracked.has(p));
        if (!resolved) throw new Error('Unresolved runtime import: ' + target);
        visit(resolved);
      } else if (!isBuiltin(name)) {
        const dependency = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
        if (!Object.hasOwn(pkg.dependencies, dependency)) throw new Error('Undeclared runtime dependency: ' + dependency);
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
}
for (const entry of ['server/index.ts', 'server/file-parser-worker.mjs', 'server/archive-validation.mjs', 'server/workbuddy-restricted.mjs']) visit(entry);
for (const name of ['package.json', 'package-lock.json']) fs.copyFileSync(name, path.join(root, name));
execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit' });
const archive = root + '.sources.tar';
git('archive', '--format=tar', '--output=' + archive, commit, '--', ...files);
execFileSync('tar', ['-xf', archive, '-C', root]);
fs.unlinkSync(archive);
fs.cpSync('dist', path.join(root, 'dist'), { recursive: true });
fs.copyFileSync('server/.product-help.json', path.join(root, 'server/.product-help.json'));
