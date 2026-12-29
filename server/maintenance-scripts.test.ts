import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import pkg from '../package.json';
import { searchProductHelp } from './product-help.js';

// These are plain-JavaScript CLIs; exercise the same exported code used by their commands.
const { buildProductHelp, helpSections, PRODUCT_HELP_FILES } = await import(new URL('../scripts/build-product-help.mjs', import.meta.url).href);
const { headingAnchors, markdownLinks, rewriteRelativeLinks, checkDocuments, sha256 } = await import(new URL('../scripts/docs-check.mjs', import.meta.url).href);
const { selectChecks, changedFiles } = await import(new URL('../scripts/verify.mjs', import.meta.url).href);
const { regularTestFiles } = await import(new URL('../scripts/test-suite.mjs', import.meta.url).href);
const { archiveHistory, recoverHistory, historyCheck } = await import(new URL('../scripts/history-maintenance.mjs', import.meta.url).href);
const temporary: string[] = [];
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-maintenance-test-')); temporary.push(directory);
  execFileSync('git', ['init', '--quiet', '--object-format=sha1'], { cwd: directory, env: fixtureEnv, stdio: 'pipe' });
  fs.writeFileSync(path.join(directory, '.gitignore'), '.local-docs/\nCONTINUOUS-REQUIREMENTS.md\n');
  return directory;
}
function write(directory: string, name: string, value: string | Buffer) { const file = path.join(directory, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); }
test.after(() => { for (const directory of temporary) { assert(directory.startsWith(path.join(os.tmpdir(), 'orbit-maintenance-test-'))); fs.rmSync(directory, { recursive: true, force: true }); } });

