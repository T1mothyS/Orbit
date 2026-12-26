import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import * as account from '../../server/db.ts';
import { queryOne } from '../../server/database/connection.ts';
import { copyAssets } from './move.mjs';
import { client } from './scenario.mjs';
import { note, content, changed, now, writes } from './load-shape.mjs';

// Observe only calls on the decision, its witness, the data file and parent.
function observeLegacy(directory, events, trace) {
  const methods = ['openSync', 'closeSync', 'writeFileSync', 'fsyncSync', 'renameSync', 'unlinkSync'];
  const original = Object.fromEntries(methods.map(key => [key, fs[key]]));
  const handles = new Map();
  const label = path => {
    if (typeof path !== 'string') return handles.get(path);
    if (path === directory) return 'directory';
    if (dirname(path) !== directory) return;
    const file = basename(path).split('.pending-')[0];
    if (file === '.persistence-undo.json') return 'decision';
    if (file === '.persistence-undo.active') return 'witness';
    if (file === 'chat.db') return 'chat';
  };
  for (const key of methods) fs[key] = function (...args) {
    const name = label(args[0]);
    if (key === 'renameSync' && name) assert.equal(label(args[1]), name);
    const at = now();
    const result = original[key].apply(this, args);
    if (name && key === 'openSync') handles.set(result, name);
    else if (key === 'closeSync') handles.delete(args[0]);
    else if (name) events.push({ key, name, at, ms: now() - at, seq: trace?.write(), bytes: key === 'writeFileSync' ? args[1].length : undefined });
    return result;
  };
  return () => Object.assign(fs, original);
}

function verifyDecisions(events, count) {
  const publish = name => [
    'writeFileSync/' + name, 'fsyncSync/' + name, 'renameSync/' + name, 'fsyncSync/directory',
  ];
  const pattern = [
    ...publish('decision'), ...publish('witness'), ...publish('chat'), ...publish('decision'),
    'unlinkSync/witness', 'fsyncSync/directory', 'unlinkSync/decision', 'fsyncSync/directory',
  ];
  const actual = events.map(e => e.key + '/' + e.name);
  assert.equal(actual.length, count * pattern.length);
  for (let i = 0; i < count; ++i) assert.deepEqual(actual.slice(i * pattern.length, (i + 1) * pattern.length), pattern);
}

function runClient(input, transition) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL('./load-client.mjs', import.meta.url), [], {
      env: { NODE_ENV: 'test', TZ: 'UTC', PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
      execArgv: [], silent: true,
    });
    let raw, detail = '';
    child.stdout.resume();
    child.stderr.on('data', chunk => { detail = (detail + chunk).slice(-1800); });
    child.on('error', reject);
    child.on('message', async message => {
      try {
        if (message.phase) {
          await transition(message.phase);
          child.send(message.phase);
        } else raw = message;
      } catch (error) {
        child.kill();
        reject(error);
      }
    });
    child.on('close', (code, signal) => {
      if (code === 0 && raw) resolve(raw);
      else reject(new Error('client failed ' + (signal ?? code) + ' ' + detail.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]')));
    });
    child.send(input);
  });
}

function queryReader(engine, directory, id) {
  // The legacy reference reads an earlier four-store inode across atomic rename.
  // It does not pin WAL frames. Only the native readers pin a WAL end mark.
  const Driver = engine === 'better' ? createRequire(import.meta.url)(process.env.ORBIT_BETTER_PATH) : DatabaseSync;
  const path = join(directory, engine === 'legacy' ? 'chat.db' : 'orbit.db');
  const reader = new Driver(path, engine === 'better' ? { readonly: true } : { readOnly: true });
  reader.exec('BEGIN');
  const read = () => reader.prepare('SELECT content FROM note_items WHERE id=?').get(note(id)).content;
  assert.equal(read(), content(id));
  return () => {
    assert.equal(read(), content(id));
    reader.exec('ROLLBACK');
    reader.close();
  };
}

