import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { encodeRestoreDecision, recoverSystemRestore, restoreFingerprint, restoreImagePlan, SYSTEM_RESTORE_JOURNAL } from './restore-journal.js';

const base = ['chat.db', 'schedule.db', 'reminder.db', 'activity.db', 'attachments'];
const complete = [...base, 'daily-report-media', 'caldav-bridge', '.orbit-secrets'];

function fixture(t: TestContext, targets = complete) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-restore-journal-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const operationId = randomUUID();
  const marker = path.join(root, SYSTEM_RESTORE_JOURNAL);
  function item(name: string, value: string) {
    const file = path.join(root, name);
    if (name.includes('.db')) fs.writeFileSync(file, value);
    else {
      fs.mkdirSync(file);
      fs.writeFileSync(path.join(file, 'example'), value);
    }
    return restoreFingerprint(file)!;
  }
  const entries = targets.map(target => {
    const previous = `.${target}.pre-restore-${operationId}`;
    return { target, previous, existed: true, before: item(previous, 'old-' + target), after: item(target, 'new-' + target) };
  });
  const record = { version: 2, operationId, phase: 'prepared', entries };
  const write = (value: unknown) => fs.writeFileSync(marker, JSON.stringify(value));
  const fingerprint = () => restoreFingerprint(root);
  function reject(value: unknown, reason: RegExp) {
    write(value);
    const before = fingerprint();
    assert.throws(() => recoverSystemRestore(root), reason);
    assert.equal(fingerprint(), before, 'invalid decision must leave all files untouched');
  }
  function verify(which: 'before' | 'after') {
    for (const entry of entries) assert.equal(restoreFingerprint(path.join(root, entry.target)), entry[which], entry.target);
    assert.equal(fs.existsSync(marker), false);
  }
  return { root, marker, record, entries, write, verify, reject };
}

for (const phase of ['prepared', 'committed']) {
  for (const target of ['daily-report-media', 'caldav-bridge', '.orbit-secrets']) {
    test(`restore ${phase} retains evidence for an omitted ${target}`, t => {
      const { reject, record } = fixture(t);
      reject({ ...record, phase, entries: record.entries.filter(e => e.target !== target) }, /恢复记录缺少目标/);
    });
  }
  test('restore ' + phase + ' refuses to mix previous copies from two generations', t => {
    const { reject, record } = fixture(t);
    reject({ ...record, phase, operationId: randomUUID() }, /恢复.*代次/);
  });
}

test('restore validates a staged undo copy before replacing any corresponding target', t => {
  const { root, marker, record, write, verify } = fixture(t);
  write(record);
  const cp = fs.cpSync;
  fs.cpSync = (from, to, options) => {
    cp(from, to, options);
    if (String(from).includes('.chat.db.pre-restore-')) fs.writeFileSync(to, 'short read');
  };
  try {
    assert.throws(() => recoverSystemRestore(root), /恢复.*副本.*不一致/);
    assert.equal(fs.existsSync(marker), true);
    assert.equal(fs.readFileSync(path.join(root, 'chat.db'), 'utf8'), 'new-chat.db');
  } finally { fs.cpSync = cp; }
  recoverSystemRestore(root);
  verify('before');
});

test('incomplete legacy array with a vault cannot describe a full system restore', t => {
  const { reject, entries } = fixture(t);
  reject(entries.filter(e => e.target !== 'daily-report-media'), /恢复记录缺少目标/);
});

test('old array and v2 decisions still recover all historical v1 layouts', t => {
  for (const extra of [[], ['daily-report-media'], ['caldav-bridge'], ['daily-report-media', 'caldav-bridge']]) {
    for (const legacy of [true, false]) {
      const { root, write, entries, record, verify } = fixture(t, [...base, ...extra]);
      write(legacy ? entries.map(({ target, previous, existed }) => ({ target, previous, existed })) : record);
      recoverSystemRestore(root);
      verify('before');
    }
  }
});

test('a previously published v2 committed full decision keeps all eight new targets', t => {
  const { root, record, write, verify } = fixture(t);
  write({ ...record, phase: 'committed' });
  recoverSystemRestore(root);
  verify('after');
});