test('reviewed user help covers real product questions without exposing technical contracts', () => {
  const index = buildProductHelp();
  assert.equal(index.version, pkg.version); assert.equal(index.formatVersion, 1);
  assert.deepEqual([...new Set(index.chunks.map((chunk: any) => chunk.source))], PRODUCT_HELP_FILES);
  const scenarios = [
    ['如何创建日程和无日期待办', /日程|待办/, /确认|挂起/],
    ['怎么修改密码', /账户|密码/, /重新登录|登录失效/],
    ['提醒与通知在哪里设置', /提醒|通知/, /免打扰|收件邮箱/],
    ['如何查询知识库和管理条目', /知识库/, /阅读|评论|导出|经历/],
    ['怎么修改日报关注行业', /日报|个人资料/, /关注|行业/],
  ] as const;
  for (const [query, title, behavior] of scenarios) {
    const result = searchProductHelp(query, false, index);
    assert.equal(result.status, 'observed', query); assert(result.matches.some((chunk: any) => title.test(chunk.title) && behavior.test(chunk.content)), query);
    assert(title.test(result.matches[0].title), `First match: ${query}`);
    assert(result.matches.every((chunk: any) => !chunk.admin && ['docs/QUICK-START.md', 'docs/USER-GUIDE.md', 'docs/LIBRARY.md'].includes(chunk.source)));
  }
  for (const chunk of index.chunks) {
    assert.equal(chunk.contentHash, sha256(chunk.content));
    assert.equal(chunk.sourceHash, sha256(fs.readFileSync(chunk.source, 'utf8')));
    assert.doesNotMatch(chunk.content, /<!-- product-help:/);
    if (!chunk.admin) assert.doesNotMatch(chunk.content, /JWT_SECRET|SMTP_PASS|\/api\/|DIGEST_|\.db\b|server\//);
  }
  const admin = searchProductHelp('产品助手与受控运行诊断', true, index);
  assert(admin.matches.some((chunk: any) => chunk.source === 'docs/ARCHITECTURE.md' && chunk.admin));
  assert(!searchProductHelp('产品助手与受控运行诊断', false, index).matches.some((chunk: any) => chunk.source === 'docs/ARCHITECTURE.md'));
});

test('help markers inherit only within a heading tree, reject ambiguous metadata, and ignore examples', () => {
  const raw = '# Internal\n\n## User\n<!-- product-help: user -->\nUser instructions retained.\n### Child\nChild instructions retained.\n## Internal sibling\nPrivate instructions retained.\n```md\n## Fake\n<!-- product-help: user -->\n```\n';
  const sections = helpSections(raw, 'docs/USER-GUIDE.md');
  assert.deepEqual(sections.map((section: any) => [section.title, section.admin]), [['Internal', true], ['User', false], ['Child', false], ['Internal sibling', true]]);
  assert.throws(() => helpSections('# A\n<!-- product-help: everyone -->', 'docs/USER-GUIDE.md'));
  assert.throws(() => helpSections('# A\nbody\n<!-- product-help: user -->', 'docs/USER-GUIDE.md'));
  assert.throws(() => helpSections('# A\n<!-- product-help: user -->\n<!-- product-help: admin -->', 'docs/USER-GUIDE.md'));
  assert.throws(() => helpSections('# A\n<!-- product-help: user -->', 'docs/ARCHITECTURE.md'));
});

test('Markdown checks understand unicode/duplicate anchors, directory links and reversible moved links', () => {
  const anchors = headingAnchors('# 中文 `API`\n## 重复\n## 重复\n```md\n# Hidden\n```');
  assert(anchors.has('中文-api')); assert(anchors.has('重复-1')); assert(!anchors.has('hidden'));
  const text = '[one](docs/guide.md#中文) [two](<assets/a(b).png>)\n[ref]: docs/guide.md\n```md\n[ignored](missing.md)\n```\n';
  assert.equal(markdownLinks(text).length, 3);
  assert.equal(rewriteRelativeLinks(rewriteRelativeLinks(text, 'README.md', 'docs/archive/log.md'), 'docs/archive/log.md', 'README.md'), text);
  const directory = fixture();
  write(directory, 'package.json', JSON.stringify({ version: pkg.version }));
  for (const file of PRODUCT_HELP_FILES) write(directory, file, '# Help\n\nA documented behavior with enough text for an index chunk.\n');
  write(directory, 'README.md', '[directory](docs/) [missing](docs/USER-GUIDE.md#不存在)');
  const result = checkDocuments(directory);
  assert(result.errors.some((message: string) => message.includes('Missing anchor')));
  assert(!result.errors.some((message: string) => message.includes('Missing link')));
  write(directory, 'docs/QUICK-START.md', '# Empty\n');
  assert.throws(() => buildProductHelp(directory), /Empty product-help source/);
  assert.throws(() => { fs.unlinkSync(path.join(directory, 'docs/QUICK-START.md')); checkDocuments(directory); });
});

test('Quick selects affected checks, combines browser scopes and never downgrades CI or shared changes', () => {
  const docs = selectChecks(['route.md']); assert.equal(docs.mode, 'quick'); assert.equal(docs.build, false); assert.deepEqual(docs.tests, []);
  const help = selectChecks(['docs/USER-GUIDE.md']); assert(help.help); assert.equal(help.build, false); assert(help.tests.includes('server/system-assistant.test.ts'));
  const gallery = selectChecks(['src/ui/Button.tsx']); assert.equal(gallery.ui, 'gallery'); assert.equal(gallery.build, false);
  const app = selectChecks(['src/features/settings/sections/DailyReportSettings.tsx']); assert.equal(app.ui, 'app'); assert(app.build);
  for (const files of [['src/ui/Button.tsx', 'src/features/settings/sections/DailyReportSettings.tsx'], ['tests/ui/account.spec.ts', 'tests/ui/gallery.spec.ts']]) assert.equal(selectChecks(files).ui, 'all');
  for (const input of ['package-lock.json', 'server/database/connection.ts', 'server/auth.ts', 'src/hooks/useAuth.ts', 'unmapped-new-module.ts', 'android/app/build.gradle.kts', 'docs/digest-v3-d08-oracle.json', 'protected-tools/tool/VERSION.txt']) assert.equal(selectChecks([input]).mode, 'full', input);
  assert.equal(selectChecks(['route.md'], { ci: true }).mode, 'full'); assert.equal(selectChecks([], { mode: 'release' }).mode, 'release');
  assert.throws(() => selectChecks([])); assert.throws(() => selectChecks(['../private']));
});

test('regular discovery includes the four in-repository suites and Quick selects their affected files', () => {
  const files = regularTestFiles();
  const design = 'tests/ui/design-values.test.ts';
  const bundle = 'scripts/measure-bundle.test.mjs';
  const safety = 'scripts/digest-v3-d08-fact-safety-evaluate.test.ts';
  const operations = 'scripts/orbit_operations_test.py';
  assert.deepEqual(files.filter((file: string) => !file.startsWith('server/')), [design, bundle, safety, operations]);
  assert.deepEqual(files.filter((file: string) => file.startsWith('server/')).sort(),
    fs.readdirSync('server').filter(file => file.endsWith('.test.ts')).map(file => 'server/' + file).sort());
  assert.ok(files.every((file: string) => fs.statSync(file).isFile()));
  for (const [file, suite] of [
    ['src/ui/dateValue.ts', design], ['src/ui/TimePicker.tsx', design], [design, design],
    ['scripts/measure-bundle.mjs', bundle], [bundle, bundle],
    ['scripts/digest-v3-d08-fact-safety-evaluate.ts', safety], [safety, safety],
    ['scripts/digest-v3-offline/digest-v3-offline-extract.ts', safety], ['docs/digest-v3-d08-r3-oracle.json', safety],
    [operations, operations],
  ]) {
    const selected = selectChecks([file]);
    assert.equal(selected.mode, 'quick', file);
    assert.ok(selected.tests.includes(suite), file);
  }
  for (const file of ['src/ui/dateValue.ts', 'src/ui/TimePicker.tsx']) {
    assert.equal(selectChecks([file]).ui, 'gallery');
  }
  assert.equal(selectChecks([design]).ui, null);
  assert.equal(selectChecks([design], { ci: true }).tests, 'all');
});

test('Quick ignores Finder metadata and verifies synchronized versions against the actual base', () => {
  const directory = fixture();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  const commit = () => git('-c', 'user.name=Synthetic', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  write(directory, '.gitignore', fs.readFileSync(new URL('../.gitignore', import.meta.url)));
  const old = '0.1.0-261225.1200', next = '0.1.1-261226.1200';
  const pkg = (version: string) => ({ version, scripts: { build: 'vite build' }, dependencies: { a: '1' } });
  const lock = (version: string) => ({ version, packages: { '': { version }, 'node_modules/a': { version: '1.0.0' } } });
  const set = (file: string, data: unknown) => write(directory, file, JSON.stringify(data));
  set('package.json', pkg(old)); set('package-lock.json', lock(old));
  git('add', '.'); commit();
  const base = git('rev-parse', 'HEAD');
  const plan = (options = {}) => selectChecks(changedFiles(directory, base), { directory, base, ...options });
  write(directory, '.DS_Store', ''); write(directory, 'server/.DS_Store', '');
  assert.deepEqual(changedFiles(directory, base), []);
  write(directory, 'server/schedule-time.ts', 'export {};');
  const source = plan();
  assert.equal(source.mode, 'quick'); assert(source.tests.includes('server/schedule-time.test.ts'));
  set('package.json', pkg(next)); git('add', 'package.json');
  assert.equal(plan().mode, 'full');
  set('package-lock.json', lock(next));
  assert.deepEqual(plan(), { ...source, changed: changedFiles(directory, base) });
  git('add', '.'); commit();
  assert.equal(plan().mode, 'quick');
  assert.equal(plan({ ci: true }).mode, 'full');
  assert.equal(plan({ mode: 'full' }).tests, 'all');
  assert.equal(plan({ mode: 'release' }).mode, 'release');
  for (const change of [{ scripts: { build: 'other' } }, { dependencies: { a: '2' } }, { type: 'module' }]) {
    set('package.json', { ...pkg(next), ...change }); assert.equal(plan().mode, 'full');
  }
  set('package.json', pkg(next));
  const nested = lock(next); nested.packages['node_modules/a'].version = '2.0.0';
  const partial = lock(next); partial.packages[''].version = old;
  for (const change of [nested, partial, lock('invalid')]) {
    set('package-lock.json', change); assert.equal(plan().mode, 'full');
  }
  write(directory, 'package-lock.json', '{'); assert.equal(plan().mode, 'full');
  set('package-lock.json', lock(next));
  for (const file of ['server/auth.ts', 'unknown.ts']) {
    write(directory, file, ''); assert.equal(plan().mode, 'full'); fs.unlinkSync(path.join(directory, file));
  }
});

test('impact collection includes staged, unstaged and untracked files and rejects an invalid base', () => {
  const directory = fixture(); write(directory, 'tracked.md', 'before');
  execFileSync('git', ['add', 'tracked.md'], { cwd: directory });
  execFileSync('git', ['-c', 'user.name=Synthetic', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'fixture'], { cwd: directory });
  const baseline = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' }).trim();
  write(directory, 'staged.md', 'staged'); execFileSync('git', ['add', 'staged.md'], { cwd: directory });
  write(directory, 'tracked.md', 'changed'); write(directory, 'untracked.md', 'new');
  assert.deepEqual(changedFiles(directory, baseline).sort(), ['.gitignore', 'staged.md', 'tracked.md', 'untracked.md']);
  assert.throws(() => changedFiles(directory, '--not-a-ref'));
});

const now = new Date('2026-10-18T04:00:00Z');
function historyFixture() {
  const directory = fixture();
  const original = Buffer.from('\ufeff# Local history\r\n\r\n## 2026-08\r\n### 2026-08-17 task one\r\n原始记录，不改写。\r\n### 2026-08-31 task two\nSecond record\n## 2026-09\n### 2026-09-01 keep entire month\nRecent history\n## 2026-10-18 current task\n<!-- task: running -->\n');
  write(directory, 'CONTINUOUS-REQUIREMENTS.md', original);
  return { directory, original };
}
test('monthly archival preserves original bytes, order, backup and recent/in-progress records; reapply is a no-op', () => {
  const { directory, original } = historyFixture();
  const preview = archiveHistory(directory, { now }); assert.equal(preview.continuous[0].records, 2);
  assert(fs.readFileSync(path.join(directory, 'CONTINUOUS-REQUIREMENTS.md')).equals(original));
  archiveHistory(directory, { now, apply: true });
  const state = JSON.parse(fs.readFileSync(path.join(directory, '.local-docs/history/state.json'), 'utf8'));
  const volume = state.continuous.volumes[0];
  const payload = fs.readFileSync(path.join(directory, volume.file)).subarray(volume.payloadOffset);
  const first = original.indexOf(Buffer.from('## 2026-08')), last = original.indexOf(Buffer.from('## 2026-09'));
  assert(payload.equals(original.subarray(first, last))); assert.equal(sha256(payload), volume.payloadHash);
  const active = fs.readFileSync(path.join(directory, 'CONTINUOUS-REQUIREMENTS.md'));
  assert(active.includes(Buffer.from('2026-09-01'))); assert(active.includes(Buffer.from('<!-- task: running -->'))); assert.equal(active[0], 0xef);
  const backupRoot = path.join(directory, '.local-docs/history/backups');
  assert(fs.readdirSync(backupRoot).some(name => fs.readdirSync(path.join(backupRoot, name)).some(file => file.endsWith('.original') && fs.readFileSync(path.join(backupRoot, name, file)).equals(original))));
  assert.deepEqual(archiveHistory(directory, { now, apply: true }).files, []);
  assert.equal(historyCheck(directory, now).continuous.scanDue, false);
});

test('archive failure can restore the entire original stream and retry; external edits block recovery', () => {
  const { directory, original } = historyFixture();
  assert.throws(() => archiveHistory(directory, { now, apply: true, afterInstall: () => { throw new Error('synthetic interruption'); } }));
  assert(historyCheck(directory, now).pendingRecovery); assert.throws(() => archiveHistory(directory, { now, apply: true }));
  assert(recoverHistory(directory).recovered); assert(fs.readFileSync(path.join(directory, 'CONTINUOUS-REQUIREMENTS.md')).equals(original));
  assert(!fs.existsSync(path.join(directory, '.local-docs/continuous/2026-08.md')));
  archiveHistory(directory, { now, apply: true }); assert.deepEqual(archiveHistory(directory, { now, apply: true }).files, []);
  const conflicting = historyFixture();
  assert.throws(() => archiveHistory(conflicting.directory, { now, apply: true, afterInstall: () => { fs.appendFileSync(path.join(conflicting.directory, 'CONTINUOUS-REQUIREMENTS.md'), '\nexternal edit'); throw new Error('stop'); } }));
  assert.throws(() => recoverHistory(conflicting.directory), /External modification/);
  assert(fs.readFileSync(path.join(conflicting.directory, 'CONTINUOUS-REQUIREMENTS.md'), 'utf8').endsWith('external edit'));
});

test('ambiguous dates, duplicate volumes, modified archives and missing ignore protection fail safely', () => {
  const unsorted = historyFixture(); write(unsorted.directory, 'CONTINUOUS-REQUIREMENTS.md', '# H\n## 2026-09-01 x\n## 2026-08-01 y\n');
  assert.throws(() => archiveHistory(unsorted.directory, { now, apply: true }), /out of order/);
  const undated = historyFixture(); write(undated.directory, 'CONTINUOUS-REQUIREMENTS.md', '# H\n## 2026-08-01 x\n## Unknown task date\noriginal\n## 2026-10-18 keep\n');
  assert.throws(() => archiveHistory(undated.directory, { now, apply: true }), /Undated record boundary/);
  const running = historyFixture(); write(running.directory, 'CONTINUOUS-REQUIREMENTS.md', '# H\n## 2026-08-01 x\n<!-- task: running -->\n## 2026-10-18 keep\n');
  assert.throws(() => archiveHistory(running.directory, { now, apply: true }), /unfinished task/);
  const duplicate = historyFixture(); write(duplicate.directory, '.local-docs/continuous/2026-08.md', 'existing material');
  assert.throws(() => archiveHistory(duplicate.directory, { now, apply: true }), /already exists/);
  const modified = historyFixture(); archiveHistory(modified.directory, { now, apply: true }); fs.appendFileSync(path.join(modified.directory, '.local-docs/continuous/2026-08.md'), 'changed');
  assert.throws(() => archiveHistory(modified.directory, { now, apply: true, forceScan: true }), /archive changed/);
  const invalid = historyFixture(); archiveHistory(invalid.directory, { now, apply: true });
  const statePath = path.join(invalid.directory, '.local-docs/history/state.json'), state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  state.continuous.volumes[0].file = '../private-config'; fs.writeFileSync(statePath, JSON.stringify(state));
  assert.throws(() => archiveHistory(invalid.directory, { now, apply: true, forceScan: true }), /Invalid local volume/);
  const unprotected = historyFixture(); write(unprotected.directory, '.gitignore', '');
  assert.throws(() => archiveHistory(unprotected.directory, { now, apply: true }));
});

test('changelog rolls complete batches to 20 versions, preserves old text/links and is idempotent', () => {
  const directory = fixture();
  const versions = Array.from({ length: 27 }, (_, i) => `## 0.1.${27 - i}-261018.${String(27 - i).padStart(4, '0')}\r\n\r\n原始结论 ${i} [evidence](docs/TEST-MATRIX.md#中文)\r\n\r\n`).join('');
  write(directory, 'CHANGELOG.md', '# Changes\r\n\r\n' + versions);
  const result = archiveHistory(directory, { now, apply: true }); assert.equal(result.archivedVersions, 7);
  const active = fs.readFileSync(path.join(directory, 'CHANGELOG.md'), 'utf8'); assert.equal([...active.matchAll(/^## /gm)].length, 20);
  assert(active.endsWith('\n')); assert(!active.endsWith('\n\n'));
  const archive = fs.readFileSync(path.join(directory, 'docs/archive/changelog/CHANGELOG-2026-10.md'), 'utf8').split('<!-- history-payload:start -->\n')[1];
  assert.equal(rewriteRelativeLinks(archive, 'docs/archive/changelog/CHANGELOG-2026-10.md', 'CHANGELOG.md'), versions.slice(versions.indexOf('## 0.1.7-')));
  assert.deepEqual(archiveHistory(directory, { now, apply: true }).files, []);
  const archiveFile = path.join(directory, 'docs/archive/changelog/CHANGELOG-2026-10.md');
  fs.writeFileSync(archiveFile, fs.readFileSync(archiveFile, 'utf8').replace(/\r?\n/g, '\r\n'));
  const oldPayload = fs.readFileSync(archiveFile, 'utf8').split('<!-- history-payload:start -->\r\n')[1];
  const added = Array.from({ length: 5 }, (_, i) => `## 0.1.${32 - i}-261020.0732\r\n\r\nnew ${i}\r\n\r\n`).join('');
  write(directory, 'CHANGELOG.md', added + active);
  assert.equal(archiveHistory(directory, { now, apply: true }).archivedVersions, 5);
  assert(fs.readFileSync(archiveFile, 'utf8').endsWith(oldPayload), 'Existing CRLF archive payload must remain byte-identical');
  assert.deepEqual(archiveHistory(directory, { now, apply: true }).files, []);
});

test('successive changelog rolls keep one navigation block and stable header spacing', () => {
  const start = '<!-- changelog-archives:start -->', end = '<!-- changelog-archives:end -->';
  for (const eol of ['\n', '\r\n']) {
    const directory = fixture();
    const header = ['# Changes', '', 'Original introduction  ', 'See [help](docs/USER-GUIDE.md).', '', ''].join(eol);
    const versions = (high: number, count: number) => Array.from({ length: count }, (_, i) =>
      ['## 0.2.' + (high - i) + '-261018.1200', '', 'Details ' + (high - i), '', ''].join(eol)).join('');
    const early = '## 0.1.0' + eol + eol + 'No date [link](docs/TASKS.md#status)' + eol;
    const file = path.join(directory, 'CHANGELOG.md');
    let expected = '';
    let active = header + versions(25, 25) + early;
    for (const [high, month] of [[25, '10'], [30, '10'], [35, '11']] as const) {
      const date = new Date('2026-' + month + '-21T12:00:00Z');
      if (high > 25) active = active.replace(/^## /m, versions(high, 5) + '## ');
      expected = active.slice(active.indexOf('## 0.2.' + (high - 20) + '-')) + expected;
      write(directory, 'CHANGELOG.md', active);
      const preview = archiveHistory(directory, { now: date });
      assert.equal(fs.readFileSync(file, 'utf8'), active);
      const result = archiveHistory(directory, { now: date, apply: true });
      assert.deepEqual(result.files, preview.files);
      assert.equal(result.archivedVersions, 5);
      active = fs.readFileSync(file, 'utf8');
      assert.equal(active.split(start).length, 2);
      assert.equal(active.split(start)[0], header);
      assert.equal(active.split(end).length, 2);
      assert.equal(active.split(end)[1], '\n\n' + versions(high, 20).trimEnd() + '\n');
      const links = [...active.matchAll(/docs\/archive\/changelog\/CHANGELOG-2026-(\d\d)\.md/g)].map(match => match[1]);
      assert.deepEqual(links, month === '11' ? ['11', '10'] : ['10']);
      assert.deepEqual(archiveHistory(directory, { now: date, apply: true }).files, []);
    }
    const payload = ['11', '10'].map(month => {
      const name = 'docs/archive/changelog/CHANGELOG-2026-' + month + '.md';
      const contents = fs.readFileSync(path.join(directory, name), 'utf8').split('<!-- history-payload:start -->\n')[1];
      return rewriteRelativeLinks(contents, name, 'CHANGELOG.md');
    }).join('');
    assert.equal(payload, expected);
    assert(payload.endsWith(early));
  }
});

test('version checks compare the leading changelog entry with the package and both lock versions', () => {
  const directory = fixture();
  for (const file of PRODUCT_HELP_FILES) write(directory, file, '# Help\n\nA documented behavior with enough text for an index chunk.\n');
  write(directory, 'package.json', JSON.stringify({ version: pkg.version }));
  const lock = { version: pkg.version, packages: { '': { version: pkg.version } } };
  write(directory, 'package-lock.json', JSON.stringify(lock));
  const logs = (version: string) => '# History\r\n\r\n## ' + version + '\r\n\r\nLocal entry.\r\n';
  write(directory, 'CHANGELOG.md', logs(pkg.version));
  assert.deepEqual(checkDocuments(directory).errors, []);
  for (const value of [logs('0.1.1-261225.0001') + logs(pkg.version), logs(pkg.version) + logs(pkg.version), '# No entry']) {
    write(directory, 'CHANGELOG.md', value);
    assert(checkDocuments(directory).errors.some((message: string) => message.includes('CHANGELOG.md')));
  }
  write(directory, 'CHANGELOG.md', '~~~md\n' + logs(pkg.version) + '~~~\n<!--\n' + logs(pkg.version) + '-->\n');
  assert(checkDocuments(directory).errors.some((message: string) => message.includes('CHANGELOG.md')));
  for (const opening of ['  ~~~md', '<!--', '```md']) {
    write(directory, 'CHANGELOG.md', opening + '\n' + logs(pkg.version) + '~~~~\n');
    assert(checkDocuments(directory).errors.some((message: string) => message.includes('CHANGELOG.md')), opening);
  }
  const entry = logs(pkg.version), other = logs('0.1.1-261225.0001');
  for (const value of ['<pre>\n' + entry + '</pre>\n\n' + other, other.replace('## ', '  ## ') + entry,
    entry + 'Use `<!--`\n' + entry]) {
    write(directory, 'CHANGELOG.md', value);
    assert(checkDocuments(directory).errors.some((message: string) => message.includes('CHANGELOG.md')), value);
  }
  write(directory, 'CHANGELOG.md', 'Use `<!--`\n\n<!-- hidden\n' + other + '-->\n' + entry);
  assert.deepEqual(checkDocuments(directory).errors, []);
  write(directory, 'CHANGELOG.md', logs(pkg.version));
  for (const value of [{ ...lock, version: 'other' }, { ...lock, packages: { '': { version: 'other' } } }]) {
    write(directory, 'package-lock.json', JSON.stringify(value));
    assert(checkDocuments(directory).errors.some((message: string) => message.includes('package.json/lock')));
  }
  fs.unlinkSync(path.join(directory, 'package-lock.json'));
  assert(checkDocuments(directory).errors.some((message: string) => message.includes('package-lock.json')));
});

test('two source checkpoints may share a version, only an exact annotated release tag binds a commit', async () => {
  const directory = fixture();
  const { releaseIdentity } = await import(new URL('../scripts/release-identity.mjs', import.meta.url).href);
  const { APP_CONFIG } = await import('../src/config.js');
  assert.equal(APP_CONFIG.version, pkg.version);
  const version = '0.3.1-261225.2359', tag = 'V' + version;
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Synthetic', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null',
    '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', ...args,
  ], { cwd: directory, env: fixtureEnv, encoding: 'utf8', stdio: 'pipe' }).trim();
  assert.equal(fs.realpathSync(git('rev-parse', '--show-toplevel')), fs.realpathSync(directory));
  const checkpoint = () => {
    git('add', '.'); git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  write(directory, 'package.json', JSON.stringify({ version }));
  write(directory, 'package-lock.json', JSON.stringify({ version, packages: { '': { version } } }));
  write(directory, 'CHANGELOG.md', '## ' + version + '\n\nChange.\n');
  const first = checkpoint();
  write(directory, 'README.md', 'Documentation only.\n');
  const second = checkpoint();
  assert.notEqual(first, second);
  const a = releaseIdentity(directory, first), b = releaseIdentity(directory, second);
  assert.equal(a.version, version); assert.equal(b.version, version);
  assert.equal(a.commit, first); assert.equal(b.commit, second);
  assert.equal(b.tag, tag); assert.equal(b.tagged, false);
  assert.notEqual(a.tree, b.tree);
  assert.equal(b.packageSha256, sha256(JSON.stringify({ version })));
  assert.equal(b.lockSha256, sha256(fs.readFileSync(path.join(directory, 'package-lock.json'))));
  assert.throws(() => releaseIdentity(directory, first, true), /missing/i);
  for (const ref of ['HEAD', '--help', second.slice(0, 7), '0'.repeat(40)]) assert.throws(() => releaseIdentity(directory, ref));
  // Only exercise local refs in this per-test, remote-free repository.
  assert.equal(git('remote'), '');
  git('tag', '-a', tag, '-m', 'synthetic', second);
  assert.throws(() => releaseIdentity(directory, first), /tag/i);
  assert.deepEqual(releaseIdentity(directory, second, true), { ...b, tagged: true });
  write(directory, 'CHANGELOG.md', '## 0.3.2-261226.0000\n');
  assert.deepEqual(releaseIdentity(directory, second, true), { ...b, tagged: true });
  const mismatch = checkpoint();
  assert.throws(() => releaseIdentity(directory, mismatch), /CHANGELOG.md/);
  const next = '0.3.2-261226.0000';
  write(directory, 'package.json', JSON.stringify({ version: next }));
  assert.throws(() => releaseIdentity(directory, checkpoint()), /package.json\/lock/);
  write(directory, 'package-lock.json', JSON.stringify({ version: next, packages: { '': { version: next } } }));
  const third = checkpoint();
  git('tag', 'V' + next, third);
  assert.throws(() => releaseIdentity(directory, third, true), /annotated/i);

  const another = '0.3.3-261226.0000';
  write(directory, 'package.json', JSON.stringify({ version: another }));
  write(directory, 'package-lock.json', JSON.stringify({ version: another, packages: { '': { version: another } } }));
  write(directory, 'CHANGELOG.md', '## ' + another + '\n');
  const fourth = checkpoint();
  git('tag', '-a', 'other', '-m', 'synthetic', fourth);
  git('tag', 'V' + another, 'other');
  assert.throws(() => releaseIdentity(directory, fourth, true), /tag/i);
  assert.throws(() => releaseIdentity(directory, git('rev-parse', 'refs/tags/other')), /commit/i);

  // The CLI must verify the selected object, not the current worktree or the caller's Git repository.
  const cli = path.join(directory, 'scripts/release-identity.mjs');
  write(directory, 'scripts/release-identity.mjs', fs.readFileSync(new URL('../scripts/release-identity.mjs', import.meta.url)));
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, second, ...args], {
    encoding: 'utf8', stdio: 'pipe', env: { ...fixtureEnv, GIT_DIR: '/does/not/exist' },
  });
  const ready = path.join(directory, 'ready.json');
  write(directory, 'ready.json', JSON.stringify({ status: 'ready', version, commit: second }));
  assert.deepEqual(JSON.parse(run('--require-tag', '--ready', ready)), { ...b, tagged: true, readinessMatched: true });
  assert.deepEqual(JSON.parse(run()), { ...b, tagged: true });
  for (const args of [['--archive', ready], ['--sha256', b.packageSha256], ['--ready='], ['--ready', ready, '--ready', ready],
    ['--unknown'], ['--require-tag', '--require-tag'], [first], ['--ready', directory]]) {
    assert.throws(() => run(...args));
  }
  const raw = JSON.stringify({ status: 'ready', version, commit: second });
  for (const body of [JSON.stringify({ status: 'ready', version, commit: first }), '{synthetic-invalid-json', ' '.repeat(65537),
    '{"status":"failed",' + raw.slice(1), '{"comm\\u0069t":"' + first + '",' + raw.slice(1),
    '{"version":"other",' + raw.slice(1), '{"unrelated":true,' + raw.slice(1)]) {
    write(directory, 'ready.json', body);
    assert.throws(() => run('--ready', ready), (error: any) => error.status === 1 && !error.stderr.includes('synthetic'));
  }
});

test('release versions and readiness bind the same packaged commit and product version', async () => {
  const { versionErrors, checkReadiness } = await import(new URL('../scripts/release-identity.mjs', import.meta.url).href);
  function errors(version: string) {
    return versionErrors({ version }, { version, packages: { '': { version } } }, '## ' + version + '\n');
  }
  assert.deepEqual(errors('0.8.9-240229.2359'), []);
  for (const version of ['0.1.0', 'v0.1.0-260101.0000', '0.1.0-260229.0000', '0.1.0-260101.2400', '0.1.0-260101.0160']) {
    assert(errors(version).length, version);
  }
  const source = { commit: 'a'.repeat(40), version: pkg.version };
  const ready = { status: 'ready', ...source };
  assert.doesNotThrow(() => checkReadiness(source, ready));
  for (const reply of [null, { status: 'ok' }, { ...ready, status: 'unavailable' }, { ...ready, commit: null },
    { ...ready, commit: 'b'.repeat(40) }, { ...ready, version: '0.1.0-260101.0000' }]) {
    assert.throws(() => checkReadiness(source, reply), /readiness/i);
  }
});