function track() {
  const startCpu = process.cpuUsage();
  const delays = monitorEventLoopDelay({ resolution: 10 });
  // Keep benchmark latency distinct from the snapshot and copy controls.
  // A short smoke window can be shorter than the timer resolution.
  const windows = {};
  const open = phase => {
    const loop = monitorEventLoopDelay({ resolution: 5 });
    loop.enable();
    const at = now();
    return () => {
      const ms = now() - at;
      loop.disable();
      windows[phase] = { at, ms, count: loop.count, ...(loop.count ? {
        p95: loop.percentile(95) / 1e6, p99: loop.percentile(99) / 1e6, max: loop.max / 1e6,
      } : {}) };
    };
  };
  const gc = [], stalls = [], samples = [];
  const origin = now() - performance.now();
  const collect = entries => {
    for (const entry of entries) gc.push({ at: origin + entry.startTime, ms: entry.duration, gcKind: entry.detail.kind });
  };
  const observer = new PerformanceObserver(list => collect(list.getEntries()));
  observer.observe({ entryTypes: ['gc'] });
  delays.enable();
  let previous = now();
  const sample = phase => samples.push({ phase, at: now(), ...process.memoryUsage() });
  sample('start');
  const timer = setInterval(() => {
    const t = now();
    if (t - previous > 15) stalls.push({ at: previous, ms: t - previous });
    if (t - samples.at(-1).at >= 100) sample('interval');
    previous = t;
  }, 10);
  return {
    sample, open, stop() {
      clearInterval(timer);
      delays.disable();
      collect(observer.takeRecords());
      observer.disconnect();
      sample('finished');
      return {
        gc, stalls, samples, windows, cpu: process.cpuUsage(startCpu), maxRssKiB: process.resourceUsage().maxRSS,
        loop: { count: delays.count, p95: delays.percentile(95) / 1e6, p99: delays.percentile(99) / 1e6, max: delays.max / 1e6 },
      };
    },
  };
}

async function verifyService({ api, base, payload }) {
  const { edits, size } = payload;
  const request = client(api, base);
  const byOwner = { alpha: [], beta: [] };
  for (const edit of edits) byOwner[edit.user].push(edit);
  for (const id of ['alpha', 'beta']) {
    const other = id === 'alpha' ? 'beta' : 'alpha';
    const all = account.listNoteItems(id);
    assert.ok(all.every(r => r.user_id === id));
    assert.equal(all.length, size / 2 + (id === 'alpha' ? 1 : -1));
    for (let i = 1; i < all.length; ++i) {
      const a = all[i - 1], b = all[i];
      assert.ok(a.updated_at > b.updated_at || a.updated_at === b.updated_at && a.created_at >= b.created_at);
    }
    for (const edit of byOwner[id]) {
      const row = account.getNoteItem(edit.id, id);
      assert.equal(row.content, edit.content);
      assert.equal(row.content_revision, 1);
      assert.equal(row.updated_at, edit.updated);
      assert.equal(account.getNoteItem(edit.id, other), undefined);
    }
    const sample = byOwner[id][0];
    const path = 'note-items/' + sample.id;
    await request('PATCH', path, { content: 'forbidden' }, 404, other);
    await request('PATCH', path, { expectedRevision: 0, content: 'stale' }, 409, id);
  }
  return { verified: edits.length };
}

