"""Independent, read-only oracle for closed synthetic images. No transfer code imported."""
import hashlib
import itertools
import json
import math
import os
import re
import sqlite3
import stat
import struct
import sys
import tempfile
from contextlib import ExitStack, closing
from pathlib import Path


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), 'duplicate JSON key')
    return result


def walk(folder):
    # Path.rglob can silently skip a directory when the OS denies traversal.
    with os.scandir(folder) as children:
        for entry in children:
            path = Path(entry.path)
            mode = path.lstat().st_mode
            require(not stat.S_ISLNK(mode), 'symlink: ' + entry.name)
            yield path
            if stat.S_ISDIR(mode):
                yield from walk(path)


def check_owners(owners, released, leased):
    require(set(released) <= set(owners), 'orphan release')
    latest = max(owners, default=0)
    require(latest == len(owners), 'non-contiguous generations')
    if leased:
        require(latest and latest not in released, 'missing live writer')
    uuid = r'[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'
    for generation, path in owners.items():
        size = path.stat().st_size
        require(0 < size <= 2048, 'writer record size')
        record = json.loads(path.read_bytes(), object_pairs_hook=unique)
        require(type(record.get('version')) is int and record['version'] == 2
                and type(record.get('pid')) is int and 0 < record['pid'] <= 2147483647
                and re.fullmatch(r'[0-9a-f]{64}', record.get('host', ''))
                and re.fullmatch(uuid, record.get('token', '')),
                'invalid writer identity')
        process = record.get('process')
        require(type(process) is dict, 'missing process identity')
        scope = process.get('scope', '')
        boot, start = process.get('bootId', ''), process.get('startedAt', '')
        if scope == 'darwin':
            require(re.fullmatch(r'[1-9][0-9]*:[0-9]{6}', boot)
                    and re.fullmatch(r'(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)'
                                     r' ([1-9]|[12][0-9]|3[01]) ([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9] [0-9]{4}', start),
                    'invalid Darwin identity')
        else:
            require(re.fullmatch(r'pid:\[[1-9][0-9]*\]', scope) and re.fullmatch(uuid, boot)
                    and re.fullmatch(r'0|[1-9][0-9]*', start), 'invalid Linux identity')
        previous = released.get(generation)
        if previous:
            require(os.path.samefile(path, previous) and path.stat().st_nlink == 2, 'broken release link')
        else:
            # The real lease protocol can publish a successor to a dead process
            # without ever issuing a release record on behalf of that process.
            require(path.stat().st_nlink == 1 and (generation < latest or leased), 'active or damaged owner')


def enumerate_tree(root, leased=False):
    require(root == root.resolve() and root.is_dir(), 'unsafe input')
    require(root.parent.parent == Path(tempfile.gettempdir()).resolve(), 'temporary roots only')
    require(re.fullmatch(r'orbit-w3-service-[0-9a-zA-Z]+', root.parent.name), 'wrong temporary root')
    files = {}
    databases = {}
    excluded = []
    owners, released = {}, {}
    for path in walk(root):
        name = path.relative_to(root).as_posix()
        require(not path.is_symlink(), 'symlink: ' + name)
        if path.is_dir():
            require(not name.startswith('operations/') or name == 'operations/data-writer', 'unexpected operation directory')
            if name not in ('operations', 'operations/data-writer'):
                files[name + '/'] = None
            continue
        require(path.is_file(), 'unexpected file type: ' + name)
        # Runtime owner generations belong to the instance that acquired them.
        marker = re.fullmatch(r'operations/data-writer/([1-9][0-9]*)\.(owner|released)', name)
        if marker:
            index = owners if marker[2] == 'owner' else released
            generation = int(marker[1])
            require(generation < 2 ** 53 and generation not in index, 'invalid writer generation')
            index[generation] = path
            excluded.append(name)
            continue
        require(not name.startswith('operations/'), 'unexpected operation file')
        require(path.stat().st_nlink == 1, 'hard link: ' + name)
        if name == 'application.log':
            excluded.append(name)
        elif re.fullmatch(r'(chat|schedule|reminder|activity|orbit)\.db', name):
            databases[path.stem] = path
        else:
            require(not re.search(r'\.db-(wal|shm|journal)$', name), 'sidecar: ' + name)
            # Intentionally no list of business directories. Include every other entry.
            files[name] = [path.stat().st_size, hashlib.sha256(path.read_bytes()).hexdigest()]
    check_owners(owners, released, leased)
    require(set(databases) in ({'chat', 'schedule', 'reminder', 'activity'}, {'orbit'}), 'unexpected database set')
    return files, databases, sorted(excluded)


