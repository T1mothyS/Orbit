from datetime import datetime, timezone
from copy import deepcopy
import importlib.util
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import tarfile
import unittest
import sys
import shutil
import sqlite3
import subprocess
from unittest.mock import patch
sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location('ops', Path(__file__).with_name('orbit-operations.py'))
ops = importlib.util.module_from_spec(spec); spec.loader.exec_module(ops)

archive_spec = importlib.util.spec_from_file_location('release_archive', Path(__file__).parent / 'operations/verify-release-archive.py')
release_archive = importlib.util.module_from_spec(archive_spec)
archive_spec.loader.exec_module(release_archive)

sample_spec = importlib.util.spec_from_file_location('resource_sample', Path(__file__).parent / 'operations/sample-linux-resources.py')
resource_sample = importlib.util.module_from_spec(sample_spec)
sample_spec.loader.exec_module(resource_sample)


health_spec = importlib.util.spec_from_file_location('health', Path(__file__).parent / 'operations/health-summary.py')
health = importlib.util.module_from_spec(health_spec)
health_spec.loader.exec_module(health)
now = datetime(2030, 1, 2, tzinfo=timezone.utc)
ref = dict(release='synthetic', volume='sample', policy='v1')
base = {**ref, **{k: dict(**ref, snapshot='synthetic', location=k, ok=True, verified=True, observedAt=now.isoformat()) for k in ['backup', 'offsite', 'calendar', 'proxy', 'jobs', 'singleWriter', 'rollback', 'coldStart']}}
rows = [dict(observedAt=t, filesystem=dict(totalBytes=100, availableBytes=free, availableInodes=40), memoryBytes=dict(MemTotal=100, MemAvailable=50)) for (t, free) in [('2030-01-01T23:59:00Z', 50), (now.isoformat(), 30)]]

class HealthSummaryTests(unittest.TestCase):
    def test_backup_policy_must_match(self):
        for key in ('backup', 'offsite'):
            b = deepcopy(base)
            b[key]['policy'] = 'old'
            self.assertIn(key + '.policy', health.evaluate(rows, b, now)['warnings'])

    def test_inode_exhaustion_and_missing_evidence(self):
        x = deepcopy(rows)
        x[-1]['filesystem']['availableInodes'] = 0
        self.assertIn('inodes.exhausted', health.evaluate(x, base, now)['warnings'])
        for value in (None, -1, True, 0.2, 2**65):
            x[-1]['filesystem']['availableInodes'] = value
            self.assertEqual(health.evaluate(x, base, now)['status'], 'UNKNOWN')

    def test_untrusted_labels(self):
        b = deepcopy(base)
        b['offsite']['location'] = ' backup '
        self.assertEqual(health.evaluate(rows, b, now)['status'], 'UNKNOWN')
        b = deepcopy(base)
        for obj in [b, *[v for v in b.values() if isinstance(v, dict)]]:
            obj['release'] = ' '
        self.assertEqual(health.evaluate(rows, b, now)['status'], 'WARN')


    def test_normal(self):
        out = health.evaluate(rows, base, now)
        self.assertEqual(out['status'], 'OK')
        self.assertEqual(out['availableChangePoints']['disk'], -20)

    def test_missing(self):
        self.assertEqual(health.evaluate([], {}, now)['status'], 'UNKNOWN')

    def test_stale(self):
        b = deepcopy(base)
        b['backup']['observedAt'] = '2029-12-31T00:00:00Z'
        b['offsite']['verified'] = False
        o = health.evaluate(rows, b, now)
        self.assertIn('backup.stale', o['warnings'])
        self.assertIn('offsite.integrity', o['missing'])

    def test_partial(self):
        x = deepcopy(rows)
        x[-1]['filesystem']['availableBytes'] = 0
        x[-1]['memoryBytes'] = None
        o = health.evaluate(x, base, now)
        self.assertIn('disk.low', o['warnings'])
        self.assertIn('memoryBytes', o['missing'])

    def test_time(self):
        self.assertEqual(health.evaluate(rows[::-1], base, now)['status'], 'UNKNOWN')

    def test_identity(self):
        for service in ['coldStart', 'rollback', 'singleWriter']:
            for key in ref:
                b = deepcopy(base)
                b[service][key] = 'different'
                self.assertIn(service + '.' + key, health.evaluate(rows, b, now)['warnings'])

    def test_failure(self):
        for k in ['proxy', 'calendar', 'jobs']:
            b = deepcopy(base)
            b[k].update(ok=False, reason='do-not-output')
            o = health.evaluate(rows, b, now)
            self.assertIn(k + '.failure', o['warnings'])
            self.assertNotIn('do-not-output', str(o))

    def test_wrong_generation_or_host(self):
        for (key, value) in [('location', 'backup'), ('snapshot', 'wrong'), ('volume', 'old'), ('release', 'old')]:
            b = deepcopy(base)
            b['offsite'][key] = value
            self.assertNotEqual(health.evaluate(rows, b, now)['status'], 'OK')

    def test_bad_input(self):
        for x in [None, {}, rows * 1000, [None]]:
            self.assertEqual(health.evaluate(x, base, now)['status'], 'UNKNOWN')

    def test_unknown_disk(self):
        for value in [None, True, -1, 101, float('nan'), 10 ** 500]:
            x = deepcopy(rows)
            x[-1]['filesystem']['availableBytes'] = value
            self.assertIn('filesystem', health.evaluate(x, base, now)['missing'])

    def test_age_boundaries(self):
        for time in ['2030-01-02T00:01:00Z', '2030-01-01T23:59:00', 'bad']:
            b = deepcopy(base)
            b['calendar']['observedAt'] = time
            self.assertEqual(health.evaluate(rows, b, now)['status'], 'UNKNOWN')

    def test_cli_denies_invalid_envelopes(self):
        for raw in [b'private', b'{"samples":[],"proof":{},"proof":{}}', b'x' * 1048577, b'\xff']:
            p = subprocess.run([sys.executable, health.__file__], input=raw, capture_output=True)
            self.assertEqual(p.returncode, 2)
            self.assertEqual(p.stderr, b'')
            self.assertNotIn(b'private', p.stdout)
            self.assertEqual(json.loads(p.stdout)['status'], 'UNKNOWN')

    def test_bad_proof(self):
        for (service, field) in [('offsite', 'location'), ('backup', 'snapshot'), ('jobs', 'volume'), ('calendar', 'release'), ('proxy', 'policy')]:
            b = deepcopy(base)
            b[service][field] = True
            self.assertNotEqual(health.evaluate(rows, b, now)['status'], 'OK')


