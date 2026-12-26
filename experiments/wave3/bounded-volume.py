"""macOS only. Creates and releases one private, fixed-size image at a time."""
import contextlib
import errno
import json
import os
import plistlib
import secrets
import select
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path as P

MIB = 1024 * 1024
BOUND = 160 * MIB
DISK = '/usr/sbin/diskutil'


def check(ok, msg):
    if not ok:
        raise RuntimeError(msg)


def detail(event, **fields):
    print(json.dumps(dict(event=event, **fields), separators=(',', ':')), flush=True)


def run(*args):
    proc = subprocess.run([DISK, *map(str, args)], capture_output=True, stdin=subprocess.DEVNULL)
    step = ' '.join(args[:2]) if args[0] == 'image' else args[0]
    detail('diskutil', step=step, status=proc.returncode)
    check(proc.returncode == 0, 'private disk image command failed')
    if args[0] != 'eject':
        return plistlib.loads(proc.stdout)


def identity(path, label, entities):
    check(path.resolve(strict=True) == path and os.path.ismount(path), 'not a mount')
    dev = path.stat().st_dev
    check(dev not in (path.parent.stat().st_dev, P('/').stat().st_dev), 'not isolated')
    props = run('info', '-plist', path)
    entries = [e for e in entities if 'mount-point' in e]
    check(len(entries) == 1 and entries[0]['mount-point'] == str(path)
          and entries[0]['volume-name'] == label, 'unexpected attach result')
    check(props['VolumeName'] == label and props['MountPoint'] == str(path)
          and props['FilesystemType'] == 'apfs' and props['VolumeUUID'], 'volume identity')
    check(props['Internal'] is False and props['SystemImage'] is False and props['Ejectable'] is True
          and 32*MIB <= props['TotalSize'] <= BOUND, 'unexpected drive')
    check(P(entries[0]['dev-entry']).name == props['DeviceIdentifier'], 'unexpected device')
    return dev, props['VolumeUUID']


@contextlib.contextmanager
def make_volume(root, label, info):
    parent = root.parent
    path = root/'volume'
    img = root/'bounded.dmg'
    check(not os.path.lexists(img) and not os.path.lexists(path), 'path occupied')
    detail('workspace', folder=root.name, volume=label, cap=BOUND)
    created = run('image', 'create', 'blank', '--plist', '--size', str(BOUND), '--format', 'RAW',
                  '--fs', 'APFS', '--volumeName', label, img)
    check(created['image-path'] == str(img), 'image path')
    image = img.lstat()
    check(stat.S_ISREG(image.st_mode) and image.st_uid == os.getuid() and image.st_nlink == 1
          and 0 < image.st_size <= BOUND, 'image type')
    attached = run('image', 'attach', '--plist', '--nobrowse', '--mountPoint', path, img)
    entries = attached['system-entities']
    mounted = identity(path, label, entries)
    try:
        free = available(os.statvfs(path))
        check(free > 32*MIB and shutil.disk_usage(parent).free > 3072*MIB, 'reserve changed')
        detail('isolated', available=free)
        yield path, mounted[0]
    finally:
        check(os.path.samestat(root.lstat(), info) and os.path.samestat(img.lstat(), image), 'image changed')
        check(identity(path, label, entries) == mounted, 'mounted disk changed')
        run('eject', path)
        check(not os.path.ismount(path), 'not detached')
        if path.exists():
            check(not path.is_symlink() and path.stat().st_dev == info.st_dev, 'stale mount')
            path.rmdir()
        check(os.path.samestat(img.lstat(), image) and os.path.samestat(root.lstat(), info), 'workspace changed')
        img.unlink()
        root.rmdir()
        detail('released', unmounted=True, removed=True)