class InvalidText(bytes):
    """Keep malformed SQLite TEXT distinct from BLOB without logging its bytes."""

    def __repr__(self):
        return '<invalid SQLite TEXT>'

    __str__ = __repr__


def decode_text(raw):
    try:
        return raw.decode('utf-8')
    except UnicodeDecodeError:
        return InvalidText(raw)


def open_all(stack, paths):
    tables = {}
    objects = {}
    violations = []
    for store, path in sorted(paths.items()):
        # Only after the tree walk has rejected all sidecars.
        db = stack.enter_context(closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)))
        require(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)], 'integrity: ' + store)
        for name, sql, kind, table in db.execute('SELECT name,sql,type,tbl_name FROM sqlite_schema'):
            require(name not in objects, 'collision: ' + name)
            objects[name] = [sql, kind, table]
            if kind == 'table':
                tables[name] = (db, store)
        for table, rowid, parent, index in db.execute('PRAGMA foreign_key_check'):
            violations.append([table, rowid, parent, index])
        db.text_factory = decode_text
    return tables, objects, sorted(violations)


def encode(value):
    # A BLOB must not compare equal to a TEXT string with the same bytes,
    # nor an INTEGER to a REAL with the same mathematical value.
    if value is None:
        return b'N'
    if type(value) is int:
        return b'I' + struct.pack('>q', value)
    if type(value) is float:
        return b'R' + struct.pack('>d', value)
    if type(value) is str:
        tag, raw = b'T', value.encode('utf-8')
    elif type(value) is InvalidText:
        tag, raw = b'T', value
    else:
        tag, raw = b'B', value
    return tag + struct.pack('>Q', len(raw)) + raw


def rows(table, db, boot, edits=None, risks=None, columns=None):
    quoted = '"' + table.replace('"', '""') + '"'
    order = 'key, rowid' if boot and table == 'schema_meta' else 'rowid'
    cursor = db.execute('SELECT rowid,* FROM ' + quoted + ' ORDER BY ' + order)
    positions = {col[0]: i for i, col in enumerate(cursor.description)}
    names = ['rowid', *(col[0] for col in cursor.description[1:])]
    # The copier rejects shadowed identifiers. Never count a named column
    # twice or confuse it with SQLite's hidden physical row identifier.
    if any(name.lower() in ('rowid', '_rowid_', 'oid') for name in names[1:]):
        raise ValueError('shadowed rowid: ' + table)
    first = 1 if cursor.description[0][0] in names[1:] else 0
    for values in cursor:
        if table == 'note_items' and edits is not None:
            edit = edits.pop(encode(values[positions['id']]), None)
            if edit:
                require(encode(values[positions['user_id']]) == encode(edit['user']), 'changed owner')
                require(encode(values[positions['content']]) == encode(edit['original']), 'unexpected source content')
                require(encode(values[positions['content_revision']]) == encode(0), 'unexpected source revision')
                values = list(values)
                values[positions['content']] = edit['content']
                values[positions['content_revision']] = 1
                values[positions['updated_at']] = edit['updated']
        if risks is not None:
            # Inspect the target before applying the boot-time rowid exception
            # to byte equality. Never include a row value in the report.
            for i in range(first, len(values)):
                value = values[i]
                if type(value) is int and abs(value) >= 2 ** 53:
                    reasons = ('unsafeInteger',)
                elif type(value) is float and not math.isfinite(value):
                    reasons = ('nonFiniteReal',)
                elif type(value) is InvalidText:
                    reasons = ('invalidUtf8', 'embeddedNul') if b'\x00' in value else ('invalidUtf8',)
                elif type(value) is str and '\x00' in value:
                    reasons = ('embeddedNul',)
                else:
                    continue
                field = columns.setdefault(names[i], {})
                for reason in reasons:
                    risks[reason] = risks.get(reason, 0) + 1
                    field[reason] = field.get(reason, 0) + 1
        if boot and table == 'schema_meta' and values[positions['key']] in ('version', 'digest_v3', 'digest_research'):
            values = values[1:]
        yield b''.join(map(encode, values))