class AndroidReminderRetentionTests(unittest.TestCase):
    def test_prune_with_android_text_bindings_survives_reopen(self):
        source = (Path(__file__).resolve().parents[1] /
                  'android/app/src/main/java/io/github/t1mothys/orbit/ReminderDatabase.kt').read_text()
        schema = source.split('db.execSQL("""', 1)[1].split('"""', 1)[0]
        prune = source.split('fun prune(', 1)[1].split('fun clear(', 1)[0]
        predicate = prune.split('"local_reminders"', 1)[1].split('"')[1]
        self.assertIn('arrayOf(account, before.toString())', prune)
        cutoff = 1_800_000_000_000
        rows = [
            ('A', 'expired', cutoff - 1, None),
            ('A', 'old-fired', cutoff - 2, cutoff - 1),
            ('A', 'edge', cutoff, None),
            ('A', 'future', cutoff + 1, None),
            ('A', 'recent', cutoff - 2, cutoff + 1),
            ('A', 'fired-edge', cutoff - 2, cutoff),
            ('B', 'expired', cutoff - 1, None),
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'reminders.db'
            db = sqlite3.connect(path)
            try:
                db.execute(schema)
                db.executemany("""
                    INSERT INTO local_reminders
                    (account_id, occurrence_key, revision, tier, trigger_at, expires_at, title, body,
                     target_path, status, fired_at) VALUES (?, ?, 'rev', 1, 0, ?, '', '', '/schedule', ?, ?)
                """, [(a, k, e, 'fired_local' if f else 'scheduled', f) for a, k, e, f in rows])
                # SQLiteDatabase.delete binds selectionArgs as strings even for epoch milliseconds.
                db.execute('DELETE FROM local_reminders WHERE ' + predicate, ('A', str(cutoff)))
                db.commit()
            finally:
                db.close()
            db = sqlite3.connect(path)
            try:
                self.assertEqual(db.execute(
                    'SELECT account_id, occurrence_key, expires_at, fired_at FROM local_reminders ORDER BY alarm_slot'
                ).fetchall(), rows[2:])
                self.assertEqual(db.execute('DELETE FROM local_reminders WHERE ' + predicate,
                                            ('A', str(cutoff))).rowcount, 0)
            finally:
                db.close()


class ProductionHoldTests(unittest.TestCase):
    def test_legacy_upload_is_rejected_before_loading_credentials(self):
        sender = Path(__file__).parent / 'operations/send-release.py'
        for args in ([], ['--archive', 'missing', '--inventory', 'missing'],
                     ['--probe', '--archive', 'missing'], ['--probe', '--inventory', 'missing']):
            with self.subTest(args=args):
                result = subprocess.run([sys.executable, '-B', str(sender), *args], capture_output=True,
                                        text=True, env={'ORBIT_CD_ENABLED': 'true'})
                self.assertEqual(result.returncode, 2)
                self.assertIn('Production deployment is on HOLD', result.stderr)

    @unittest.skipUnless(os.name == 'posix', 'deployment uses a Unix host')
    def test_apply_stops_before_lock_and_does_not_disable_recovery(self):
        program = Path(__file__).parent / 'operations/deploy-release.py'
        with tempfile.TemporaryDirectory() as directory:
            root = str(Path(directory).resolve())
            command = [sys.executable, '-B', str(program), '--id', 'orbit-synthetic']
            for name in ('current', 'staging', 'backups', 'pm2', 'node'):
                command.extend(['--' + name, root])
            journal = Path(root) / 'orbit-synthetic'
            journal.mkdir()
            (journal / 'transaction.json').write_text('{}')
            for flags in (['--apply'], ['--apply', '--recover'], ['--recover']):
                result = subprocess.run([*command, *flags], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                if '--apply' in flags:
                    self.assertEqual(result.stdout.strip(), 'PRODUCTION_DEPLOYMENT_ON_HOLD')
                else:
                    self.assertEqual(result.stdout.strip(), 'RELEASE_TRANSACTION_NOT_RECOVERABLE')

    def test_ui_uses_fresh_shared_cache_and_fixed_browser_installation(self):
        ci = (Path(__file__).resolve().parents[1] / '.github/workflows/ci.yml').read_text()
        install, ui = ci.split('id: ui', 1)
        browsers = 'PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright"'
        self.assertIn(browsers + ' npx playwright install', install)
        setup, wrapper = ui.split('run_ui() {', 1)
        self.assertIn('ui_cache="$(mktemp -d ', setup)
        self.assertIn('XDG_CACHE_HOME="$ui_cache" ' + browsers, wrapper.split('}', 1)[0])
        for script in ('verify-ui-fonts.mjs', 'verify-ui-execution.mjs'):
            self.assertIn('run_ui scripts/' + script, wrapper)

    def test_ui_failure_preserves_first_run_without_candidate_rerun(self):
        ci = (Path(__file__).resolve().parents[1] / '.github/workflows/ci.yml').read_text()
        self.assertLess(ci.index('verify-ui-fonts.mjs'), ci.index('verify-ui-execution.mjs'))
        self.assertEqual(ci.count('verify-ui-execution.mjs'), 1)
        self.assertNotIn('ORBIT_UI_VISUAL_CANDIDATES', ci)
        self.assertNotIn('npm run test:ui', ci)
        upload = ci.split('name: orbit-ui-failures', 1)[1].split('retention-days:', 1)[0]
        for directory in ('orbit-ui-render', 'orbit-ui-tests'):
            self.assertIn(directory, upload)

    def test_product_ci_has_no_production_handoff(self):
        ci = (Path(__file__).resolve().parents[1] / '.github/workflows/ci.yml').read_text()
        for marker in ('ORBIT_DEPLOY_', 'ORBIT_CD_ENABLED', 'send-release.py', 'environment: production'):
            self.assertNotIn(marker, ci)
        for marker in ('push:', 'pull_request:', 'workflow_dispatch:', 'npm test', 'verify-ui-execution.mjs',
                       'verify-release-archive.py', 'verify-linux-release.mjs', 'orbit-linux-release'):
            self.assertIn(marker, ci)


class ResourceSampleTests(unittest.TestCase):
    def test_window_uses_interval_deltas_and_excludes_guest_from_total(self):
        before = {'cpu': resource_sample.cpu_counters('cpu 10 2 3 50 5 1 2 0 100 100'),
                  'paging': (4, 2), 'disk': (10, 20, 5, 10, 20)}
        after = {'cpu': resource_sample.cpu_counters('cpu 12 2 3 55 6 1 2 2 105 102'),
                 'paging': (5, 2), 'disk': (12, 20, 9, 10, 30)}
        result = resource_sample.window(before, after, 2, 4096)
        self.assertEqual(result['cpu'], {'busyPercent': 20, 'ioWaitPercent': 10, 'stealPercent': 20})
        self.assertEqual(result['paging'], {'swapInBytes': 4096, 'swapOutBytes': 0})
        self.assertEqual(result['disk']['readsPerSecond'], 1)
        self.assertEqual(result['disk']['meanReadMs'], 2)
        self.assertIsNone(result['disk']['meanWriteMs'])

    def test_missing_device_and_reset_do_not_appear_as_zero_load(self):
        self.assertIsNone(resource_sample.disk_counters('8 1 sda1 1 0 10 4 1 0 20 5 0 2 3', (8, 2)))
        before = {'cpu': (8,) * 8, 'paging': None, 'disk': None}
        after = {'cpu': (2,) * 8, 'paging': (0, 0), 'disk': (0,) * 5}
        self.assertEqual(resource_sample.window(before, after, 1, 4096), {'cpu': None, 'paging': None, 'disk': None})


class ReleaseArchiveTests(unittest.TestCase):
    commit = '2' * 40
    version = '0.56.0-261008.2200'

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.archive = Path(self.temp.name) / 'test.tgz'

    def write_archive(self, *, add_member=None, bad_source_hash=False):
        files = {name: b'fixture' for name in release_archive.REQUIRED}
        manifest = {'commit': self.commit, 'version': self.version, 'platform': 'linux', 'arch': 'x64',
                    'node': 'v22.23.2', 'dependencies': 'complete-linux-node_modules',
                    'files': {name: hashlib.sha256(value).hexdigest() for name, value in files.items()
                              if not name.startswith('node_modules/')}}
        if bad_source_hash:
            files['dist/index.html'] = b'changed after building the manifest'
        files[release_archive.MANIFEST] = json.dumps(manifest).encode()
        with tarfile.open(self.archive, 'w:gz') as archive:
            directory = tarfile.TarInfo(release_archive.ROOT)
            directory.type = tarfile.DIRTYPE
            archive.addfile(directory)
            for name, value in files.items():
                member = tarfile.TarInfo(f'{release_archive.ROOT}/{name}')
                member.size = len(value)
                archive.addfile(member, io.BytesIO(value))
            cli = tarfile.TarInfo(f'{release_archive.ROOT}/node_modules/.bin/tsx')
            cli.type = tarfile.SYMTYPE
            cli.linkname = '../tsx/dist/cli.mjs'
            archive.addfile(cli)
            if add_member:
                archive.addfile(add_member)
        return hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def verify(self, sha, commit=None):
        return release_archive.verify_archive(self.archive, sha, commit or self.commit, self.version, dependency_mode="complete")

    def test_frozen_identity_runtime_symlink_and_capacity_inventory(self):
        sha = self.write_archive()
        with self.assertRaisesRegex(ValueError, 'RELEASE_MANIFEST_IDENTITY_MISMATCH'):
            release_archive.verify_archive(self.archive, sha, self.commit, self.version)
        result = self.verify(sha)
        self.assertEqual(result['sha256'], sha)
        self.assertEqual(result['archiveBytes'], self.archive.stat().st_size)
        self.assertGreater(result['estimatedBlockBytes'], result['fileBytes'])
        self.assertEqual(result['entries'], len(release_archive.REQUIRED) + 3)

    def test_archive_must_match_both_frozen_package_files_when_requested(self):
        sha = self.write_archive()
        expected = hashlib.sha256(b'fixture').hexdigest()

        def check(*digests):
            return release_archive.verify_archive(self.archive, sha, self.commit, self.version,
                                                  dependency_mode='complete', package_hashes=digests)
        self.assertEqual(check(expected, expected), self.verify(sha))
        for pair in [('f' * 64, expected), (expected, 'f' * 64), (expected,), ()]:
            with self.subTest(pair=pair), self.assertRaisesRegex(ValueError, 'RELEASE_PACKAGE_HASH_MISMATCH'):
                check(*pair)

    def test_production_rejects_modified_dependencies_missing_assets_and_nested_tools(self):
        names = release_archive.PRODUCTION_FILES | {'node_modules/' + item for item in release_archive.NATIVE}
        names.add('node_modules/esbuild/test/fixtures/node_modules/example.js')
        members = dict.fromkeys(names, 'file')
        modules = {k: '0:' + hashlib.sha256(b'fixture').hexdigest() for k in names if k.startswith('node_modules/')}
        tree = hashlib.sha256()
        packages = {'': {'version': self.version, 'dependencies': {}}}
        for name in sorted(modules):
            tree.update((name + chr(0) + modules[name] + chr(10)).encode())
            packages['/'.join(name.split('/')[:3 if name.startswith('node_modules/@') else 2])] = {}

        def check(files, entries):
            release_archive.verify_production({'modulesSha256': tree.hexdigest()}, files, entries,
                                              {'version': self.version, 'packages': packages}, self.version)
        check(members, modules)
        with self.assertRaisesRegex(ValueError, 'RELEASE_MODULE_HASH_MISMATCH'):
            check(members, {**modules, 'node_modules/esbuild/lib/main.js': 'changed'})
        with self.assertRaisesRegex(ValueError, 'RELEASE_UNEXPECTED_PACKAGE'):
            check({**members, 'node_modules/esbuild/node_modules/vite/package.json': 'file'}, modules)
        for missing in ('server/file-parser-worker.mjs', 'assets/fonts/NotoSansSC.ttf'):
            with self.assertRaisesRegex(ValueError, 'RELEASE_REQUIRED_FILES_MISSING'):
                check({k: v for k, v in members.items() if k != missing}, modules)

    def test_outer_sha_target_commit_and_source_hash_are_independent(self):
        sha = self.write_archive()
        with self.assertRaisesRegex(ValueError, 'RELEASE_ARCHIVE_SHA_MISMATCH'):
            self.verify('0' * 64)
        with self.assertRaisesRegex(ValueError, 'RELEASE_MANIFEST_IDENTITY_MISMATCH'):
            self.verify(sha, '3' * 40)
        with self.assertRaisesRegex(ValueError, 'RELEASE_SOURCE_HASH_MISMATCH'):
            self.verify(self.write_archive(bad_source_hash=True))

    def test_rejects_path_escape_server_files_and_duplicate_members(self):
        for name, reason in [('smart-schedule-agent/../elsewhere', 'ARCHIVE_PATH_INVALID'),
                             ('smart-schedule-agent/data/unrelated', 'ARCHIVE_SERVER_FILES_FORBIDDEN'),
                             ('smart-schedule-agent/dist/index.html', 'ARCHIVE_DUPLICATE_MEMBER')]:
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, reason):
                self.verify(self.write_archive(add_member=tarfile.TarInfo(name)))

    def test_rejects_link_escape_and_child_written_through_runtime_link(self):
        outside = tarfile.TarInfo('smart-schedule-agent/node_modules/unsafe')
        outside.type = tarfile.SYMTYPE
        outside.linkname = '../../elsewhere'
        with self.assertRaisesRegex(ValueError, 'ARCHIVE_LINK_OUTSIDE_DEPENDENCIES'):
            self.verify(self.write_archive(add_member=outside))
        child = tarfile.TarInfo('smart-schedule-agent/node_modules/.bin/tsx/child')
        with self.assertRaisesRegex(ValueError, 'ARCHIVE_PATH_THROUGH_NON_DIRECTORY'):
            self.verify(self.write_archive(add_member=child))

class OperationsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.releases = self.root / 'releases'; self.releases.mkdir()
        self.state = self.root / 'state'
        self.logs = self.root / 'logs'; self.logs.mkdir()
        self.config = {'stateDir': str(self.state), 'services': {'main': {'releaseRoot': str(self.releases), 'releasePrefix': 'release-', 'currentPath': str(self.releases / 'release-current')}}, 'logs': [{'root': str(self.logs), 'active':['application.log'], 'archives':['closed-*.log']}]}
        self.config_ref = self.root / 'config.ref'; self.config_ref.touch()
        self.data_ref = self.root / 'recovery.ref'; self.data_ref.touch()
        self.runtime = self.directory('release-runtime'); (self.runtime / 'node_modules').mkdir()
        (self.runtime / 'node_modules/module.js').write_text('synthetic')
        ops.atomic(self.runtime / '.release-manifest.json', {'platform': 'linux', 'arch': 'x64'})

    def tearDown(self): self.temp.cleanup()

    def directory(self, name):
        directory = self.releases / name; directory.mkdir()
        (directory / 'server').mkdir(); (directory / 'dist').mkdir(); (directory / 'dist/index.html').write_text('synthetic')
        ops.atomic(directory / 'package.json', {'version': '0.56.0-261008.2200', 'dependencies': {'synthetic':'1'}})
        ops.atomic(directory / 'package-lock.json', {'version':'ignored', 'packages': {'':{'version':'ignored'}, 'node_modules/synthetic':{'version':'1'}}})
        return directory

    def evidence(self, i, status='success'):
        directory = self.directory('release-' + str(i))
        return {'id':'attempt-' + str(i), 'service':'main', 'version':'0.56.0-261008.2200', 'commit':'a'*40, 'path':str(directory), 'status':status, 'finishedAt':f'2026-01-{i+1:02d}T00:00:00Z', 'checks':dict.fromkeys(ops.CHECKS,True), 'recovery':{'configRef':str(self.config_ref), 'dataRecoveryRef':str(self.data_ref), 'dependencyHash':ops.dependency_hash(directory), 'runtime':{'kind':'directory','path':str(self.runtime/'node_modules')}}}

    def populate(self, count=11):
        items = [self.evidence(i) for i in range(count)]
        for item in items: ops.record(self.config,item)
        return items

    @patch.object(ops,'active_under',return_value=False)
    def test_ten_old_successes_current_failures_and_dry_run(self,_):
        items = self.populate(12)
        self.config['services']['main']['currentPath'] = items[-1]['path']
        failed = self.evidence(13,'failed'); ops.record(self.config,failed)
        preview = ops.maintenance(self.config)
        self.assertEqual([x['id'] for x in preview['releases']], ['attempt-0'])
        self.assertTrue(Path(items[0]['path']).exists())
        ops.maintenance(self.config,True)
        self.assertFalse(Path(items[0]['path']).exists())
        self.assertTrue(Path(items[-1]['path']).exists()); self.assertTrue(Path(failed['path']).exists())

    @patch.object(ops,'active_under',return_value=False)
    def test_shared_dependency_is_protected_then_frozen(self,_):
        items = self.populate()
        first = Path(items[0]['path']); (first / 'node_modules').mkdir(); (first / 'node_modules/module.js').write_text('synthetic')
        ops.atomic(first / '.release-manifest.json',{'platform':'linux','arch':'x64'})
        for item in items:
            item['recovery']['runtime']['path'] = str(first/'node_modules'); ops.record(self.config,item)
        preview = ops.maintenance(self.config)
        self.assertEqual(preview['releases'],[])
        self.assertIn('SHARED_RUNTIME_PROTECTED', [w['code'] for w in preview['warnings']])
        frozen = ops.freeze_runtime(self.config,'main',str(first))
        self.assertTrue(Path(frozen['runtime']['path']).exists())
        self.assertEqual(len(ops.maintenance(self.config)['releases']),1)
        ops.maintenance(self.config,True)
        self.assertFalse(first.exists())
        # Runtime material is outside release cleanup, and corruption removes recovery eligibility.
        Path(frozen['runtime']['path']).write_text('corrupt')
        ledger = ops.read(self.state/'deployments.json',{})
        self.assertFalse(ops.recovery_ready(ledger['records'][1]))

    @patch.object(ops,'active_under',return_value=False)
    def test_unknown_missing_config_data_and_business_files_are_protected(self,_):
        items = self.populate()
        oldest = Path(items[0]['path']); (oldest/'users.db').touch()
        self.assertEqual(ops.maintenance(self.config)['releases'],[])
        self.assertIn('BUSINESS_OR_CONFIG_PATH_PROTECTED',[w['code'] for w in ops.maintenance(self.config)['warnings']])
        self.config_ref.unlink()
        self.assertEqual(ops.maintenance(self.config)['releases'],[])
        self.assertTrue(oldest.exists())
        self.assertFalse(ops.recovery_ready(items[1]))

    def test_incomplete_attempts_and_concurrent_deployments(self):
        item = self.evidence(0); item['checks']['health'] = False
        with self.assertRaisesRegex(ValueError,'INCOMPLETE'): ops.record(self.config,item)
        item['status'] = 'running'; ops.record(self.config,item)
        self.assertEqual(ops.maintenance(self.config,True)['code'],'DEPLOYMENT_IN_PROGRESS')
        with ops.lock(self.state):
            with self.assertRaises(OSError):
                with ops.lock(self.state): pass

    def test_invalid_paths_and_dependency_changes(self):
        service = self.config['services']['main']
        for file in (self.root,self.releases,self.root/'release-outside',self.releases/'wrong-name'):
            with self.assertRaises(ValueError): ops.release_path(service,str(file))
        item = self.evidence(0)
        declaration = ops.read(Path(item['path'])/'package-lock.json',{})
        declaration['packages']['node_modules/synthetic']['version'] = '2'
        ops.atomic(Path(item['path'])/'package-lock.json',declaration)
        self.assertFalse(ops.recovery_ready(item))

    def test_corrupt_ledger_fails_closed(self):
        self.state.mkdir(); (self.state/'deployments.json').write_text('invalid json')
        with self.assertRaisesRegex(ValueError,'LEDGER_INVALID'): ops.maintenance(self.config,True)
        self.assertEqual((self.state/'deployments.json').read_text(),'invalid json')

    def test_relocation_preserves_deployment_success_time(self):
        item=self.evidence(0);ops.record(self.config,item)
        stamp=item.pop('finishedAt');ops.record(self.config,item)
        self.assertEqual(ops.read(self.state/'deployments.json',{})['records'][0]['finishedAt'],stamp)

    @patch.object(ops,'active_under',return_value=True)
    def test_active_process_or_unobserved_process_is_protected(self,_):
        self.populate()
        self.assertEqual(ops.maintenance(self.config)['releases'],[])

    @patch.object(ops,'active_under',return_value=False)
    def test_symlink_release_is_never_deleted(self,_):
        self.populate()
        link = self.releases/'release-link'
        try: link.symlink_to(self.runtime,target_is_directory=True)
        except OSError: self.skipTest('symlink privilege unavailable')
        with self.assertRaises(ValueError): ops.release_path(self.config['services']['main'],str(link))

    @patch.object(ops,'active_under',return_value=False)
    def test_global_log_budget_oldest_first_active_and_business_untouched(self,_):
        for i in range(4):
            file = self.logs / f'closed-{i}.log'
            with file.open('wb') as handle: handle.truncate(80*1024*1024)
            os.utime(file,(i+100,i+100))
        active = self.logs/'application.log'; active.write_text('live')
        business = self.logs/'users.db'; business.write_text('protected')
        manifest = self.logs/'deployment-evidence.json'; manifest.write_text('{}')
        preview = ops.maintenance(self.config)
        self.assertEqual([Path(f['path']).name for f in preview['logs']['delete']],['closed-0.log','closed-1.log'])
        self.assertLessEqual(preview['logs']['projectedBytes'],225*1024*1024)
        ops.maintenance(self.config,True)
        active.write_text('still live')
        self.assertTrue(business.exists()); self.assertTrue(manifest.exists()); self.assertTrue((self.logs/'closed-3.log').exists())

    @patch.object(ops,'active_under',return_value=False)
    def test_capacity_warning_for_large_active_log(self,_):
        active = self.logs/'application.log'
        with active.open('wb') as handle: handle.truncate(301*1024*1024)
        plan = ops.logs_plan(self.config)
        self.assertTrue(plan['capacityWarning']); self.assertEqual(plan['delete'],[])

    @patch.object(ops,'active_under',return_value=False)
    def test_failed_diagnostics_expire_without_destroying_recent_evidence(self,_):
        old = self.evidence(0,'failed'); old.update(errorCode='STATIC_ASSET_FAILED',failureStage='STATIC_ASSETS')
        recent = self.evidence(1,'failed'); recent.update(finishedAt=ops.now(),errorCode='HEALTH_CHECK_FAILED',failureStage='HEALTH')
        ops.record(self.config,old); ops.record(self.config,recent)
        ops.maintenance(self.config,True)
        rows = ops.read(self.state/'deployments.json',{})['records']
        self.assertNotIn('errorCode',rows[0]); self.assertEqual(rows[1]['errorCode'],'HEALTH_CHECK_FAILED')

    @patch.object(ops,'active_under',return_value=False)
    def test_cleanup_failure_preserves_record_and_running_release(self,_):
        self.populate()
        with patch.object(ops.shutil,'rmtree',side_effect=OSError('synthetic')):
            result = ops.maintenance(self.config,True)
        self.assertEqual(result['failures'][0]['code'],'RELEASE_CLEANUP_FAILED')
        self.assertTrue((self.releases/'release-0').exists())
        self.assertNotIn('prunedAt',ops.read(self.state/'deployments.json',{})['records'][0])

@unittest.skipUnless(os.name == 'posix', 'deployment uses a Unix host')
class ReleaseSwitchTests(unittest.TestCase):
    def test_switch_and_failure_preserve_current_data(self):
        deploy_spec = importlib.util.spec_from_file_location(
            'release_switch', Path(__file__).parent / 'operations/deploy-release.py')
        deploy = importlib.util.module_from_spec(deploy_spec)
        deploy_spec.loader.exec_module(deploy)
        for fail in (False, True):
            with self.subTest(fail=fail), tempfile.TemporaryDirectory() as directory:
                root = Path(directory).resolve()
                current, old, stage, failed, backup = (root / name for name in ('current', 'old', 'staged', 'failed', 'backup'))
                for folder in (current, stage, backup):
                    folder.mkdir()
                (current / 'data').mkdir()
                (current / '.env').write_text('old config fixture')
                (current / 'data/local.db').write_text('old data fixture')
                (current / 'version').write_text('before')
                (stage / 'version').write_text('after')

                class FixtureRuntime:
                    pm2 = 'fixture-pm2'
                    env = {}
                    started = True

                    def stop(self):
                        self.started = False

                    def restart(self, enabled=False):
                        self.started = True
                        if enabled:
                            (current / 'data/local.db').write_text('new valid data fixture')

                    def verify(self, folder, commit=None, version=None):
                        if not self.started:
                            raise AssertionError('runtime should be running')
                        if commit and fail:
                            raise RuntimeError('synthetic readiness failure')
                        assert (folder / 'version').read_text() == ('after' if commit else 'before')

                    def verify_public(self, commit=None, version=None):
                        pass

                real_call = deploy.call
                def call(*args, **kwargs):
                    return b'' if args[0] == 'fixture-pm2' else real_call(*args, **kwargs)
                with patch.object(deploy, 'call', side_effect=call):
                    args = (FixtureRuntime(), current, old, stage, failed, backup, {'commit': '0' * 40, 'version': 'new'})
                    if fail:
                        with self.assertRaisesRegex(RuntimeError, 'synthetic readiness failure'):
                            deploy.switch_release(*args)
                    else:
                        deploy.switch_release(*args)

                self.assertEqual(json.loads((backup / 'transaction.json').read_text())['phase'], 'rolled-back' if fail else 'success')
                self.assertEqual((current / '.env').read_text(), 'old config fixture')
                self.assertEqual((current / 'data/local.db').read_text(), 'new valid data fixture')
                self.assertEqual((current / 'version').read_text(), 'before' if fail else 'after')
                self.assertTrue((failed if fail else old).is_dir())
                with tarfile.open(backup / 'data-config.tar') as archived:
                    self.assertEqual(archived.extractfile('data/local.db').read(), b'old data fixture')


@unittest.skipUnless(os.name == 'posix', 'release retention uses Unix locks')
class ReleaseFileRetentionTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location(
            'release_retention', Path(__file__).parent / 'operations/prune-release-files.py')
        self.retention = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.retention)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.current, self.staging, self.backups = (root / name for name in ('app', 'staging', 'backups'))
        for path in (self.current, self.staging, self.backups):
            path.mkdir()
        (self.staging / '.ci-receive.lock').touch()
        self.rollbacks = {}
        for run in range(1, 5):
            release = f'orbit-ci-{run}-1-{run:012x}'
            rollback = self.current.with_name('app.rollback-' + release)
            rollback.mkdir()
            (rollback / 'package-lock.json').write_text('{}')
            (rollback / 'node_modules').mkdir()
            (rollback / 'node_modules/fixture').write_text('example dependency')
            self.rollbacks[run] = rollback
            receipt = self.backups / release
            receipt.mkdir()
            backup = receipt / 'data-config.tar'
            backup.touch()
            (receipt / 'data-config.tar.sha256').touch()
            metadata = {'release_id': release, 'rollback': str(rollback), 'backup': str(backup),
                        'commit': f'{run:040x}', 'phase': 'success'}
            (receipt / 'transaction.json').write_text(json.dumps(metadata))
        (self.current / '.deploy').write_text(json.dumps(metadata))
        self.inputs = self.current, self.staging, self.backups

    def test_preserves_two_rollbacks_live_references_and_recent_uploads(self):
        old = self.staging / 'orbit-ci-9-1-000000000009-abcdef01'
        recent = self.staging / 'orbit-ci-10-1-00000000000a-abcdef02'
        unknown = self.staging / 'foreign'
        for directory in (old, recent, unknown):
            directory.mkdir()
            (directory / 'release.tgz').touch()
        for directory in (old, unknown):
            os.utime(directory / 'release.tgz', (1, 1))
            os.utime(directory, (1, 1))
        with patch.object(self.retention, 'active_paths', return_value={self.rollbacks[2]}):
            preview = self.retention.retire(*self.inputs, now=200000)
            self.assertEqual({row['kind'] for row in preview}, {'rollback-dependencies', 'expired-upload'})
            self.assertTrue(old.exists())
            self.assertTrue((self.rollbacks[1] / 'node_modules').is_dir())
            self.assertEqual(self.retention.retire(*self.inputs, now=200000, apply=True), preview)
            self.assertEqual(self.retention.retire(*self.inputs, now=200000, apply=True), [])
        self.assertFalse(old.exists())
        self.assertTrue(recent.exists() and unknown.exists())
        self.assertFalse((self.rollbacks[1] / 'node_modules').exists())
        self.assertTrue((self.rollbacks[1] / 'package-lock.json').exists())
        for run in (2,3,4):
            self.assertTrue((self.rollbacks[run] / 'node_modules').is_dir())
        self.assertEqual(len(list(self.backups.glob('*/data-config.tar'))), 4)

    def test_protects_shared_runtime_and_requires_a_verified_current_rollback(self):
        (self.current / 'node_modules').symlink_to(self.rollbacks[1] / 'node_modules', target_is_directory=True)
        with patch.object(self.retention, 'active_paths', return_value=set()):
            plan = self.retention.retire(*self.inputs)
        self.assertEqual([row['release'] for row in plan], [self.rollbacks[2].name])
        next(self.backups.glob('orbit-ci-4-*/data-config.tar.sha256')).unlink()
        self.assertEqual(self.retention.retire(*self.inputs), [])


class WalRecoveryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        self.source = base / 'input space'
        self.source.mkdir()
        self.output = base / 'review.db'
        db = sqlite3.connect(base / 'writer.db')
        try:
            db.executescript("""
                CREATE TABLE items (id INTEGER PRIMARY KEY, val BLOB);
                INSERT INTO items VALUES (1, X'00'), (2, X'10');
            """)
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('PRAGMA wal_autocheckpoint=0')
            db.executescript("""
                BEGIN;
                UPDATE items SET val=X'4243' WHERE id=1;
                DELETE FROM items WHERE id=2;
                CREATE TABLE newer_schema (id INTEGER PRIMARY KEY);
                INSERT INTO newer_schema VALUES (7);
                CREATE VIEW summary AS SELECT id, hex(val) AS val FROM items;
                COMMIT;
            """)
            for suffix in ('', '-wal', '-shm'):
                shutil.copyfile(base / ('writer.db' + suffix), self.source / ('chat.db' + suffix))
        finally:
            db.close()

    def invoke(self, *args):
        return subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('reconcile_chat_wal.py')),
                               '--data-dir', str(self.source), *args], capture_output=True, text=True)

    def source_bytes(self):
        return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in self.source.iterdir()}

    def test_export_keeps_full_wal_view_without_modifying_input(self):
        before = self.source_bytes()
        result = self.invoke('--output', str(self.output))
        self.assertEqual(result.returncode, 0, result.stderr)
        check = sqlite3.connect(self.output)
        try:
            self.assertEqual(check.execute('SELECT * FROM summary').fetchall(), [(1, '4243')])
            self.assertEqual(check.execute('SELECT * FROM newer_schema').fetchall(), [(7,)])
            self.assertEqual(check.execute('PRAGMA journal_mode').fetchone(), ('delete',))
        finally:
            check.close()
        self.assertEqual(before, self.source_bytes())
        original = self.output.read_bytes()
        self.assertNotEqual(self.invoke('--output', str(self.output)).returncode, 0)
        self.assertEqual(self.output.read_bytes(), original)

    def test_apply_and_truncated_wal_are_refused(self):
        before = self.source_bytes()
        self.assertNotEqual(self.invoke('--apply').returncode, 0)
        self.assertEqual(before, self.source_bytes())
        wal = self.source / 'chat.db-wal'
        wal.write_bytes(wal.read_bytes()[:-1])
        damaged = self.source_bytes()
        result = self.invoke('--output', str(self.output))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('truncated frame', result.stderr)
        self.assertFalse(self.output.exists())
        self.assertEqual(damaged, self.source_bytes())


class EvidenceRunner(unittest.TextTestRunner):
    def run(self, test):
        def ids(suite):
            for item in suite:
                if isinstance(item, unittest.TestSuite):
                    yield from ids(item)
                else:
                    yield item.id()

        planned = list(ids(test))
        executed = []

        class Result(unittest.TextTestResult):
            def startTest(self, case):
                executed.append(case.id())
                super().startTest(case)

        self.resultclass = Result
        result = super().run(test)
        with open(os.environ['ORBIT_PYTHON_RECEIPT'], 'x', encoding='utf-8') as output:
            json.dump(dict(planned=planned, executed=executed, skipped=len(result.skipped),
                           successful=result.wasSuccessful()), output)
        return result


if __name__ == '__main__':
    unittest.main(testRunner=EvidenceRunner if os.environ.get('ORBIT_PYTHON_RECEIPT') else None)