@contextlib.contextmanager
def scratch():
    check(sys.platform == 'darwin' and os.getuid() != 0 and os.geteuid() == os.getuid(), 'unprivileged Darwin only')
    parent = P(tempfile.gettempdir()).resolve(strict=True)
    check(parent.stat().st_uid == os.getuid() and not parent.stat().st_mode & 0o077, 'private temporary folder required')
    check(shutil.disk_usage(parent).free > 4096*MIB, 'insufficient host reserve')
    root = P(tempfile.mkdtemp(prefix='orbit-isolated-apfs-', dir=parent))
    info = root.lstat()
    check(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077, 'unsafe temp root')
    label = 'OrbitTrial-' + secrets.token_hex(7)
    try:
        with make_volume(root, label, info) as volume:
            yield volume
    finally:
        if os.path.lexists(root):
            detail('retained', folder=root.name, volume=label, checkIdentityBeforeRemoval=True)


def available(fs):
    size = fs.f_frsize * fs.f_blocks
    free = fs.f_frsize * fs.f_bavail
    check(32*MIB <= size <= BOUND and 0 <= free <= size, 'unexpected filesystem')
    return free


@contextlib.contextmanager
def pressure(volume, dev):
    # Every write goes to one of two brand new file descriptors on the verified volume.
    # Neither is ever reopened by pathname. The host's free space is never a write target.
    check(volume.stat().st_dev == dev != volume.parent.stat().st_dev and os.path.ismount(volume), 'lost mount')
    directory = os.open(volume, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
    with contextlib.ExitStack() as opened:
        opened.callback(os.close, directory)
        check(os.fstat(directory).st_dev == dev and available(os.fstatvfs(directory)) > 32*MIB, 'lost volume')
        def create(name):
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
            opened.callback(os.close, fd)
            info = os.fstat(fd)
            check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_dev == dev, 'foreign file')
            available(os.fstatvfs(fd))
            # APFS can reject even a truncate at ENOSPC. Unlink before applying pressure,
            # so closing these anonymous files also returns the space after a crash.
            check(os.path.samestat(os.stat(name, dir_fd=directory, follow_symlinks=False), info), 'file changed')
            os.unlink(name, dir_fd=directory)
            check(os.fstat(fd).st_nlink == 0, 'anonymous file required')
            return fd
        fill = create('filler')
        reserve = create('reserve')
        block = os.urandom(MIB)
        total = 0
        full = False
        try:
            for _ in range(8):
                check(os.write(reserve, block) == MIB, 'short reserve write')
                total += MIB
            os.fsync(reserve)
            for chunk in (MIB, 65536, 4096):
                while total + chunk <= BOUND:
                    try:
                        count = os.write(fill, block[:chunk])
                    except OSError as exc:
                        if exc.errno != errno.ENOSPC:
                            raise
                        full = chunk == 4096
                        break
                    check(0 < count <= chunk, 'unbounded write')
                    total += count
            check(full, 'capacity limit reached without 4 KiB ENOSPC')
            os.fsync(fill)
            left = available(os.fstatvfs(fill))
            # APFS still reports reserved blocks here. Require actual refusal at both
            # 4 KiB and one byte, and less advertised space than the pending payload.
            check(left < 4*MIB and total < BOUND, 'free space did not reach payload threshold')
            try:
                os.write(fill, b'x')
            except OSError as exc:
                if exc.errno != errno.ENOSPC:
                    raise
            else:
                raise RuntimeError('one byte was still writable')
            detail('pressure', written=total, available=left, error='ENOSPC', refused=[4096, 1])
            yield
        finally:
            opened.close()
            check(volume.stat().st_dev == dev, 'lost volume')
            # Reclaim of the larger APFS object can lag descriptor close.
            start = time.monotonic()
            while True:
                left = available(os.statvfs(volume))
                if left > 96*MIB or time.monotonic() - start >= 5:
                    break
                time.sleep(0.05)
            detail('relieved', available=left, delayMs=round((time.monotonic()-start)*1000))
            check(left > 96*MIB, 'space not recovered')


def exchange(proc, signal):
    check(select.select([proc.stdout], [], [], 180)[0], 'worker timeout')
    check(os.read(proc.stdout.fileno(), 1) == signal, 'unexpected worker response')