def archive_files(right, before, a, b, mode, generation):
    # The backup service keeps local safety snapshots and pauses the bridge.
    # These rules apply to restore only, never to the two storage transfers.
    receipts = {}
    require(mode in ('restore', 'undo'), 'invalid archive mode')
    uuid = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
    timestamp = r'[0-9]{4}(?:-[0-9]{2}){2}T[0-9]{2}(?:-[0-9]{2}){2}-[0-9]{3}Z-'
    snapshot = r'backups/system-g([0-9]{12})-' + timestamp + uuid + r'-([a-f0-9]{64})\.aicalendar-backup'
    legacy = 'backups/system-' + timestamp + uuid + r'\.aicalendar-backup'
    previous = 0
    for files in [a, b]:
        seen = set()
        for path, value in files.items():
            if path.startswith('backups/') and path != 'backups/':
                require(value and value[0] > 0, 'invalid safety snapshot')
                if re.fullmatch(legacy, path) and path in a:
                    continue
                match = re.fullmatch(snapshot, path)
                require(match and match[2] == value[1], 'invalid safety snapshot')
                number = int(match[1])
                require(number > 0 and number not in seen, 'invalid safety generation')
                seen.add(number)
                if files is a:
                    previous = max(previous, number)
                elif path not in a:
                    require(number == previous + 1, 'wrong safety generation')
    added = [path for path in b if path.startswith('backups/system-') and path not in a]
    require(len(added) == 1, 'expected one fresh safety snapshot')
    receipts['after/' + added[0]] = b.pop(added[0])
    if 'backups/' not in a:
        receipts['after/backups/'] = b.pop('backups/')
    if mode == 'restore':
        name = 'caldav-bridge/control.json'
        control = json.loads((right / name).read_bytes(), object_pairs_hook=unique)
        require(control == dict(version=1, enabled=False, failures=0, lastError='RESTORE_REVIEW_REQUIRED')
                and control['enabled'] is False and type(control['version']) is int
                and type(control['failures']) is int, 'bridge no longer paused')
        receipts['before/' + name] = a.pop(name)
        receipts['after/' + name] = b.pop(name)
    else:
        require(re.fullmatch(uuid, generation), 'invalid restore attempt')
        # Independently account for every retained pre-restore byte, including
        # database files, before comparing the live tables after restart.
        original = {name: value for name, value in a.items() if not name.startswith(('backups/', 'migration-backups/'))}
        for db in before.values():
            original[db.name] = [db.stat().st_size, hashlib.sha256(db.read_bytes()).hexdigest()]
        for name, value in original.items():
            first, slash, rest = name.partition('/')
            path = '.' + first + '.pre-restore-' + generation + slash + rest
            require(path in b and b[path] == value, 'recovery copy mismatch: ' + name)
            receipts['prior/' + name] = b.pop(path)
    return receipts