export async function load(ctx) {
  const { task, payload, base, api, native, directory, root, maintenance } = ctx;
  assert.equal(maintenance.maintenanceStatus().state, 'NORMAL');
  assert.ok(maintenance.runtimeOwnsDirectory());
  if (task === 'load-verify') return verifyService(ctx);
  assert.equal(task, 'load-benchmark');
  const { engine, counts, schedules, timeline } = payload;
  const trace = timeline ? (await import('./load-timeline.mjs')).serverTimeline(ctx.listener, schedules) : undefined;
  const sqlite = queryOne('SELECT sqlite_version() AS version').version;
  if (native) assert.equal(sqlite, native.configuration().sqlite);
  const events = [], commits = [], checkpoints = [];
  const wal = () => fs.statSync(join(directory, 'orbit.db-wal'), { throwIfNoEntry: false })?.size ?? 0;
  const checkpoint = (phase, mode) => {
    const before = wal(), at = now();
    const receipt = native?.checkpoint(mode);
    const ms = now() - at;
    if (native) assert.ok(receipt && receipt.busy === 0 && receipt.log >= 0 && receipt.checkpointed >= 0);
    checkpoints.push({ phase, mode: native ? mode : 'not-applicable', before, after: wal(), at, ms, receipt });
    return receipt;
  };
  const auth = Object.fromEntries(['alpha', 'beta'].map(id => [id, api.signUserToken(account.getUserById(id))]));
  const measurement = track();
  const restore = native ? undefined : observeLegacy(directory, events, trace);
  native?.observeCommits((at, ms) => commits.push({ at, ms, wal: wal(), seq: trace?.write() }));
  let snapshot, control;
  const snapshotWhilePinned = () => maintenance.withExclusiveStorage(async () => {
    const first = 2 + counts.warmup + counts.solo;
    const destination = join(root, payload.snapshot);
    fs.mkdirSync(destination, { mode: 0o700 });
    const bytes = wal(), at = now();
    assert.ok(bytes > 0);
    await native.onlineSnapshot(join(destination, 'orbit.db'));
    const databaseMs = now() - at;
    copyAssets(directory, destination, 'native', true);
    snapshot = { at, ms: now() - at, databaseMs, wal: bytes };
    // A main-file-only copy must not pass for an online backup.
    const started = now();
    const partial = join(root, payload.snapshot + '-without-wal');
    const complete = join(root, payload.snapshot + '-with-wal');
    fs.copyFileSync(join(directory, 'orbit.db'), partial, fs.constants.COPYFILE_EXCL);
    // Even a read-only SQLite connection may create sidecars. Keep both controls off the audited trees.
    fs.copyFileSync(join(destination, 'orbit.db'), complete, fs.constants.COPYFILE_EXCL);
    const copyMs = now() - started;
    for (const [path, value] of [[partial, content(first)], [complete, changed(first)]]) {
      const check = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(check.prepare('SELECT content FROM note_items WHERE id=?').get(note(first)).content, value);
      } finally { check.close(); }
    }
    snapshot.mainOnlyStale = true;
    control = { at: started, ms: now() - started, copyMs };
  });
  let release, raw, metrics, held, finishSolo, finishMixed;
  try {
    raw = await runClient({ base, auth, schedules, counts, timeline }, async phase => {
      measurement.sample(phase);
      if (phase === 'warm') {
        checkpoint(phase, 'TRUNCATE');
        finishSolo = measurement.open('solo');
      } else if (phase === 'hold') {
        finishSolo();
        checkpoint(phase, 'TRUNCATE');
        const first = 2 + counts.warmup + counts.solo;
        release = queryReader(engine, directory, first);
        held = { at: now() };
        finishMixed = measurement.open('mixed');
      } else {
        assert.equal(phase, 'release');
        finishMixed();
        if (native) assert.equal(commits.length, writes(counts));
        const pinned = checkpoint('pinned', 'PASSIVE');
        if (native) assert.ok(pinned.log > pinned.checkpointed);
        if (native) await snapshotWhilePinned();
        release();
        release = undefined;
        held.ms = now() - held.at;
        const after = checkpoint(phase, 'TRUNCATE');
        if (native) assert.ok(after.log === 0 && wal() === 0);
      }
    });
    await delay(25);
  } finally {
    metrics = measurement.stop();
    native?.observeCommits(null);
    restore?.();
    trace?.stop();
    release?.();
  }
  if (native) {
    // deleteNoteItem also opens a transaction when a foreign owner sees no row.
    assert.equal(commits.length, writes(counts) + 2);
    assert.deepEqual(commits.slice(-2).map(c => c.wal), [0, 0]);
    assert.equal(native.inspect().busy, 0);
  } else verifyDecisions(events, writes(counts));
  return { ...raw, incoming: trace?.records, sqlite, metrics, held, snapshot, control, checkpoints, commits, events, leased: maintenance.runtimeOwnsDirectory() };
}
