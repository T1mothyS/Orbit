"""Self-test the offline verifier with tiny, independently constructed SQLite files."""
import hashlib
import importlib.util
import json
import os
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('oracle', Path(__file__).with_name('inspect.py'))
oracle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(oracle)


def apply(path, sql):
    with closing(sqlite3.connect(path)) as c:
        c.executescript(sql)
        c.commit()


class Verification(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.gettempdir()).resolve() / ('orbit-w3-service-' + secrets.token_hex(10))
        self.root.mkdir(mode=0o700)
        self.addCleanup(shutil.rmtree, self.root)
        self.old = self.root / 'legacy'
        self.new = self.root / 'single'
        self.target = self.new / 'orbit.db'
        schema = {
            'chat': """
                CREATE TABLE sample(id TEXT PRIMARY KEY, data, item, marker);
                INSERT INTO sample VALUES('one',X'00FF',9007199254740993,'x'||char(0)||'y');
                INSERT INTO sample VALUES('two','text',0,NULL);
                CREATE TABLE note_items(id TEXT PRIMARY KEY,user_id TEXT,content TEXT,content_revision INTEGER,updated_at TEXT);
                INSERT INTO note_items VALUES('k','A','before',0,'d1');
                CREATE TABLE parent(id TEXT PRIMARY KEY);
                CREATE TABLE child(pid TEXT REFERENCES parent(id), note);
                INSERT INTO child VALUES('missing','held');
            """,
            'schedule': "CREATE TABLE items(a); INSERT INTO items VALUES(1.0);",
            'reminder': "CREATE TABLE other(a); INSERT INTO other VALUES('');",
            'activity': "CREATE TABLE schema_meta(key TEXT, value TEXT); INSERT INTO schema_meta VALUES('version','1');",
        }
        for base in [self.old, self.new]:
            (base / 'assets' / 'empty').mkdir(parents=True)
            (base / 'assets' / 'a').write_bytes(b'test')
        for name, sql in schema.items():
            apply(self.old / (name + '.db'), sql)
            apply(self.target, sql)

    def check(self, boot=False, edits=None, leased=False):
        return oracle.compare(self.old, self.new, boot, self.old, leased, None, None, edits or [])

    def test_exact(self):
        proof = self.check()
        self.assertEqual((len(proof['tables']), proof['rows']), (7, 7))
        self.assertEqual(proof['risks'], {'sample': {'unsafeInteger': 1, 'embeddedNul': 1}})
        self.assertEqual(proof['riskColumns'], {
            'sample': {'item': {'unsafeInteger': 1}, 'marker': {'embeddedNul': 1}},
        })
        self.assertEqual(proof['violations'], [['child', 1, 'parent', 0]])

    def test_read_boundaries(self):
        for db in (self.old / 'chat.db', self.target):
            apply(db, """
              UPDATE sample SET rowid=-9007199254740992, item=9007199254740991,
                data=X'0000FF', marker='text' WHERE id='two';
              UPDATE sample SET item=-9007199254740991, marker='α'||char(0)||'private-example' WHERE id='one';
            """)
        proof = self.check()
        self.assertEqual(proof['risks'], {'sample': {'unsafeInteger': 1, 'embeddedNul': 1}})
        self.assertEqual(proof['riskColumns'], {
            'sample': {'rowid': {'unsafeInteger': 1}, 'marker': {'embeddedNul': 1}},
        })
        self.assertNotIn('private-example', repr(proof))

    def test_integer_key_alias_is_one_value(self):
        for db in (self.old / 'reminder.db', self.target):
            apply(db, """CREATE TABLE aliases(id INTEGER PRIMARY KEY, marker);
                INSERT INTO aliases VALUES(9223372036854775807, NULL);
                CREATE TABLE separate(id INTEGER PRIMARY KEY DESC, marker);
                INSERT INTO separate(rowid, id) VALUES(-9007199254740992, 9007199254740992);""")
        proof = self.check()
        self.assertEqual(proof['riskColumns']['aliases'], {'id': {'unsafeInteger': 1}})
        self.assertEqual(proof['risks']['aliases'], {'unsafeInteger': 1})
        self.assertEqual(proof['riskColumns']['separate'], {
            'rowid': {'unsafeInteger': 1}, 'id': {'unsafeInteger': 1}})

    def test_shadowed_rowid_is_unsupported_like_the_transfer(self):
        for name in ('RowId', '_ROWID_', 'oid'):
            with self.subTest(name=name):
                for db in (self.old / 'reminder.db', self.target):
                    apply(db, f'CREATE TABLE shadowed({name} TEXT); INSERT INTO shadowed VALUES(char(0))')
                try:
                    with self.assertRaisesRegex(ValueError, 'shadowed rowid'):
                        self.check()
                finally:
                    for db in (self.old / 'reminder.db', self.target):
                        apply(db, 'DROP TABLE shadowed')

    def test_boot_checks_physical_rowid_in_target_even_when_equality_ignores_it(self):
        for db in (self.old / 'activity.db', self.target):
            apply(db, "INSERT INTO schema_meta VALUES('digest_v3','a'),('digest_research','b')")
        apply(self.target, 'UPDATE schema_meta SET rowid=9007199254740992+rowid')
        proof = self.check(True)
        self.assertEqual(proof['riskColumns']['schema_meta'], {'rowid': {'unsafeInteger': 3}})
        with self.assertRaisesRegex(ValueError, 'row mismatch'):
            self.check(False)

    def test_malformed_text_can_also_have_an_embedded_nul(self):
        for db in (self.old / 'reminder.db', self.target):
            apply(db, "INSERT INTO other VALUES(CAST(X'FF00' AS TEXT))")
        proof = self.check()
        self.assertEqual(proof['riskColumns']['other'], {'a': {'invalidUtf8': 1, 'embeddedNul': 1}})
        self.assertEqual(proof['risks']['other'], {'invalidUtf8': 1, 'embeddedNul': 1})
        text = oracle.decode_text(b'private-example' + bytes([255]))
        self.assertNotIn('private-example', str(text))
        self.assertNotIn('private-example', repr(text))

    def test_non_finite_real(self):
        for db in (self.old / 'schedule.db', self.target):
            apply(db, "INSERT INTO items VALUES(1e999),(-1e999),(1.7976931348623157e308)")
        proof = self.check()
        self.assertEqual(proof['riskColumns']['items'], {'a': {'nonFiniteReal': 2}})
        self.assertEqual(proof['risks']['items']['nonFiniteReal'], 2)

    def test_non_utf8_text_is_not_a_blob_or_a_replacement_character(self):
        for db in (self.old / 'reminder.db', self.target):
            apply(db, "INSERT INTO other VALUES(CAST(X'FF' AS TEXT)),(X'FF'),('�')")
        proof = self.check()
        self.assertEqual(proof['riskColumns']['other'], {'a': {'invalidUtf8': 1}})
        self.assertEqual(proof['risks']['other']['invalidUtf8'], 1)
        for sql in ["X'FF'", "'�'", "CAST(X'FE' AS TEXT)"]:
            with self.subTest(sql=sql):
                apply(self.target, 'UPDATE other SET a=' + sql + ' WHERE rowid=2')
                with self.assertRaisesRegex(ValueError, 'row mismatch'):
                    self.check()

    def test_equal_display_different_types(self):
        for sql in ["UPDATE sample SET data=X'74657874' WHERE id='two'", "UPDATE items SET a=1",
                    "UPDATE sample SET marker='' WHERE id='two'", "UPDATE sample SET item=9007199254740992 WHERE id='one'",
                    "UPDATE sample SET marker='x' WHERE id='one'", "UPDATE other SET rowid=2"]:
            with self.subTest(sql=sql):
                apply(self.target, sql)
                with self.assertRaisesRegex(ValueError, 'row mismatch'):
                    self.check()
                # Repair from the reference between independent trials.
                apply(self.target, """
                  UPDATE sample SET data='text',marker=NULL WHERE id='two';
                  UPDATE sample SET item=9007199254740993,marker='x'||char(0)||'y' WHERE id='one';
                  UPDATE items SET a=1.0;
                  UPDATE other SET rowid=1;
                """)
                self.check()

    def test_orphan_contents(self):
        apply(self.target, "UPDATE child SET note='different'")
        with self.assertRaisesRegex(ValueError, 'historical orphan changed'):
            self.check()

    def test_reassigned_orphan(self):
        apply(self.target, "INSERT INTO parent VALUES('missing')")
        with self.assertRaisesRegex(ValueError, 'foreign key delta'):
            self.check()

    def test_schema(self):
        apply(self.target, 'CREATE INDEX newidx ON items(a)')
        with self.assertRaisesRegex(ValueError, 'schema mismatch'):
            self.check()

    def test_wrong_store(self):
        a, b, tmp = self.old / 'reminder.db', self.old / 'activity.db', self.root / 'tmp'
        duplicate = self.root / 'second'
        shutil.copytree(self.old, duplicate)
        a.rename(tmp)
        b.rename(a)
        tmp.rename(b)
        with self.assertRaisesRegex(ValueError, 'store mismatch'):
            oracle.compare(duplicate, self.old, False, duplicate, False, None, None, [])

    def test_boot(self):
        apply(self.target, "UPDATE schema_meta SET rowid=22")
        with self.assertRaisesRegex(ValueError, 'row mismatch'):
            self.check()
        self.check(True)
        apply(self.target, "UPDATE schema_meta SET value='2'")
        with self.assertRaisesRegex(ValueError, 'row mismatch'):
            self.check(True)

    def test_edits(self):
        change = dict(id='k', user='A', original='before', content='new', updated='d2')
        apply(self.target, "UPDATE note_items SET content='new',updated_at='d2',content_revision=1")
        self.assertEqual(self.check(True, [change])['edited'], 1)
        for edits in [[change, change], [dict(change, user='B')], [change, dict(change, id='extra')], []]:
            with self.assertRaises(ValueError):
                self.check(True, edits)
        apply(self.target, "UPDATE note_items SET user_id='B'")
        with self.assertRaisesRegex(ValueError, 'row mismatch'):
            self.check(True, [change])

    def test_missing_directory(self):
        (self.new / 'assets' / 'empty').rmdir()
        with self.assertRaisesRegex(ValueError, 'different asset paths'):
            self.check()

    def test_asset_difference(self):
        (self.new / 'assets' / 'a').write_bytes(b'tesT')
        with self.assertRaisesRegex(ValueError, 'different asset paths'):
            self.check()

    def test_links(self):
        f = self.new / 'alias'
        f.symlink_to(self.target)
        with self.assertRaisesRegex(ValueError, 'symlink'):
            self.check()
        f.unlink()
        os.link(self.target, f)
        with self.assertRaisesRegex(ValueError, 'hard link'):
            self.check()

    def test_sidecar(self):
        (self.new / 'orbit.db-wal').touch()
        with self.assertRaisesRegex(ValueError, 'sidecar'):
            self.check()

    def test_generations(self):
        writer = self.old / 'operations' / 'data-writer'
        writer.mkdir(parents=True)
        example = '00000000-0000-0000-0000-000000000000'
        def generation(number):
            return json.dumps(dict(version=2, host='0' * 64, pid=number, token=example,
                                   process=dict(scope='pid:[100]', bootId=example, startedAt=str(number))))
        first, second = writer / '1.owner', writer / '2.owner'
        first.write_text(generation(1))
        with self.assertRaisesRegex(ValueError, 'active or damaged'):
            self.check()
        self.check(leased=True)
        second.write_text(generation(2))
        os.link(second, writer / '2.released')
        self.check()
        with self.assertRaisesRegex(ValueError, 'missing live writer'):
            self.check(leased=True)
        first.write_text(generation(False))
        with self.assertRaisesRegex(ValueError, 'invalid writer'):
            self.check()

    def test_darwin(self):
        writer = self.old / 'operations' / 'data-writer'
        writer.mkdir(parents=True)
        identity = dict(version=2, host='0' * 64, pid=100, token='00000000-0000-0000-0000-000000000000',
                        process=dict(scope='darwin', bootId='100:123456', startedAt='Sun Nov 1 09:07:06 2026'))
        first = writer / '1.owner'
        first.write_text(json.dumps(identity))
        os.link(first, writer / '1.released')
        self.check()
        first.write_text(json.dumps(dict(identity, version=2.0)))
        with self.assertRaisesRegex(ValueError, 'invalid writer'):
            self.check()
        identity['process']['startedAt'] = 'invalid'
        first.write_text(json.dumps(identity))
        with self.assertRaisesRegex(ValueError, 'invalid Darwin'):
            self.check()

    def test_generation_alias(self):
        writer = self.old / 'operations' / 'data-writer'
        writer.mkdir(parents=True)
        for n in range(1, 11):
            uuid = '00000000-0000-0000-0000-000000000000'
            row = dict(version=2, host='0' * 64, pid=n, token=uuid,
                       process=dict(scope='pid:[100]', bootId=uuid, startedAt=str(n)))
            file = writer / (str(n) + '.owner')
            file.write_text(json.dumps(row))
            os.link(file, file.with_suffix('.released'))
        self.check()
        for suffix in ['owner', 'released']:
            alias = writer / ('1\u0660.' + suffix)
            alias.write_text('not a writer record')
            with self.assertRaisesRegex(ValueError, 'unexpected operation'):
                self.check()
            alias.unlink()
        file.write_text('{"version":1,' + json.dumps(row)[1:])
        with self.assertRaisesRegex(ValueError, 'duplicate JSON key'):
            self.check()

    def test_global_baseline(self):
        split = self.root / 'split'
        shutil.copytree(self.old, split)
        with self.assertRaisesRegex(ValueError, 'baseline required'):
            oracle.compare(self.new, split, False, None, False, None, None, [])
        oracle.compare(self.new, split, False, self.old, False, None, None, [])
        first, second = split / 'activity.db', split / 'schedule.db'
        first.rename(split / 'tmp')
        second.rename(first)
        (split / 'tmp').rename(second)
        with self.assertRaisesRegex(ValueError, 'store mismatch'):
            oracle.compare(self.new, split, False, self.old, False, None, None, [])
        apply(self.old / 'chat.db', "UPDATE child SET note='changed'")
        duplicate = self.root / 'second'
        shutil.copytree(self.new, duplicate)
        with self.assertRaisesRegex(ValueError, 'historical orphan changed'):
            oracle.compare(self.new, duplicate, False, self.old, False, None, None, [])

    def test_denied(self):
        # Even a privileged CI account must propagate read failures.
        with patch.object(oracle.os, 'scandir', side_effect=PermissionError()):
            with self.assertRaises(PermissionError):
                self.check()
        if os.geteuid() != 0:
            for path in [self.new / 'assets' / 'empty', self.new / 'assets' / 'a', self.target]:
                mode = path.stat().st_mode
                try:
                    path.chmod(0)
                    with self.assertRaises((PermissionError, sqlite3.OperationalError)):
                        self.check()
                finally:
                    path.chmod(mode)

    def test_meta_nonstandard_order(self):
        schema = """DROP TABLE schema_meta; CREATE TABLE schema_meta(value TEXT,key TEXT PRIMARY KEY);
                    INSERT INTO schema_meta VALUES('version','other_key');"""
        apply(self.old / 'activity.db', schema)
        apply(self.target, schema + 'UPDATE schema_meta SET rowid=9')
        with self.assertRaisesRegex(ValueError, 'row mismatch'):
            self.check(True)

    def test_mixed_affinity(self):
        schema = """DROP TABLE note_items; CREATE TABLE note_items(id,user_id,content,content_revision,updated_at);
                    INSERT INTO note_items VALUES('k','A','before',0.0,'d1');"""
        apply(self.old / 'chat.db', schema)
        apply(self.target, schema + "UPDATE note_items SET content='new',content_revision=1,updated_at='d2'")
        change = dict(id='k', user='A', original='before', content='new', updated='d2')
        with self.assertRaisesRegex(ValueError, 'source revision'):
            self.check(True, [change])
        with self.assertRaisesRegex(ValueError, 'edit format'):
            self.check(True, [dict(change, id=1.0)])

    def previous(self):
        self.generation = '00000000-0000-0000-0000-000000000001'
        name = 'system-2026-12-26T10-00-00-123Z-' + self.generation + '.aicalendar-backup'
        (self.old / 'backups').mkdir()
        self.previous_name = name
        (self.old / 'backups' / name).write_bytes(b'existing')
        (self.old / 'caldav-bridge').mkdir()
        (self.old / 'caldav-bridge' / 'control.json').write_text('{}')
        (self.old / 'migration-backups').mkdir()
        (self.old / 'migration-backups' / 'prior.db').write_bytes(b'historical')
        self.restored = self.root / 'restored'
        shutil.copytree(self.old, self.restored)
        new = name.replace('system-', 'system-g000000000001-').replace('123Z', '124Z')
        new = new.replace('.aicalendar-backup', '-' + hashlib.sha256(b'new').hexdigest() + '.aicalendar-backup')
        self.backup = self.restored / 'backups' / new
        self.backup.write_bytes(b'new')

    def restore(self, mode='restore'):
        return oracle.compare(self.old, self.restored, False, self.old, False, mode,
                              self.generation if mode == 'undo' else None, [])

    def test_control(self):
        self.previous()
        control = self.restored / 'caldav-bridge' / 'control.json'
        good = dict(version=1, enabled=False, failures=0, lastError='RESTORE_REVIEW_REQUIRED')
        control.write_text(json.dumps(good))
        self.restore()
        for change in [dict(enabled=0), dict(version=True), dict(failures=False), dict(failures=0.0)]:
            control.write_text(json.dumps(dict(good, **change)))
            with self.assertRaisesRegex(ValueError, 'no longer paused'):
                self.restore()
        control.write_text('{"enabled":true,' + json.dumps(good)[1:])
        with self.assertRaisesRegex(ValueError, 'duplicate JSON'):
            self.restore()

    def test_safety(self):
        self.previous()
        (self.restored / 'caldav-bridge' / 'control.json').write_text(json.dumps(dict(
            version=1, enabled=False, failures=0, lastError='RESTORE_REVIEW_REQUIRED')))
        for path in [self.backup, self.backup.parent / self.previous_name]:
            keep = path.read_bytes()
            path.unlink()
            with self.assertRaises(ValueError):
                self.restore()
            path.touch()
            with self.assertRaisesRegex(ValueError, 'invalid safety'):
                self.restore()
            path.write_bytes(keep)
        (self.backup.parent / self.previous_name).write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, 'different asset'):
            self.restore()
        self.backup.rename(self.backup.parent / 'system-000000.aicalendar-backup')
        with self.assertRaisesRegex(ValueError, 'invalid safety'):
            self.restore()

    def test_first_safety_and_migration(self):
        self.previous()
        for base in (self.old, self.restored):
            (base / 'backups' / self.previous_name).unlink()
        (self.old / 'backups').rmdir()
        (self.restored / 'caldav-bridge' / 'control.json').write_text(json.dumps(dict(
            version=1, enabled=False, failures=0, lastError='RESTORE_REVIEW_REQUIRED')))
        self.restore()
        (self.restored / 'migration-backups' / 'prior.db').write_bytes(b'not historical')
        with self.assertRaisesRegex(ValueError, 'different asset'):
            self.restore()

    def test_safety_generation(self):
        self.previous()
        (self.restored / 'caldav-bridge' / 'control.json').write_text(json.dumps(dict(
            version=1, enabled=False, failures=0, lastError='RESTORE_REVIEW_REQUIRED')))
        self.backup.write_bytes(b'bad')
        with self.assertRaisesRegex(ValueError, 'invalid safety'):
            self.restore()
        self.backup.write_bytes(b'new')
        for replacement in ['g000000000000', 'g000000000002', 'g00000000000\u0661']:
            renamed = self.backup.rename(self.backup.with_name(self.backup.name.replace('g000000000001', replacement)))
            with self.assertRaisesRegex(ValueError, 'safety'):
                self.restore()
            renamed.rename(self.backup)
        second = self.backup.rename(self.backup.with_name(self.backup.name.replace('g000000000001', 'g000000000002')))
        for base in (self.old, self.restored):
            (base / 'backups' / self.backup.name).write_bytes(b'new')
        self.restore()
        second.rename(second.with_name(second.name.replace('g000000000002', 'g000000000001').replace('124Z', '125Z')))
        with self.assertRaisesRegex(ValueError, 'safety generation'):
            self.restore()

    def test_undo(self):
        self.previous()
        for path in self.old.iterdir():
            if path.name in ('backups', 'migration-backups'):
                continue
            dest = self.restored / ('.' + path.name + '.pre-restore-' + self.generation)
            (shutil.copytree if path.is_dir() else shutil.copyfile)(path, dest)
        self.restore('undo')
        history = self.restored / 'migration-backups' / 'prior.db'
        history.unlink()
        with self.assertRaisesRegex(ValueError, 'different asset'):
            self.restore('undo')
        history.write_bytes(b'historical')
        extra = self.restored / ('.assets.pre-restore-' + self.generation) / 'extra'
        extra.touch()
        with self.assertRaisesRegex(ValueError, 'different asset'):
            self.restore('undo')
        extra.unlink()
        (self.restored / ('.chat.db.pre-restore-' + self.generation)).unlink()
        with self.assertRaisesRegex(ValueError, 'recovery copy mismatch'):
            self.restore('undo')

    def test_cli(self):
        data = dict(left=str(self.old), right=str(self.new), origin=str(self.old), boot=False, leased=False,
                    archive=None, generation=None, changes=[])
        def execute(payload, *args):
            return subprocess.run([sys.executable, '-I', '-B', oracle.__file__, *args],
                                  input=json.dumps(payload), capture_output=True, text=True)
        good = execute(data)
        self.assertEqual(good.returncode, 0, good.stderr)
        self.assertEqual(json.loads(good.stdout), self.check())
        self.assertNotEqual(execute(dict(data, origin=None)).returncode, 0)
        self.assertNotEqual(execute(data, 'unapproved').returncode, 0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
