#!/usr/bin/env python3
"""Verify a frozen Linux Orbit archive without extracting it."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import posixpath
import re
import stat
import tarfile

ROOT = 'smart-schedule-agent'
MANIFEST = '.release-manifest.json'
REQUIRED = {
    'package.json', 'package-lock.json', 'server/index.ts', 'server/.product-help.json',
    'dist/index.html', 'protected-tools/manifest.json', 'project-evolution/generated.json',
    'node_modules/tsx/dist/cli.mjs',
}
FORBIDDEN = {
    '.env', '.git', '.local-docs', 'data', 'AGENTS.md', 'AGENTS.local.md',
    'DEPLOY.md', 'CONTINUOUS-REQUIREMENTS.md',
}
CHUNK = 1024 ** 2
BLOCK = 4096


def digest(stream):
    checksum = hashlib.sha256()
    for block in iter(lambda: stream.read(CHUNK), b''):
        checksum.update(block)
    return checksum.hexdigest()


def release_path(name):
    parts = name.split('/')
    if (parts[0] != ROOT or any(part in ('', '.', '..') for part in parts)
            or '\\' in name or any(ord(char) < 32 or ord(char) == 127 for char in name)):
        raise ValueError('ARCHIVE_PATH_INVALID')
    if len(parts) > 1 and parts[1] in FORBIDDEN:
        raise ValueError('ARCHIVE_SERVER_FILES_FORBIDDEN')
    return '/'.join(parts[1:])


def read_manifest(stream):
    raw = stream.read(2 * CHUNK + 1)
    if len(raw) > 2 * CHUNK:
        raise ValueError('RELEASE_MANIFEST_SIZE')
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError('RELEASE_MANIFEST_FORMAT')
    return value


def validate_links(members, links):
    for name in members:
        parts = name.split('/')
        if any(members.get('/'.join(parts[:length])) in ('file', 'link') for length in range(1, len(parts))):
            raise ValueError('ARCHIVE_PATH_THROUGH_NON_DIRECTORY')
    for target in links.values():
        # npm .bin links should target a member packaged in the same dependency tree.
        if members.get(target) not in ('file', 'directory'):
            raise ValueError('ARCHIVE_LINK_TARGET_MISSING')


PRODUCTION_FILES = {
    'tsconfig.json', 'server/file-parser-worker.mjs', 'server/archive-validation.mjs',
    'assets/fonts/NotoSansSC.ttf', 'assets/fonts/OFL.txt', 'scripts/verify-linux-release.mjs',
    'scripts/operations/sample-linux-resources.py', 'node_modules/sql.js/dist/sql-wasm.wasm',
    'node_modules/@esbuild/linux-x64/bin/esbuild', 'node_modules/esbuild/lib/main.js',
    'node_modules/pdfjs-dist/cmaps/Adobe-GB1-UCS2.bcmap', 'node_modules/pdfjs-dist/standard_fonts/FoxitSerif.pfb',
}
NATIVE = ('@img/sharp-linux-x64/lib/sharp-linux-x64-', '@img/sharp-libvips-linux-x64/lib/libvips-cpp.so.',
          '@napi-rs/canvas-linux-x64-gnu/skia.linux-x64-gnu.node')
DEV_TOOLS = {'electron', 'electron-builder', 'playwright', 'playwright-core', '@playwright/test',
             'vite', '@vitejs/plugin-react', 'typescript', 'tailwindcss', 'postcss', 'autoprefixer',
             'concurrently', 'wait-on'}


def verify_production(manifest, members, modules, lock, version):
    if any(members.get(name) != 'file' for name in PRODUCTION_FILES):
        raise ValueError('RELEASE_REQUIRED_FILES_MISSING')
    for prefix in NATIVE:
        if not any(name.startswith('node_modules/' + prefix) and members[name] == 'file' for name in modules):
            raise ValueError('RELEASE_NATIVE_MISSING')
    if not lock or lock.get('version') != version or lock['packages']['']['version'] != version:
        raise ValueError('RELEASE_LOCK_MISMATCH')
    packages = lock['packages']
    for direct in packages['']['dependencies']:
        if members.get('node_modules/' + direct + '/package.json') != 'file':
            raise ValueError('RELEASE_DEPENDENCY_MISSING')
    checked = set()
    for name in members:
        if not name:
            continue
        if name.split('/')[0] not in {'node_modules', 'server', 'dist', 'assets', 'src', 'protected-tools',
                                     'project-evolution', 'scripts'} and name not in REQUIRED | PRODUCTION_FILES | {MANIFEST}:
            raise ValueError('RELEASE_UNEXPECTED_SOURCE')
        if name.startswith(('server/', 'src/')) and name.endswith(('.test.ts', '.fixture.ts', '/digest-shadow-server.ts')):
            raise ValueError('RELEASE_UNEXPECTED_SOURCE')
        # npm also installs transitive types requested by production packages.
        # Use the exact lock position, including nested and scoped packages.
        if not name.startswith('node_modules/'):
            continue
        for match in re.finditer(r'(?:^|/)node_modules/((?:@[^/]+/)?[^/@][^/]*)', name):
            location = name[:match.end()]
            if location in checked or match[1] in ('.bin', '.package-lock.json'):
                continue
            # An embedded node_modules can contain ordinary files (e.g. pino's
            # eval fixtures). Only directories are installed packages. Every
            # regular file remains covered by the dependency tree digest.
            if location == name and members[name] == 'file' and '/node_modules/' in name:
                continue
            if match[1] in DEV_TOOLS or location not in packages or packages[location].get('dev'):
                raise ValueError('RELEASE_UNEXPECTED_PACKAGE')
            checked.add(location)
    tree = hashlib.sha256()
    for name in sorted(modules, key=str.encode):
        tree.update((name + '\0' + modules[name] + '\n').encode())
    if tree.hexdigest() != manifest.get('modulesSha256'):
        raise ValueError('RELEASE_MODULE_HASH_MISMATCH')


def verify_archive(file, expected_sha, expected_commit, expected_version, dependency_mode='production',
                   *, package_hashes=None):
    if dependency_mode not in ('complete', 'production'):
        raise ValueError('RELEASE_MODE_INVALID')
    production = dependency_mode == 'production'
    modules, lock = {}, None
    if not re.fullmatch(r'[a-f0-9]{64}', expected_sha) or not re.fullmatch(r'[a-f0-9]{40}', expected_commit):
        raise ValueError('RELEASE_IDENTITY_FORMAT')
    members, links, file_digests = {}, {}, {}
    expanded_bytes = estimated_block_bytes = 0
    manifest = None
    # The same open descriptor is used for the outer digest and the member scan.
    entry = file.lstat()
    if not stat.S_ISREG(entry.st_mode):
        raise ValueError('RELEASE_ARCHIVE_NOT_REGULAR')
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_BINARY', 0)
    descriptor = os.open(file, flags)
    with os.fdopen(descriptor, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('RELEASE_ARCHIVE_NOT_REGULAR')
        if (info.st_dev, info.st_ino) != (entry.st_dev, entry.st_ino):
            raise ValueError('RELEASE_ARCHIVE_CHANGED')
        if digest(stream) != expected_sha:
            raise ValueError('RELEASE_ARCHIVE_SHA_MISMATCH')
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode='r|gz') as archive:
            for item in archive:
                name = release_path(item.name)
                if name in members:
                    raise ValueError('ARCHIVE_DUPLICATE_MEMBER')
                if (item.mode & 0o6000) or item.issparse():
                    raise ValueError('ARCHIVE_UNSUPPORTED_MEMBER')
                if item.isdir():
                    members[name] = 'directory'
                    estimated_block_bytes += BLOCK
                    continue
                if item.issym() and name.startswith('node_modules/'):
                    link = item.linkname
                    target = posixpath.normpath(posixpath.join(posixpath.dirname(name), link))
                    if (not link or link.startswith('/') or '\\' in link
                            or not target.startswith('node_modules/')):
                        raise ValueError('ARCHIVE_LINK_OUTSIDE_DEPENDENCIES')
                    members[name] = 'link'
                    links[name] = target
                    if production:
                        modules[name] = 'link:' + hashlib.sha256(link.encode()).hexdigest()
                    continue
                if not name or not item.isreg():
                    raise ValueError('ARCHIVE_UNSUPPORTED_MEMBER')
                members[name] = 'file'
                expanded_bytes += item.size
                estimated_block_bytes += (item.size + BLOCK - 1) // BLOCK * BLOCK
                if name == MANIFEST:
                    if item.size > 2 * CHUNK or (production and item.size == 2 * CHUNK):
                        raise ValueError('RELEASE_MANIFEST_SIZE')
                    manifest = read_manifest(archive.extractfile(item))
                elif production and name == 'package-lock.json':
                    if item.size > 16 * CHUNK:
                        raise ValueError('RELEASE_LOCK_SIZE')
                    raw = archive.extractfile(item).read()
                    lock = raw
                    file_digests[name] = hashlib.sha256(raw).hexdigest()
                elif production and name.startswith('node_modules/'):
                    modules[name] = str(item.mode & 0o111) + ':' + digest(archive.extractfile(item))
                elif not name.startswith('node_modules/'):
                    file_digests[name] = digest(archive.extractfile(item))
        closing = os.fstat(stream.fileno())
        if (closing.st_size, closing.st_mtime_ns, closing.st_ctime_ns) != (info.st_size, info.st_mtime_ns, info.st_ctime_ns):
            raise ValueError('RELEASE_ARCHIVE_CHANGED')
    validate_links(members, links)
    if members.get('') != 'directory' or any(members.get(name) != 'file' for name in REQUIRED):
        raise ValueError('RELEASE_REQUIRED_FILES_MISSING')
    if (not manifest or manifest.get('commit') != expected_commit or manifest.get('version') != expected_version
            or manifest.get('platform') != 'linux' or manifest.get('arch') != 'x64'
            or manifest.get('dependencies') != dependency_mode + '-linux-node_modules'
            or not re.fullmatch(r'v\d+\.\d+\.\d+', str(manifest.get('node')))):
        raise ValueError('RELEASE_MANIFEST_IDENTITY_MISMATCH')
    if manifest.get('files') != file_digests:
        raise ValueError('RELEASE_SOURCE_HASH_MISMATCH')
    if package_hashes is not None and tuple(package_hashes) != (
            file_digests['package.json'], file_digests['package-lock.json']):
        raise ValueError('RELEASE_PACKAGE_HASH_MISMATCH')
    if production:
        verify_production(manifest, members, modules, json.loads(lock), expected_version)
    return {
        'sha256': expected_sha, 'commit': expected_commit, 'version': expected_version,
        'node': manifest.get('node'), 'platform': 'linux-x64',
        'archiveBytes': info.st_size, 'fileBytes': expanded_bytes, 'entries': len(members),
        'estimatedBlockBytes': estimated_block_bytes,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--version', required=True)
    parser.add_argument('--package-sha256', nargs=2, metavar=('PACKAGE', 'LOCK'),
                        help='Require both npm files to match the frozen source commit')
    parser.add_argument('--dependency-mode', choices=('production', 'complete'), default='production')
    args = parser.parse_args()
    try:
        result = verify_archive(args.archive, args.sha256, args.commit, args.version, args.dependency_mode,
                                package_hashes=args.package_sha256)
    except (OSError, tarfile.TarError, ValueError) as error:
        code = str(error)
        print(json.dumps({'ok': False, 'error': code if re.fullmatch(r'[A-Z_]+', code) else 'ARCHIVE_READ_FAILED'}))
        return 1
    print(json.dumps({'ok': True, **result}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