def compare(left, right, boot, origin, leased, archive, generation, changes):
    require(left.parent == right.parent and left != right, 'unrelated images')
    require(origin and origin.parent == left.parent and origin != right, 'independent four-store baseline required')
    require(type(boot) is bool and type(leased) is bool, 'invalid mode')
    require(archive in (None, 'restore', 'undo') and (archive == 'undo') == (generation is not None), 'invalid archive')
    a, before, skip_a = enumerate_tree(left, leased)
    b, after, skip_b = enumerate_tree(right)
    require(not archive or ('orbit' not in before and 'orbit' not in after and not leased), 'archive requires closed split images')
    retained = archive_files(right, before, a, b, archive, generation) if archive else {}
    if a != b:
        raise ValueError('different asset paths: ' + repr(sorted(k for k in a.keys() | b.keys() if k not in a or k not in b or a[k] != b[k])))
    fields = {'id', 'user', 'content', 'updated', 'original'}
    require(type(changes) is list and all(set(row) == fields and all(type(v) is str for v in row.values())
                                          for row in changes), 'unexpected edit format')
    edits = {encode(row['id']): row for row in changes}
    require(len(edits) == len(changes) and (not changes or boot and origin == left and not archive), 'invalid measured edits')
    with ExitStack() as stack:
        source, definition, violations = open_all(stack, before)
        target, new_definition, new_violations = open_all(stack, after)
        require(definition == new_definition and source.keys() == target.keys(), 'schema mismatch')
        require(violations == new_violations, 'foreign key delta')
        # Derive the original table ownership independently, even when one side
        # of the comparison is the combined database. Pin each inherited violation
        # to its complete row, not only to the constraint and physical row ID.
        baseline = before if origin == left else enumerate_tree(origin)[1]
        require('orbit' not in baseline, 'need a four-store baseline')
        original, initial_schema, initial_fks = open_all(stack, baseline)
        require(initial_schema == definition, 'schema drift since initial scan')
        require(initial_fks == violations, 'foreign key drift since initial scan')
        for name, (_, expected) in original.items():
            for result in (source, target):
                require(result[name][1] in (expected, 'orbit'), 'store mismatch: ' + name)
        for name, rowid, _, _ in initial_fks:
            sql = 'SELECT rowid,* FROM "' + name.replace('"', '""') + '" WHERE rowid=?'
            def exact(view):
                return b''.join(map(encode, view[name][0].execute(sql, (rowid,)).fetchone()))
            require(exact(original) == exact(source) == exact(target), 'historical orphan changed: ' + name)
        summaries = {}
        risks = {}
        risk_columns = {}
        for name in sorted(source):
            left_db, first = source[name]
            right_db, last = target[name]
            if first != 'orbit' and last != 'orbit':
                require(first == last, 'store mismatch: ' + name)
            digest = hashlib.sha256()
            count = 0
            found = {}
            columns = {}
            expected = rows(name, left_db, boot, edits if changes else None)
            actual = rows(name, right_db, boot, risks=found, columns=columns)
            for n, (one, two) in enumerate(itertools.zip_longest(expected, actual), 1):
                require(one == two, 'row mismatch: %s #%d' % (name, n))
                count += 1
                digest.update(struct.pack('>Q', len(one)))
                digest.update(one)
            summaries[name] = [count, digest.hexdigest()]
            if any(found.values()):
                risks[name] = found
                risk_columns[name] = columns
    require(not edits, 'unmatched measurements')
    return dict(tables=summaries, risks=risks, riskColumns=risk_columns, edited=len(changes), nonempty=sum(n > 0 for n, _ in summaries.values()),
                rows=sum(n for n, _ in summaries.values()), files=a, excluded=[skip_a, skip_b],
                violations=violations, boot=boot, retained=retained, sqlite=sqlite3.sqlite_version,
                schema=hashlib.sha256(json.dumps(definition, sort_keys=True).encode()).hexdigest())


if __name__ == '__main__':
    require(len(sys.argv) == 1, 'no CLI paths')
    request = json.load(sys.stdin, object_pairs_hook=unique)
    require(type(request['boot']) is bool, 'unexpected mode')
    require(type(request['leased']) is bool, 'unexpected lease state')
    baseline = Path(request['origin']) if request['origin'] else None
    print(json.dumps(compare(Path(request['left']), Path(request['right']), request['boot'],
                             baseline, request['leased'], request['archive'], request['generation'], request['changes']), sort_keys=True))