test('new full decisions cover phase, generation, archive version and each of eight targets even without prior copies', t => {
  const { root, record, entries, reject, write, verify } = fixture(t);
  for (const entry of entries) {
    fs.rmSync(path.join(root, entry.previous), { recursive: true });
  }
  const after = entries.map(entry => ({ ...entry, before: null, existed: false }));
  const input = { operationId: randomUUID(), generation: record.operationId, archiveVersion: 2, entries: after, phase: 'committed' } as const;
  const valid = JSON.parse(encodeRestoreDecision(input).toString());
  assert.equal(valid.version, 3);
  for (const entry of after) {
    const shortened = after.filter(e => e !== entry);
    assert.throws(() => encodeRestoreDecision({ ...input, entries: shortened }), /缺少目标/);
    reject({ ...valid, entries: shortened }, /校验失败/);
  }
  reject({ ...valid, phase: 'prepared' }, /校验失败/);
  reject({ ...valid, archiveVersion: 1 }, /校验失败/);
  reject({ ...valid, operationId: randomUUID() }, /校验失败/);
  reject({ ...valid, checksum: null }, /校验失败/);
  reject({ ...valid, version: 2 }, /恢复代次/);
  assert.throws(() => encodeRestoreDecision({ ...input, archiveVersion: 1 }), /凭据目录/);
  write(valid);
  recoverSystemRestore(root);
  verify('after');
});

test('new journals also support a five-target v1 archive, without silently dropping its media or bridge if present', t => {
  for (const extra of [[], ['daily-report-media'], ['caldav-bridge'], ['daily-report-media', 'caldav-bridge']]) {
    const { root, record, entries, write, verify, reject } = fixture(t, [...base, ...extra]);
    const valid = JSON.parse(encodeRestoreDecision({
      operationId: randomUUID(), generation: record.operationId, archiveVersion: 1, entries, phase: 'prepared',
    }).toString());
    if (extra.length) reject({ ...valid, entries: entries.slice(0, -1) }, /校验失败/);
    write(valid);
    recoverSystemRestore(root);
    verify('before');
  }
});

test('a damaged copy after rename leaves the prepared marker and prior copies intact', t => {
  const { root, marker, record, entries, write } = fixture(t);
  write(record);
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (to === path.join(root, 'chat.db')) fs.writeFileSync(to, 'disk corruption');
  };
  try {
    assert.throws(() => recoverSystemRestore(root), /恢复完成前复核失败/);
  } finally { fs.renameSync = rename; }
  assert.equal(fs.existsSync(marker), true);
  for (const e of entries) assert.equal(restoreFingerprint(path.join(root, e.previous)), e.before);
  assert.throws(() => recoverSystemRestore(root), /全站恢复记录与 chat.db 不一致/);
});

test('v3 prepared full recovery restores prior assets and undoes new directories without prior copies', t => {
  const { root, record, entries, marker } = fixture(t);
  const prior = entries.map(entry => {
    if (base.includes(entry.target)) return entry;
    fs.rmSync(path.join(root, entry.previous), { recursive: true });
    return { ...entry, existed: false, before: null };
  });
  const input = { operationId: randomUUID(), generation: record.operationId, phase: 'prepared', archiveVersion: 2, entries: prior } as const;
  fs.writeFileSync(marker, encodeRestoreDecision(input));
  recoverSystemRestore(root);
  assert.ok(!fs.existsSync(marker));
  for (const entry of prior) assert.equal(restoreFingerprint(path.join(root, entry.target)), entry.before);
});

test('v2 refuses ambiguous or untracked optional targets, including only a staged copy', t => {
  for (const form of ['staged', 'live']) {
    const { root, record, reject } = fixture(t, base);
    const name = form === 'staged' ? '..orbit-secrets.restore-' + record.operationId : '.orbit-secrets';
    fs.mkdirSync(path.join(root, name));
    reject(record, /恢复记录缺少目标/);
  }
});

test('old arrays reject mixed generations, modern fields and contradictory prior images', t => {
  const { root, entries, reject } = fixture(t);
  const old = entries.map(({ target, previous, existed }) => ({ target, previous, existed }));
  reject(entries, /旧版全站恢复记录格式/);
  reject([{ ...old[0], existed: false }, ...old.slice(1)], /副本与原始状态矛盾/);
  reject([{ ...old[0], previous: '.chat.db.pre-restore-' + randomUUID() }, ...old.slice(1)], /副本代次不一致/);
  fs.unlinkSync(path.join(root, entries[0].previous));
  reject(old, /副本缺失/);
});

