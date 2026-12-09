"""Inspect a quiescent chat.db/WAL pair and optionally export its complete view.

Always stop the application and any SQLite writer first. The input directory
is never opened by SQLite. The output is a new reviewable file, not an install.
"""
from __future__ import annotations

import argparse
from contextlib import closing
import hashlib
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import struct
import tempfile


def fingerprint(path: Path) -> str | None:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f'{path.name} must be a regular file')
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def last_committed_frame(wal: Path) -> int:
    """SQLite must acknowledge the commit boundaries advertised by the WAL."""
    with wal.open('rb') as stream:
        header = stream.read(32)
        if len(header) != 32:
            raise ValueError('SQLite WAL header is truncated')
        magic, version, page_size = struct.unpack('>III', header[:12])
        if (magic not in (0x377F0682, 0x377F0683) or version != 3007000
                or not 512 <= page_size <= 65536 or page_size & (page_size - 1)):
            raise ValueError('Unrecognized SQLite WAL format')
        slots, trailing = divmod(wal.stat().st_size - 32, page_size + 24)
        if trailing:
            raise ValueError('SQLite WAL contains a truncated frame')
        committed = 0
        for frame in range(1, slots + 1):
            prefix = stream.read(24)
            # A reused WAL can retain old frames beyond its current generation.
            if prefix[8:16] != header[16:24]:
                break
            if struct.unpack('>I', prefix[4:8])[0]:
                committed = frame
            stream.seek(page_size, os.SEEK_CUR)
        return committed


def dump_hash(database: sqlite3.Connection) -> str:
    digest = hashlib.sha256()
    for sql in database.iterdump():
        digest.update(sql.encode('utf-8'))
        digest.update(b'\n')
    return digest.hexdigest()


def export_view(data_dir: Path, staging: Path, candidate: Path) -> dict[str, int]:
    source_files = [data_dir / name for name in ('chat.db', 'chat.db-wal', 'chat.db-shm')]
    before = [fingerprint(file) for file in source_files]
    if before[0] is None:
        raise ValueError('chat.db does not exist')
    if before[1] is None:
        raise ValueError('chat.db-wal does not exist')
    for file, digest in zip(source_files, before):
        if digest is not None:
            shutil.copyfile(file, staging / file.name)
            if fingerprint(staging / file.name) != digest:
                raise ValueError(f'{file.name} changed while being copied')
    if [fingerprint(file) for file in source_files] != before:
        raise ValueError('Source files changed. Stop every writer before retrying.')

    # Discard only the private copy of SHM. SQLite rebuilds its index from the copied WAL.
    (staging / 'chat.db-shm').unlink(missing_ok=True)
    last_commit = last_committed_frame(staging / 'chat.db-wal')
    with closing(sqlite3.connect((staging / 'chat.db').as_uri() + '?mode=rw', uri=True)) as source:
        busy, observed, checkpointed = source.execute('PRAGMA wal_checkpoint(FULL)').fetchone()
        if busy or observed != last_commit or checkpointed != last_commit:
            raise ValueError('SQLite could not verify all committed WAL frames')
        if source.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise ValueError('The full WAL view failed integrity_check')
        source_hash = dump_hash(source)
        schema_objects = source.execute('SELECT count(*) FROM sqlite_schema').fetchone()[0]
        with closing(sqlite3.connect(candidate)) as target:
            source.backup(target)
            if target.execute('PRAGMA journal_mode=DELETE').fetchone()[0] != 'delete':
                raise ValueError('The candidate could not leave WAL mode')
            if target.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or dump_hash(target) != source_hash:
                raise ValueError('The candidate does not match the complete WAL view')
            foreign_key_violations = sum(1 for _ in target.execute('PRAGMA foreign_key_check'))
    if [fingerprint(file) for file in source_files] != before:
        raise ValueError('Source files changed during verification. No candidate was published.')
    return {'committedFrames': last_commit, 'schemaObjects': schema_objects,
            'historicalForeignKeyViolations': foreign_key_violations}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-dir', type=Path, default=Path('data'))
    parser.add_argument('--output', type=Path, help='New snapshot path outside the source tree')
    parser.add_argument('--apply', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.apply:
        parser.error('In-place WAL replacement is disabled. Export a new file with --output for review.')
    data_dir = args.data_dir.resolve()
    output = None
    if args.output is not None:
        output = args.output.parent.resolve() / args.output.name
        if output == data_dir or data_dir in output.parents:
            parser.error('--output must be outside the source tree')
    try:
        with tempfile.TemporaryDirectory(prefix='orbit-wal-view-') as stage, \
                tempfile.TemporaryDirectory(prefix='.orbit-wal-export-', dir=output.parent if output else None) as work:
            candidate = Path(work) / 'chat.db'
            summary = export_view(data_dir, Path(stage), candidate)
            if output:
                candidate.chmod(0o600)
                with candidate.open('rb') as file:
                    os.fsync(file.fileno())
                # Same-filesystem, atomic publish with no overwrite.
                os.link(candidate, output)
            print('Verified WAL view:', summary)
            print('Snapshot exported for review.' if output else 'Preview only. Use --output to export a new file.')
    except (OSError, ValueError, sqlite3.Error) as error:
        parser.exit(1, f'WAL recovery refused: {error}\n')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