def finish_worker(proc):
    # The supervisor owns only this newly created session. A group ID is usable
    # only while the original child still occupies it. Never signal a reused ID.
    proc.stdin.close()
    proc.stdout.close()
    for sig in (signal.SIGTERM, signal.SIGKILL):
        if proc.poll() is not None:
            return
        try:
            check(os.getpgid(proc.pid) == proc.pid == os.getsid(proc.pid)
                  and proc.pid != os.getpgrp(), 'lost private worker session')
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=3)
            return
        except subprocess.TimeoutExpired:
            pass
    raise RuntimeError('worker did not exit')


def verified_result(engine, raw):
    def unique(entries):
        values = dict(entries)
        check(len(entries) == len(values), 'duplicate field')
        return values
    result = json.loads(raw, object_pairs_hook=unique)
    check(type(result) is dict and result.keys() == {
        'engine', 'failure', 'blocked', 'remaining', 'stage', 'cold', 'checks', 'retried', 'replayed', 'restored',
    }, 'invalid worker fields')
    expected = 'ENOSPC' if engine == 'legacy' else 'SQLITE_FULL'
    check(result['engine'] == engine and result['failure'] == expected, 'engine or failure mismatch')
    check(result['stage'] in ('event', 'decision'), 'failure before the first store was changed')
    check(type(result['blocked']) is bool and type(result['remaining']) is int
          and 0 <= result['remaining'] < 4*MIB, 'invalid pressure evidence')
    check(result['cold'] == 'uncommitted' and result['restored'] == 'committed'
          and type(result['retried']) is int and result['retried'] == 1
          and type(result['replayed']) is int and result['replayed'] == 0, 'invalid retry evidence')
    stages = ['before', 'reopened', 'after-write', 'restored']
    check(type(result['checks']) is list and len(result['checks']) == len(stages), 'missing audit')
    for i, record in enumerate(result['checks']):
        check(type(record) is dict and record.keys() == {'stage', 'tables', 'boot'}
              and record['stage'] == stages[i] and type(record['tables']) is int
              and record['tables'] == 88 and record['boot'] is bool(i % 2), 'invalid audit')
    return result


def exercise(engine, volume, dev):
    node = shutil.which('node')
    check(node is not None and os.path.isabs(node), 'node unavailable')
    entry = P(__file__).resolve().with_suffix('.mjs')
    env = dict(NODE_ENV='test', HOME=str(volume), PATH=os.environ['PATH'], TMPDIR=str(volume),
               ORBIT_W3_VOLUME=engine, TZ='UTC', LANG='en_US.UTF-8')
    if engine == 'better':
        env['ORBIT_BETTER_PATH'] = os.environ['ORBIT_BETTER_PATH']
    proc = subprocess.Popen([node, '--import', 'tsx', entry], cwd=entry.parents[2], env=env,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0, start_new_session=True)
    try:
        exchange(proc, b'F')
        with pressure(volume, dev):
            check(proc.stdin.write(b'F') == 1, 'pressure handshake')
            exchange(proc, b'R')
        check(proc.stdin.write(b'R') == 1, 'release handshake')
        result, _ = proc.communicate(timeout=180)
        check(proc.returncode == 0, 'worker failed')
        detail('checked', **verified_result(engine, result))
    finally:
        finish_worker(proc)

if __name__ == '__main__':
    check(sys.argv[1:] in (['--probe'], ['--exercise']), 'explicit --probe or --exercise only')
    check(not os.environ.get('DATA_DIR'), 'no data directory allowed')
    os.umask(0o077)
    if sys.argv[1] == '--probe':
        with scratch() as (volume, dev):
            test = volume/'marker'
            with test.open('xb') as f:
                check(os.fstat(f.fileno()).st_dev == dev, 'volume changed')
                f.write(b'fixture')
                f.flush()
                os.fsync(f.fileno())
            check(test.read_bytes() == b'fixture', 'writeback')
            detail('probe', bytes=test.stat().st_size)
    else:
        check(sys.flags.isolated and sys.flags.dont_write_bytecode, 'use python3 -I -B')
        check(P(os.environ.get('ORBIT_BETTER_PATH', '')).is_absolute(), 'use an isolated better-sqlite3')
        for engine in ('legacy', 'builtin', 'better'):
            detail('start', engine=engine)
            with scratch() as (volume, dev):
                exercise(engine, volume, dev)
