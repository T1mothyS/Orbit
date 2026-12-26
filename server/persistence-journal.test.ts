import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import { digestBytes, DurabilityUnknown } from './persistence-files.js';
import { JOURNAL, WITNESS, prepareUndo, recoverUndo } from './persistence-journal.js';

// Protocol tests use deterministic byte images. persistence-boundaries.test
// exercises real databases, process termination, HTTP and the managed lease.
function fixture() {
  const root = createTemporaryFixture('orbit-undo-check-');
  const file = (name: string) => path.join(root, name);
  const bytes = (label: string) => Buffer.from('SQLite format 3\0' + label);
  const changes = ['schedule.db', 'activity.db'].map(name => ({
    file: file(name), committed: bytes('old-' + name), after: bytes('new-' + name),
  }));
  for (const change of changes) fs.writeFileSync(change.file, change.committed);
  const begin = () => prepareUndo(root, changes, 'case-01');
  const marker = file(JOURNAL), witness = file(WITNESS);
  const assertClean = () => {
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(witness), false);
  };
  return { root, marker, witness, changes, begin, assertClean };
}

test('unknown or duplicate targets are rejected before publication', () => {
  const { root, changes, assertClean } = fixture();
  for (const invalid of [[], [changes[0], changes[0]], [{ ...changes[0], file: path.join(root, 'other.db') }],
    [{ ...changes[0], file: path.join(root, 'elsewhere', 'schedule.db') }]]) {
    assert.throws(() => prepareUndo(root, invalid), /目录或清单/);
    assertClean();
  }
});

for (const phase of ['prepared', 'committed']) {
  test('v2 compatibility for single-target ' + phase, () => {
    const { root, marker, changes, assertClean } = fixture();
    const [first, second] = changes;
    fs.writeFileSync(first.file, first.after);
    const prior = phase === 'prepared' ? { before: first.committed.toString('base64'), beforeDigest: digestBytes(first.committed) } : {};
    fs.writeFileSync(marker, JSON.stringify({ version: 2, phase, operationId: 'legacy', generation: randomUUID(),
      files: { 'schedule.db': { ...prior, after: digestBytes(first.after) } } }));
    recoverUndo(root);
    assertClean();
    assert.deepEqual(fs.readFileSync(first.file), phase === 'prepared' ? first.committed : first.after);
    assert.deepEqual(fs.readFileSync(second.file), second.committed);
  });

  test('v3 restart at the safe ' + phase + ' edge without a witness', () => {
    const { root, witness, changes, begin, assertClean } = fixture();
    const staged = begin();
    if (phase === 'committed') staged.commit();
    // Either the initial witness is not yet installed or it was retired after full verification.
    fs.unlinkSync(witness);
    recoverUndo(root);
    assertClean();
    for (const item of changes) assert.deepEqual(fs.readFileSync(item.file), phase === 'prepared' ? item.committed : item.after);
  });

  test('v3 refuses missing ' + phase + ' decision and keeps the original witness', () => {
    const { root, marker, witness, begin } = fixture();
    const staged = begin();
    const before = fs.readFileSync(witness);
    if (phase === 'committed') staged.commit();
    fs.unlinkSync(marker);
    assert.throws(() => recoverUndo(root), /在途决定缺失/);
    assert.deepEqual(fs.readFileSync(witness), before);
    assert.ok(!fs.existsSync(marker));
  });

  for (const key of ['omit', 'downgrade', 'operation', 'duplicate', 'phase', 'unknown']) {
    test('v3 rejects a mutated ' + phase + ' record · ' + key, () => {
      const { root, marker, witness, begin, changes } = fixture();
      const staged = begin();
      if (phase === 'committed') staged.commit();
      const record = JSON.parse(fs.readFileSync(marker, 'utf8'));
      if (key === 'omit') delete record.files['schedule.db'];
      if (key === 'downgrade') record.version = 2;
      if (key === 'operation') record.operationId = 'case-02';
      if (key === 'unknown') record.newField = 'other';
      if (key === 'phase') record.phase = phase === 'prepared' ? 'committed' : 'prepared';
      const raw = Buffer.from((key === 'duplicate' ? '{"version":3,' : '{') + JSON.stringify(record).slice(1));
      fs.writeFileSync(marker, raw);
      assert.throws(() => recoverUndo(root), /持久化/);
      assert.ok(fs.existsSync(witness));
      assert.deepEqual(fs.readFileSync(marker), raw);
      for (const item of changes) assert.deepEqual(fs.readFileSync(item.file), phase === 'prepared' ? item.committed : item.after);
    });
  }
}

