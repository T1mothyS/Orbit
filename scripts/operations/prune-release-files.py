#!/usr/bin/env python3
"""Retire managed release uploads and dependency copies under the deployment locks."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import time

RELEASE = re.compile(r'orbit-ci-(\d+)-(\d+)-[a-f0-9]{12}')
UPLOAD = re.compile(RELEASE.pattern + r'-[a-z0-9_]{8}')
UPLOAD_AGE = 48 * 60 * 60
KEEP_ROLLBACKS = 2


def trusted(path, kind):
    try:
        info = path.lstat()
        if (kind(info.st_mode) and info.st_uid == os.geteuid() and
                info.st_mode & 0o022 == 0 and path.resolve() == path):
            return info
    except (FileNotFoundError, RuntimeError):
        pass
    return None


def manifest(file):
    info = trusted(file, stat.S_ISREG)
    if info and info.st_nlink == 1 and info.st_size <= 16_384:
        try:
            result = json.loads(file.read_text())
            return result if isinstance(result, dict) else {}
        except ValueError:
            pass
    return {}


def within(path, root):
    return path == root or path.startswith(root + '/')


def active_paths(roots):
    """Inspect process paths only. Incomplete visibility keeps all candidates."""
    names = tuple(map(str, roots))
    observed = set()

    def check(value):
        observed.update(root for root in names if within(value.removesuffix(' (deleted)'), root))

    try:
        for row in Path('/proc/self/mountinfo').read_text().splitlines():
            mount = row.split()[4]
            check(re.sub(r'\\([0-7]{3})', lambda match: chr(int(match[1], 8)), mount))
        for process in Path('/proc').iterdir():
            if not process.name.isdecimal():
                continue
            try:
                for entry in (process / 'cwd', process / 'exe', *(process / 'fd').iterdir()):
                    try:
                        check(os.readlink(entry))
                    except (FileNotFoundError, ProcessLookupError):
                        pass
                with (process / 'maps').open() as mappings:
                    for row in mappings:
                        fields = row.split(maxsplit=5)
                        if len(fields) == 6:
                            check(fields[5].rstrip())
            except (FileNotFoundError, ProcessLookupError):
                pass
    except OSError:
        return set(roots)
    return {Path(name) for name in observed}


def candidates(current, staging, backups, now):
    deployed = manifest(current / '.deploy')
    release = deployed.get('release_id')
    commit = deployed.get('commit')
    if not isinstance(release, str) or not RELEASE.fullmatch(release) or not isinstance(commit, str):
        return []
    current_run = int(RELEASE.fullmatch(release)[1])
    current_rollback = current.with_name(current.name + '.rollback-' + release)
    if deployed.get('rollback') != str(current_rollback) or not trusted(current_rollback, stat.S_ISDIR):
        return []
    device = current.stat().st_dev
    usable = []
    for directory in backups.iterdir():
        version = RELEASE.fullmatch(directory.name)
        if not version or int(version[1]) > current_run or not trusted(directory, stat.S_ISDIR):
            continue
        rollback = current.with_name(current.name + '.rollback-' + directory.name)
        receipt = manifest(directory / 'transaction.json')
        backup = directory / 'data-config.tar'
        if (receipt.get('phase') != 'success' or receipt.get('release_id') != directory.name
                or receipt.get('rollback') != str(rollback) or receipt.get('backup') != str(backup)
                or not trusted(backup, stat.S_ISREG) or not trusted(directory / 'data-config.tar.sha256', stat.S_ISREG)
                or not trusted(rollback, stat.S_ISDIR)):
            continue
        deps = rollback / 'node_modules'
        lockfile = rollback / 'package-lock.json'
        if deps.is_dir() and trusted(lockfile, stat.S_ISREG):
            usable.append((int(version[1]), int(version[2]), rollback, receipt))
    if not any(path == current_rollback and receipt.get('commit') == commit for _, _, path, receipt in usable):
        return []

    shared = set()
    for sibling in current.parent.glob(current.name + '*'):
        deps = sibling / 'node_modules'
        if deps.is_symlink() or sibling.is_symlink():
            shared.add(deps.resolve())
    targets = []
    for _, _, rollback, _ in sorted(usable, reverse=True)[KEEP_ROLLBACKS:]:
        deps = rollback / 'node_modules'
        info = trusted(deps, stat.S_ISDIR)
        if (rollback != current_rollback and info and info.st_dev == device
                and not any(path.is_relative_to(deps) for path in shared)):
            targets.append((deps, rollback, info, 'rollback-dependencies'))

    for directory in staging.iterdir():
        if not UPLOAD.fullmatch(directory.name):
            continue
        stamp = trusted(directory, stat.S_ISDIR)
        archive = directory / 'release.tgz'
        info = trusted(archive, stat.S_ISREG) if stamp else None
        if (info and info.st_dev == device and info.st_nlink == 1
                and max(stamp.st_mtime, info.st_mtime) <= now - UPLOAD_AGE
                and set(directory.iterdir()) == {archive}):
            targets.append((archive, directory, info, 'expired-upload'))
    return targets


def retire(current, staging, backups, *, apply=False, receiver_locked=False, now=None):
    if not all(trusted(folder, stat.S_ISDIR) for folder in (current, staging, backups, current.parent)):
        raise RuntimeError('RETENTION_ROOT_INVALID')
    if not receiver_locked:
        with (staging / '.ci-receive.lock').open('rb') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return retire(current, staging, backups, apply=apply, receiver_locked=True, now=now)
    descriptor = os.open(current.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        plan = candidates(current, staging, backups, time.time() if now is None else now)
        active = active_paths({directory for _, directory, _, _ in plan}) if plan else set()
        result = []
        for path, directory, info, kind in plan:
            if directory in active:
                continue
            if apply:
                current_info = path.lstat()
                if (info.st_dev, info.st_ino, info.st_ctime_ns) != (
                        current_info.st_dev, current_info.st_ino, current_info.st_ctime_ns):
                    raise RuntimeError('RETENTION_CANDIDATE_CHANGED')
                if kind == 'rollback-dependencies':
                    if not shutil.rmtree.avoids_symlink_attacks:
                        raise RuntimeError('RETENTION_SECURE_REMOVAL_UNAVAILABLE')
                    shutil.rmtree(path)
                else:
                    path.unlink()
                    directory.rmdir()
            result.append({'kind': kind, 'release': directory.name})
        return result
    finally:
        os.close(descriptor)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ('current', 'staging', 'backups'):
        parser.add_argument('--' + option, type=Path, required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        items = retire(args.current, args.staging, args.backups, apply=args.apply)
    except BlockingIOError:
        print(json.dumps({'state': 'busy', 'items': []}))
        return
    print(json.dumps({'state': 'applied' if args.apply else 'preview', 'items': items}))


if __name__ == '__main__':
    main()
