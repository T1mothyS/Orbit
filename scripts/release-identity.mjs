import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

function validVersion(value) {
  if (typeof value !== 'string') return false;
  const match = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-(\d\d)(\d\d)(\d\d)\.([01]\d|2[0-3])[0-5]\d$/.exec(value);
  if (!match) return false;
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(2000 + Number(year), Number(month) - 1, Number(day)));
  return date.toISOString().slice(2, 10) === [year, month, day].join('-');
}

// Orbit's archive reader uses top-level "## <version>" lines. Never count examples as entries.
function releaseHeadings(changelog) {
  const headings = [];
  let fence = '', comment = false;
  for (const line of changelog.split(/\r?\n/)) {
    if (fence) {
      const end = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (end?.[1].startsWith(fence)) fence = '';
      continue;
    }
    // Accept standalone archive comments, not arbitrary HTML blocks or indented release titles.
    if (comment || /^ {0,3}<!--/.test(line)) {
      const end = line.indexOf('-->');
      if (end >= 0 && line.slice(end + 3).trim()) return [];
      comment = end < 0;
      continue;
    }
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] || '';
    if (fence) continue;
    if (/^ {0,3}</.test(line)) return [];
    if (/^ {0,3}##(?:[ \t]|$)/.test(line)) {
      if (!/^## \S+[ \t]*$/.test(line)) return [];
      headings.push(line.slice(3).trim());
    }
  }
  return comment || fence ? [] : headings;
}

export function versionErrors(pkg, lock, changelog) {
  const errors = [];
  const version = pkg?.version;
  if (!validVersion(version)) errors.push('Invalid package.json version');
  if (!lock) errors.push('Missing package-lock.json');
  else if (lock.version !== version || lock.packages?.['']?.version !== version) errors.push('package.json/lock versions disagree');
  const headings = releaseHeadings(changelog);
  if (headings[0] !== version || headings.filter(entry => entry === version).length !== 1) {
    errors.push('CHANGELOG.md must start with a single entry for the package.json version');
  }
  return errors;
}

// Read the files from one Git object, even when the checkout has already moved.
export function releaseIdentity(directory, commit, requireTag = false) {
  if (typeof commit !== 'string' || !/^[a-f0-9]{40}$/.test(commit)) throw new Error('Expected a full Git commit');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  Object.assign(env, { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' });
  const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: directory, env, stdio: 'pipe', maxBuffer: 16 * 1024 * 1024,
  });
  if (git('cat-file', '-t', commit).toString().trim() !== 'commit') throw new Error('Expected a commit object');
  const files = ['package.json', 'package-lock.json', 'CHANGELOG.md'];
  const entries = git('ls-tree', '-z', commit, '--', ...files).toString().split('\0');
  const [pkg, lock, changes] = files.map(name => {
    const entry = entries.find(line => line.endsWith('\t' + name));
    if (!entry || !/^100(?:644|755) blob /.test(entry)) throw new Error('Missing regular file: ' + name);
    return git('cat-file', 'blob', commit + ':' + name);
  });
  const manifest = JSON.parse(pkg);
  const errors = versionErrors(manifest, JSON.parse(lock), changes.toString());
  if (errors.length) throw new Error(errors.join('\n'));

  // Do not peel the ref first. It can be lightweight, point at another tag, or be an alias.
  const tag = 'V' + manifest.version;
  const ref = 'refs/tags/' + tag;
  let tagged = true;
  try { git('show-ref', '--verify', '--quiet', ref); }
  catch (error) {
    if (error.status !== 1) throw error;
    tagged = false;
  }
  if (tagged) {
    const object = git('show-ref', '--verify', '--hash', ref).toString().trim();
    if (git('cat-file', '-t', object).toString().trim() !== 'tag') throw new Error('Expected an annotated tag');
    const header = git('cat-file', 'tag', object).toString().split('\n', 3);
    if (header[0] !== 'object ' + commit || header[1] !== 'type commit' || header[2] !== 'tag ' + tag) {
      throw new Error('Release tag does not bind the specified name and commit');
    }
  } else if (requireTag) throw new Error('Release tag missing locally');
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  return {
    commit, tree: git('rev-parse', commit + '^{tree}').toString().trim(), version: manifest.version, tag, tagged,
    packageSha256: sha256(pkg), lockSha256: sha256(lock),
  };
}

const script = fileURLToPath(import.meta.url);
function checkArchive(source, archive, sha256) {
  const verifier = path.join(path.dirname(script), 'operations', 'verify-release-archive.py');
  let result;
  try {
    result = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
      '-I', '-B', verifier, path.resolve(archive), '--sha256', sha256, '--commit', source.commit,
      '--version', source.version, '--package-sha256', source.packageSha256, source.lockSha256,
    ], { encoding: 'utf8', stdio: 'pipe' }));
  } catch (error) {
    let code;
    try { code = JSON.parse(error.stdout).error; } catch { /* no verifier report */ }
    throw new Error(/^[A-Z_]+$/.test(code) ? code : 'Archive verification failed, check Python 3 and the verifier');
  }
  if (result?.ok !== true || result.commit !== source.commit || result.version !== source.version ||
      result.sha256 !== sha256 || result.platform !== 'linux-x64') throw new Error('Archive report mismatch');
  return result;
}

export function checkReadiness(source, record) {
  if (record?.status !== 'ready' || record.commit !== source.commit || record.version !== source.version) {
    throw new Error('Readiness does not identify the packaged commit and version');
  }
}

function readReadiness(file) {
  if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular readiness file');
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size > 65536) throw new Error('Invalid readiness file');
    const bytes = Buffer.alloc(info.size + 1);
    if (fs.readSync(fd, bytes) !== info.size) throw new Error('Incomplete readiness file');
    const raw = bytes.toString('utf8', 0, info.size);
    const record = JSON.parse(raw);
    // /api/ready emits three ASCII strings with no spaces. Allow formatting whitespace,
    // but never silently discard duplicate keys or accept a wrapper as the original response.
    if (!record || Object.keys(record).length !== 3 || JSON.stringify(record) !== raw.replace(/[ \t\r\n]/g, '')) {
      throw new Error('Expected an unambiguous readiness response');
    }
    return record;
  } finally {
    fs.closeSync(fd);
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(script)) {
  try {
    const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
      'require-tag': { type: 'boolean' }, archive: { type: 'string' }, sha256: { type: 'string' }, ready: { type: 'string' },
    } });
    const names = tokens.filter(t => t.kind === 'option').map(t => t.name);
    if (positionals.length !== 1 || new Set(names).size !== names.length || Object.values(values).includes('') ||
        !!values.archive !== !!values.sha256 || (values.sha256 && !/^[a-f0-9]{64}$/.test(values.sha256))) {
      throw new Error('Usage: node scripts/release-identity.mjs <commit> [--require-tag] [--archive FILE --sha256 HEX] [--ready FILE]');
    }
    const result = releaseIdentity(path.resolve(path.dirname(script), '..'), positionals[0], values['require-tag']);
    if (values.archive) result.archive = checkArchive(result, values.archive, values.sha256);
    if (values.ready) {
      checkReadiness(result, readReadiness(values.ready));
      result.readinessMatched = true;
    }
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid identity JSON' : error.message);
    process.exitCode = 1;
  }
}
