// Process-exit checkpoints in a parent-owned throwaway directory only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = process.env.DATA_DIR;
const [action, scenario] = process.argv.slice(2);
if (process.env.NODE_ENV !== 'test' || !root ||
    path.dirname(fs.realpathSync(root)) !== fs.realpathSync(os.tmpdir()) ||
    !/^orbit-vault-change-[a-zA-Z0-9]+$/.test(path.basename(root)) ||
    !['change', 'recover'].includes(action) || !/^(create|rotate)-(stage|decision|publish|empty|partial)$|^delete-(legacy|current)$|^legacy-first$/.test(scenario) ||
    fs.readFileSync(path.join(root, '.fixture'), 'utf8') !== scenario) throw new Error('Synthetic change fixture required');

const db = await import('./db.js');
const store = await import('./ai-connection-store.js');
const vault = await import('./orbit-credential-vault.js');
const { accountCredentialPaths } = await import('./database/queries/maintenance.js');
const { queryAll } = await import('./database/connection.js');
const { setByokAddressResolverForTests } = await import('./ai-byok-transport.js');
setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]);
const user = 'synthetic-connection', slot = 'openai_compatible';
const [command, point] = scenario.split('-');
const id = store.legacyConnectionId(user, slot);
const owner = user + ':' + id;
const current = path.join(root, vault.credentialStoragePath('ai-conn', owner));
const old = path.join(root, vault.credentialStoragePath('byok-' + slot, user));
const folder = path.dirname(current);
const data = (name: string) => ({
  name, apiKey: randomUUID(), baseUrl: 'https://' + name + '.example.invalid/v1',
  models: ['synthetic-model'], defaultModel: 'synthetic-model',
});
const keys = () => fs.readdirSync(folder).filter(name => name.endsWith('.enc')).sort();
const target = { connectionId: id, modelId: 'synthetic-model' };

await db.initDb();
if (action === 'change') {
  const time = new Date().toISOString();
  db.createUser({ id: user, email: user + '@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: time, updated_at: time });
  if (command === 'delete' || command === 'legacy') {
    const { apiKey: key, ...prior } = data('legacy');
    vault.saveSecret('byok-' + slot, user, { key, ...prior, version: randomUUID() });
    assert.equal(store.getLegacyConnection(user, slot)?.name, 'legacy');
  }
  if (command === 'rotate' || command === 'delete') {
    await store.saveAiConnection(user, data('prior'), undefined, slot);
    store.storeAiRouting(user, { default: target, overrides: { home: target } });
    assert.equal(store.connectionCredential(user, id).name, 'prior');
  }
  const files = fs.existsSync(folder) ? keys().length : 0;
  if (command === 'create') assert.equal(files, 0);
  const rename = fs.renameSync, unlink = fs.unlinkSync, sync = fs.fsyncSync;
  const write = fs.writeFileSync, open = fs.openSync;
  let stageFd = -1;
  fs.openSync = (...args) => {
    const fd = open(...args);
    if (String(args[0]).startsWith(folder + path.sep) && String(args[0]).endsWith('.enc') && args[1] === 'wx') {
      if (point === 'empty') process.exit(86);
      stageFd = fd;
    }
    return fd;
  };
  fs.writeFileSync = (...args) => {
    if (point === 'partial' && args[0] === stageFd && Buffer.isBuffer(args[1])) {
      write(stageFd, args[1].subarray(0, 7));
      process.exit(86);
    }
    return write(...args);
  };
  fs.fsyncSync = fd => {
    sync(fd);
    if (point === 'stage' && fd === stageFd && keys().length > files) process.exit(86);
  };
  fs.renameSync = (from, to) => {
    if (to === current && point === 'decision') process.exit(86);
    rename(from, to);
    if (to === current && (point === 'publish' || point === 'first')) process.exit(86);
  };
  fs.unlinkSync = file => {
    unlink(file);
    if ((point === 'legacy' && file === old) || (point === 'current' && file === current)) process.exit(86);
  };
  if (command === 'delete') store.deleteAiConnection(user, id);
  else await store.saveAiConnection(user, data('next'), undefined, slot);
  assert.fail('did not reach the requested checkpoint');
} else {
  assert.deepEqual(store.inspectConnectionRollback(), { total: 1, pending: 1, unmatched: 0, compatible: false });
  const before = accountCredentialPaths(user);
  for (const name of keys()) assert.ok(before.includes('.orbit-secrets/' + name), 'every file must remain enrolled');
  const checkBackup = point === 'partial' || scenario === 'rotate-decision';
  const snapshot = async () => {
    fs.unlinkSync(path.join(root, '.fixture'));
    await (await import('./schedule-store.js')).initScheduleDb();
    await (await import('./reminder-store.js')).initReminderDb();
    await (await import('./activity-store.js')).initActivityDb();
    const { createSystemSnapshot } = await import('./backup-service.js');
    return () => createSystemSnapshot(false);
  };
  const createBackup = checkBackup && await snapshot();
  if (createBackup) {
    if (point === 'partial') {
      assert.throws(createBackup, /凭据暂存/);
      const backups = path.join(root, 'backups');
      assert.equal(fs.existsSync(backups) && fs.readdirSync(backups).some(name => name.endsWith('.aicalendar-backup')), false);
    } else {
      assert.ok(createBackup().size > 0);
    }
    assert.equal(store.inspectConnectionRollback().pending, 1);
  }
  const aborted = ['stage', 'empty', 'partial'].includes(point);
  const expected = command === 'legacy' ? 'legacy' : command === 'delete' || (command === 'create' && aborted) ? undefined
    : aborted ? 'prior' : 'next';
  for (let pass = 0; pass < 2; pass++) {
    if (pass) await db.initDb();
    assert.equal(store.getLegacyConnection(user, slot)?.name, expected);
    assert.equal(store.listSavedConnections(user).length, expected ? 1 : 0);
    if (expected) {
      assert.equal(store.connectionCredential(user, id).baseUrl, data(expected).baseUrl);
      assert.deepEqual(keys(), [path.basename(command === 'legacy' ? old : current)]);
    } else {
      assert.throws(() => store.connectionCredential(user, id), /已删除/);
      assert.deepEqual(keys(), []);
    }
    if (command === 'delete') assert.deepEqual(store.storedAiRouting(user), { default: null, overrides: {} });
    if (command === 'rotate') assert.deepEqual(store.storedAiRouting(user), { default: target, overrides: { home: target } });
    assert.deepEqual(queryAll('SELECT id FROM ai_connections WHERE vault_transition IS NOT NULL'), []);
    assert.deepEqual(store.inspectConnectionRollback(), {
      total: expected ? 1 : 0, pending: 0, unmatched: 0, compatible: true,
    });
  }
  if (createBackup) assert.ok(createBackup().size > 0);
  console.log('verified recovery ' + scenario);
}