test('old array recovery handles a proven pre-switch target and verifies each replacement before cleanup', t => {
  const { root, entries, record, write, marker } = fixture(t);
  fs.renameSync(path.join(root, 'chat.db'), path.join(root, '.chat.db.restore-' + record.operationId));
  fs.renameSync(path.join(root, entries[0].previous), path.join(root, 'chat.db'));
  write(entries.map(({ target, previous, existed }) => ({ target, previous, existed })));
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (to === path.join(root, 'activity.db')) fs.writeFileSync(to, 'disk corruption');
  };
  try {
    assert.throws(() => recoverSystemRestore(root), /恢复完成前复核失败/);
  } finally { fs.renameSync = rename; }
  assert.ok(fs.existsSync(marker));
  assert.equal(restoreFingerprint(path.join(root, 'chat.db')), entries[0].before);
});

test('legacy records cannot discard the only live target while the same generation is still staged', t => {
  for (const name of ['chat.db', 'attachments', 'caldav-bridge', '.orbit-secrets']) {
    const { root, entries, record, reject } = fixture(t);
    const entry = entries.find(row => row.target === name)!;
    fs.renameSync(path.join(root, name), path.join(root, '.' + name + '.restore-' + record.operationId));
    fs.renameSync(path.join(root, entry.previous), path.join(root, name));
    const old = entries.map(({ target, previous, existed }) => ({ target, previous, existed: target === name ? false : existed }));
    reject(old, /副本与原始状态矛盾/);
    assert.equal(restoreFingerprint(path.join(root, name)), entry.before);
  }
});

test('an in-flight rollback requires the exact published decision, including after restart', t => {
  for (const action of ['missing', 'different']) {
    const { root, entries, record, marker } = fixture(t);
    const input = { operationId: randomUUID(), generation: record.operationId, archiveVersion: 2, phase: 'prepared', entries } as const;
    const prepared = encodeRestoreDecision(input);
    const other = encodeRestoreDecision({ ...input, operationId: randomUUID() });
    if (action === 'different') fs.writeFileSync(marker, other);
    assert.throws(() => recoverSystemRestore(root, prepared), /恢复记录.*不一致/);
    assert.deepEqual(fs.readFileSync(path.join(root, '.system-restore.conflict.json')), prepared);
    if (action === 'different') assert.deepEqual(fs.readFileSync(marker), other);
    else assert.equal(fs.existsSync(marker), false);
    assert.throws(() => recoverSystemRestore(root), /恢复记录冲突/);
    for (const entry of entries) {
      assert.equal(restoreFingerprint(path.join(root, entry.target)), entry.after);
      assert.equal(restoreFingerprint(path.join(root, entry.previous)), entry.before);
    }
  }
});

test('staging uses intended bytes and includes nested files, empty folders and unexpected paths', t => {
  const { root } = fixture(t);
  const image = restoreImagePlan(root);
  const empty = path.join(root, 'empty'), folder = path.join(root, 'staged');
  const nested = path.join(folder, '多级', 'second');
  const first = path.join(folder, 'first');
  fs.mkdirSync(empty);
  fs.mkdirSync(path.dirname(nested), { recursive: true });
  assert.equal(image.fingerprint(empty), restoreFingerprint(empty));
  const value = Buffer.from([0, 255, 80]);
  image.add(nested, value);
  image.add(first, '文本');
  fs.writeFileSync(nested, value);
  fs.writeFileSync(first, '文本');
  assert.equal(image.fingerprint(folder), restoreFingerprint(folder));
  assert.throws(() => image.add(nested, 'overwritten'), /暂存路径/);
  assert.throws(() => image.add(path.resolve(root, '..', 'outside'), value), /暂存路径/);
  fs.writeFileSync(nested, value.subarray(0, 1));
  assert.notEqual(image.fingerprint(folder), restoreFingerprint(folder));
  fs.writeFileSync(nested, value);
  fs.mkdirSync(path.join(folder, 'extra'));
  assert.notEqual(image.fingerprint(folder), restoreFingerprint(folder));
});