for (const target of ['decision', 'witness']) {
  test('an in-place replay of a prior valid ' + target + ' cannot replace both proofs', () => {
    const { root, marker, witness, changes, begin } = fixture();
    // Reuse authentic prepared bytes of an earlier single-file transaction.
    prepareUndo(root, changes.slice(1), 'case-01');
    const stale = fs.readFileSync(target === 'decision' ? marker : witness);
    recoverUndo(root);
    const stage = begin();
    fs.writeFileSync(changes[0].file, changes[0].after);
    fs.writeFileSync(target === 'decision' ? marker : witness, stale);
    assert.throws(() => stage.rollback(), /持久化/);
    assert.throws(() => recoverUndo(root), /持久化/);
    assert.ok(fs.existsSync(marker) && fs.existsSync(witness));
    assert.deepEqual(fs.readFileSync(changes[0].file), changes[0].after);
  });
}

for (const fault of ['prior', 'next', 'decision']) {
  test('recovery notices changes between two compensating replacements · ' + fault, () => {
    const { root, marker, witness, begin, changes } = fixture();
    const [first, second] = changes;
    begin();
    for (const change of changes) fs.writeFileSync(change.file, change.after);
    const rename = fs.renameSync;
    let hit = false;
    const foreign = Buffer.from('unrelated image');
    try {
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (to === first.file) {
          hit = true;
          if (fault === 'next') fs.writeFileSync(second.file, foreign);
          if (fault === 'prior') fs.writeFileSync(first.file, first.after);
          if (fault === 'decision') fs.writeFileSync(marker, foreign);
        }
      };
      assert.throws(() => recoverUndo(root));
    } finally { fs.renameSync = rename; }
    assert.ok(hit && fs.existsSync(marker) && fs.existsSync(witness));
    assert.deepEqual(fs.readFileSync(second.file), fault === 'next' ? foreign : second.after);
    if (fault === 'decision') assert.deepEqual(fs.readFileSync(marker), foreign);
    else if (fault === 'prior') assert.deepEqual(fs.readFileSync(first.file), first.after);
  });
}

test('a conflicting file at the next target blocks publication and retains its bytes', () => {
  const { marker, witness, begin, changes } = fixture();
  const staged = begin();
  const foreign = Buffer.from('unrelated image');
  fs.writeFileSync(changes[1].file, foreign);
  assert.throws(() => staged.commit(), DurabilityUnknown);
  assert.ok(fs.existsSync(marker) && fs.existsSync(witness));
  assert.deepEqual(fs.readFileSync(changes[1].file), foreign);
});

for (const fault of ['lost-before', 'replace-before', 'drift-after', 'clean-commit', 'clean-undo']) {
  test('the last check also covers the decision and earlier images · ' + fault, () => {
    const { root, changes, marker, witness, begin } = fixture();
    const staged = begin();
    const [first, second] = changes;
    let allWritten = false, published = false, hit = false;
    const open = fs.openSync, rename = fs.renameSync, unlink = fs.unlinkSync;
    const foreign = path.join(root, 'unrelated');
    fs.writeFileSync(foreign, 'unrelated bytes');
    try {
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (to === second.file) allWritten = true;
        if (to === marker) published = true;
      };
      fs.openSync = ((file, flags, mode) => {
        if (allWritten && file === second.file && flags === 'r' && !hit) {
          if (fault === 'lost-before' || fault === 'replace-before') {
            // Skip the read-back immediately after the second database rename.
            if (!fs.readdirSync(root).some(name => name.startsWith(JOURNAL + '.pending-'))) return open(file, flags, mode);
            hit = true;
            if (fault === 'lost-before') unlink(marker);
            else rename(foreign, marker);
          } else if (published && fault === 'drift-after') {
            hit = true;
            fs.writeFileSync(first.file, first.committed);
          }
        }
        return open(file, flags, mode);
      }) as typeof fs.openSync;
      fs.unlinkSync = file => {
        unlink(file);
        if (file === witness && fault.startsWith('clean-')) {
          hit = true;
          fs.writeFileSync(first.file, fault === 'clean-commit' ? first.committed : first.after);
        }
      };
      if (fault === 'clean-undo') {
        for (const item of changes) fs.writeFileSync(item.file, item.after);
        assert.throws(() => recoverUndo(root));
      } else if (fault === 'clean-commit') {
        staged.commit();
        assert.throws(() => staged.cleanup());
      } else assert.throws(() => staged.commit(), DurabilityUnknown);
    } finally {
      fs.openSync = open;
      fs.renameSync = rename;
      fs.unlinkSync = unlink;
    }
    assert.ok(hit);
    if (fault === 'lost-before') assert.ok(!fs.existsSync(marker) && fs.existsSync(witness));
    else if (fault === 'replace-before') assert.equal(fs.readFileSync(marker, 'utf8'), 'unrelated bytes');
    else assert.ok(fs.existsSync(marker));
    assert.throws(() => recoverUndo(root));
  });
}
