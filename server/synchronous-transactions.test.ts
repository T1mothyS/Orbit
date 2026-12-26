
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-sync-transaction-');
process.env.DATA_DIR = root;
const chat = await import('./database/connection.js');
const { withPersistenceTransaction, atomicWriteFile } = await import('./persistence.js');
const { executeOnce, lookupOperation } = await import('./operation-service.js');
const { canStartWriter, canWrite } = await import('./runtime/maintenance.js');
const { writeJobs } = await import('./operations-state.js');
await chat.initDb();

const statement = 'INSERT INTO orbit_activity_events (id,user_id,kind,source_id,occurred_at,metadata) VALUES (?, ?, ?, ?, ?, ?)';
const insert = (id: string, save = true) =>
  (save ? chat.run : chat.executeWithoutSave)(statement, [id, 'fixture', 'test', 'event', '2035-12-01', '{}']);
const has = (id: string) => Boolean(chat.queryOne('SELECT id FROM orbit_activity_events WHERE id=?', [id]));
const operation = <T>(fn: () => T) => executeOnce('fixture', 'synchronous', 'once', fn);

for (const [label, transaction] of [
  ['store', chat.runTransaction], ['domain', withPersistenceTransaction], ['operation', operation],
] as const) {
  test(label + ' refuses async callbacks before executing their body', async () => {
    let entered = false;
    let returned: Promise<void> | undefined;
    const work = async () => {
      entered = true;
      insert('early-' + label, label !== 'store');
      await tick();
      insert('late-' + label);
    };
    try {
      assert.throws(() => { returned = transaction(work); }, /异步回调/);
    } finally {
      await returned;
      await tick();
    }
    assert.equal(entered, false);
    assert.ok(!has('early-' + label) && !has('late-' + label));
    if (label === 'operation') assert.equal(lookupOperation('fixture', 'synchronous', 'once').recorded, false);
  });

  test(label + ' rolls back a regular function returning a Promise and blocks its later writes', async () => {
    const first = 'prior-' + label, last = 'after-' + label;
    let later!: Promise<void>;
    const job = () => {
      insert(first, label !== 'store');
      later = tick().then(() => { insert(last); });
      return later;
    };
    try { assert.throws(() => transaction(job), /异步回调/); }
    finally { if (later) await assert.rejects(later, /异步回调/); }
    assert.ok(!has(first) && !has(last));
    await chat.initDb();
    assert.ok(!has(first) && !has(last));
    if (label === 'operation') assert.equal(lookupOperation('fixture', 'synchronous', 'once').recorded, false);
    assert.equal(fs.existsSync(path.join(root, '.persistence-undo.json')), false);
  });
}

test('normal writes in a chat transaction defer exporting sql.js until the durable decision', async () => {
  assert.equal(chat.runTransaction(() => {
    insert('direct', false);
    insert('ordinary');
    assert.ok(has('direct') && has('ordinary'));
    return 12;
  }), 12);
  await chat.initDb();
  assert.ok(has('direct') && has('ordinary'));
  assert.throws(() => chat.runTransaction(() => {
    insert('rolled', false);
    insert('later');
    throw new Error('abort batch');
  }), /abort batch/);
  await chat.initDb();
  assert.ok(!has('rolled') && !has('later'));
});

test('failed nested work cannot persist after the parent exits or poison unrelated requests', async () => {
  let continuation!: Promise<void>;
  const target = path.join(root, 'out-of-scope');
  const outside = tick().then(() => insert('outside'));
  withPersistenceTransaction(() => {
    insert('parent');
    assert.throws(() => chat.runTransaction(() => {
      insert('nested', false);
      continuation = tick().then(() => atomicWriteFile(target, Buffer.from('late')));
      return { then() { throw new Error('must not assimilate an arbitrary thenable'); } };
    }), /异步回调/);
    assert.ok(has('parent') && !has('nested'));
    insert('sibling');
  });
  await assert.rejects(continuation, /异步回调/);
  await outside;
  assert.ok(!fs.existsSync(target));
  await chat.initDb();
  assert.ok(has('outside') && has('parent') && has('sibling') && !has('nested'));
});

test('closed synchronous scopes do not allow leaked children to write after success or failure', async () => {
  let late!: Promise<void>, getter!: Promise<void>;
  assert.equal(withPersistenceTransaction(() => {
    late = tick().then(() => { withPersistenceTransaction(() => insert('escaped')); });
    return 'result';
  }), 'result');
  assert.throws(() => withPersistenceTransaction(() => ({
    get then() {
      getter = tick().then(() => { insert('getter'); });
      throw new Error('getter failed');
    },
  })), /getter failed/);
  await Promise.all([assert.rejects(late, /异步回调/), assert.rejects(getter, /异步回调/)]);
  assert.ok(!has('escaped') && !has('getter'));
  assert.equal(operation(() => 17), 17);
  assert.equal(operation(() => 23), 17);
});

test('admission checks and monitoring files observe the same transaction scope', async () => {
  let child!: Promise<void>;
  const jobs = path.join(root, 'operations', 'jobs.json');
  withPersistenceTransaction(() => {
    assert.equal(canWrite(), true);
    child = tick().then(() => {
      writeJobs({ escaped: true });
      assert.equal(canWrite(), false);
      assert.equal(canStartWriter(), false);
      assert.throws(() => lookupOperation('fixture', 'synchronous', 'late'), /异步回调/);
    });
  });
  await child;
  assert.equal(fs.existsSync(jobs), false);
  assert.ok(canStartWriter() && canWrite());
  writeJobs({ escaped: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(jobs, 'utf8')), { escaped: false });
});

test('bound or returned generator objects cannot produce an empty committed receipt', () => {
  const wrapped = (async function* () { insert('should-not-run'); yield 1; }).bind(null);
  assert.throws(() => chat.runTransaction(wrapped), /异步回调/);
  assert.throws(() => withPersistenceTransaction(() => (function* () { yield 1; })()), /异步回调/);
  assert.throws(() => executeOnce('fixture', 'synchronous', 'iterator', wrapped), /异步回调/);
  assert.equal(lookupOperation('fixture', 'synchronous', 'iterator').recorded, false);
  assert.ok(!has('should-not-run'));
});
