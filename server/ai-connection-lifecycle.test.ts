import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

process.env.NODE_ENV = 'test';
const root = createTemporaryFixture('orbit-connection-');
process.env.DATA_DIR = root;
const db = await import('./db.js');
const store = await import('./ai-connection-store.js');
const vault = await import('./orbit-credential-vault.js');
const { queryOne } = await import('./database/connection.js');
const { setByokAddressResolverForTests } = await import('./ai-byok-transport.js');
const { withPersistenceTransaction } = await import('./persistence.js');
await db.initDb();
setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]);
test.after(() => setByokAddressResolverForTests(undefined));

function user() {
  const id = randomUUID(), time = new Date().toISOString();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: time, updated_at: time });
  return id;
}
const slot = 'openai_compatible';
const old = () => ({ name: 'former', baseUrl: 'https://former.example.invalid/v1',
  key: randomUUID(), version: randomUUID(), models: ['former-model'], defaultModel: 'former-model' });
const modern = () => ({ providerType: slot, name: 'current', apiKey: randomUUID(),
  baseUrl: 'https://current.example.invalid/v1', models: ['current-model'], defaultModel: 'current-model' });
const entry = (id: string, uid: string) => path.join(root, vault.credentialStoragePath('ai-conn', uid + ':' + id));
const files = () => {
  const folder = path.join(root, '.orbit-secrets');
  return fs.existsSync(folder) ? fs.readdirSync(folder).filter(name => name !== 'key').sort() : [];
};

test('an existing connection without its own current key cannot be replaced by an old slot on read', async () => {
  const uid = user(), previous = old();
  vault.saveSecret('byok-' + slot, uid, previous);
  const legacy = store.getLegacyConnection(uid, slot)!;
  assert.equal(store.connectionCredential(uid, legacy.id).version, previous.version);
  const current = await store.saveAiConnection(uid, modern(), legacy.id);
  fs.unlinkSync(entry(legacy.id, uid));
  await db.initDb();
  const rollback = store.inspectConnectionRollback();
  assert.ok(!rollback.compatible && rollback.unmatched > 0);
  const disconnected = { ...current, connected: false };
  assert.deepEqual(store.listSavedConnections(uid), [disconnected]);
  assert.deepEqual(store.getLegacyConnection(uid, slot), disconnected);
  assert.throws(() => store.connectionCredential(uid, legacy.id), /缺少凭据/);
  assert.equal(store.readConnection(uid, legacy.id).name, 'current');
  assert.deepEqual(vault.loadSecret('byok-' + slot, uid), previous);
});

test('a failed first database publication leaves no new vault entry or usable connection', async t => {
  const uid = user(), baseline = files(), rename = fs.renameSync;
  let fail = true;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (fail && to === path.join(root, 'chat.db')) {
      fail = false;
      throw new Error('synthetic storage failure');
    }
    return rename(from, to);
  });
  await assert.rejects(store.saveAiConnection(uid, modern()));
  assert.equal(fail, false);
  await db.initDb();
  assert.deepEqual(store.listSavedConnections(uid), []);
  assert.deepEqual(files(), baseline);
});

test('credential deletion cannot outlive a rejected outer database transaction', async () => {
  const uid = user();
  const current = await store.saveAiConnection(uid, modern());
  const before = store.connectionCredential(uid, current.id).version;
  assert.throws(() => withPersistenceTransaction(() => {
    store.deleteAiConnection(uid, current.id);
    throw new Error('synthetic rollback');
  }));
  await db.initDb();
  assert.deepEqual(store.listSavedConnections(uid), [current]);
  assert.equal(store.connectionCredential(uid, current.id).version, before);
});

test('a rejected logical delete leaves the identical encrypted file and default reference', async t => {
  const uid = user();
  const current = await store.saveAiConnection(uid, modern());
  const routing = { default: { connectionId: current.id, modelId: current.defaultModel }, overrides: {} };
  store.storeAiRouting(uid, routing);
  const before = fs.readFileSync(entry(current.id, uid));
  let fail = true;
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (fail && to === path.join(root, 'chat.db')) {
      fail = false;
      throw new Error('synthetic database failure');
    }
    return rename(from, to);
  });
  assert.throws(() => store.deleteAiConnection(uid, current.id));
  assert.equal(fail, false);
  await db.initDb();
  assert.deepEqual(store.storedAiRouting(uid), routing);
  assert.equal(fs.readFileSync(entry(current.id, uid)).equals(before), true);
  assert.equal(store.connectionCredential(uid, current.id).name, current.name);
});

for (const scenario of [
  'create-stage', 'create-decision', 'create-publish',
  'rotate-stage', 'rotate-decision', 'rotate-publish', 'delete-legacy', 'delete-current', 'legacy-first',
  'create-empty', 'rotate-empty', 'create-partial', 'rotate-partial',
]) {
  test('recovery after credential change interruption at ' + scenario, () => {
    const directory = createTemporaryFixture('orbit-vault-change-');
    fs.writeFileSync(path.join(directory, '.fixture'), scenario, { flag: 'wx' });
    const entry = fileURLToPath(new URL('./ai-connection-change.fixture.ts', import.meta.url));
    const vaultKey = randomUUID();
    for (const action of ['change', 'recover']) {
      const child = spawnSync(process.execPath, ['--import', 'tsx', entry, action, scenario], {
        env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: directory, TMPDIR: process.env.TMPDIR, DATA_DIR: directory,
          ORBIT_CREDENTIALS_ENCRYPTION_KEY: vaultKey, BACKUP_ENCRYPTION_KEY: randomUUID() },
        encoding: 'utf8', timeout: 60_000,
      });
      assert.equal(child.status, action === 'change' ? 86 : 0, String(child.error || '') + child.stderr + child.stdout);
      if (action === 'recover') assert.match(child.stdout, new RegExp('verified recovery ' + scenario));
    }
  });
}

test('a post-decision file replacement cannot be removed by an obsolete deletion marker', async t => {
  const uid = user(), current = await store.saveAiConnection(uid, modern());
  const live = entry(current.id, uid);
  const unlink = fs.unlinkSync;
  const fail = t.mock.method(fs, 'unlinkSync', (file: fs.PathLike) => {
    if (file === live) throw new Error('simulated disk failure');
    return unlink(file);
  });
  assert.throws(() => store.deleteAiConnection(uid, current.id), /凭据状态/);
  fail.mock.restore();
  const pending = () => queryOne<{enabled: number; vault_transition: string}>(
    'SELECT enabled,vault_transition FROM ai_connections WHERE id=? AND user_id=?', [current.id, uid])!;
  assert.equal(pending().enabled, 0);
  const original = fs.readFileSync(live);
  vault.saveSecret('ai-conn', uid + ':' + current.id, { current: { version: randomUUID(), key: randomUUID() } });
  const conflict = fs.readFileSync(live);
  await db.initDb();
  assert.throws(() => store.connectionCredential(uid, current.id), /凭据状态/);
  assert.ok(pending().vault_transition);
  assert.equal(fs.readFileSync(live).equals(conflict), true);
  fs.writeFileSync(live, original);
  assert.deepEqual(store.listSavedConnections(uid), []);
  assert.equal(fs.existsSync(live), false);
});

test('failed rotation decision restores the previous routing and encrypted generation byte for byte', async t => {
  const uid = user(), current = await store.saveAiConnection(uid, modern());
  const live = entry(current.id, uid);
  const before = fs.readFileSync(live), version = store.connectionCredential(uid, current.id).version;
  const enrolled = files();
  const rename = fs.renameSync;
  let updates = 0;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === path.join(root, 'chat.db') && ++updates === 3) throw new Error('simulated decision failure');
    return rename(from, to);
  });
  await assert.rejects(store.saveAiConnection(uid, { ...modern(), name: 'alternate' }, current.id), /未保存/);
  assert.ok(updates >= 3);
  await db.initDb();
  assert.deepEqual(files(), enrolled);
  assert.equal(fs.readFileSync(live).equals(before), true);
  assert.equal(store.connectionCredential(uid, current.id).version, version);
  assert.deepEqual(store.listSavedConnections(uid), [current]);
});

test('a legacy writer or missing credential never changes the current endpoint or revives an older generation', async () => {
  const uid = user();
  const previous = old();
  vault.saveSecret('byok-' + slot, uid, previous);
  const initial = store.getLegacyConnection(uid, slot)!;
  const changed = await store.saveAiConnection(uid, modern(), initial.id);
  const version = store.connectionCredential(uid, changed.id).version;
  vault.saveSecret('byok-' + slot, uid, old());
  await db.initDb();
  assert.deepEqual(store.getLegacyConnection(uid, slot), changed);
  assert.equal(store.connectionCredential(uid, changed.id).version, version);
  const other = user();
  assert.throws(() => store.readConnection(other, changed.id), /不存在/);
  assert.equal(store.getLegacyConnection(other, slot), undefined);
  const { saveByok, deleteByok } = await import('./ai-provider-byok.js');
  const value = await saveByok(uid, slot, { ...modern(), name: 'compatibility' });
  assert.equal(value.name, 'compatibility');
  assert.equal(store.readConnection(uid, initial.id).name, 'compatibility');
  assert.notEqual(store.connectionCredential(uid, initial.id).version, version);
  deleteByok(uid, slot);
  await db.initDb();
  assert.equal(store.getLegacyConnection(uid, slot), undefined);
  assert.equal(vault.loadSecret('byok-' + slot, uid), undefined);
});

test('migration adds the nullable marker only after saving a readable pre-migration chat image', async () => {
  const { run } = await import('./database/connection.js');
  const uid = user(), current = await store.saveAiConnection(uid, modern());
  const version = store.connectionCredential(uid, current.id).version;
  run('ALTER TABLE ai_connections DROP COLUMN vault_transition');
  const before = fs.readFileSync(path.join(root, 'chat.db'));
  await db.initDb();
  await db.initDb();
  const snapshots = fs.readdirSync(path.join(root, 'migration-backups')).filter(name => name.startsWith('ai-vault-transition-'));
  assert.equal(snapshots.length, 1);
  const image = fs.readFileSync(path.join(root, 'migration-backups', snapshots[0], 'chat.db'));
  assert.equal(image.equals(before), true);
  const { default: initSqlJs } = await import('sql.js');
  const sql = await initSqlJs();
  const prior = new sql.Database(image);
  try {
    const rows = prior.prepare(`SELECT credential_version,
      (SELECT COUNT(*) FROM pragma_table_info('ai_connections') WHERE name='vault_transition') AS marker
      FROM ai_connections WHERE user_id=?`);
    try {
      rows.bind([uid]);
      assert.equal(rows.step(), true);
      assert.deepEqual(rows.getAsObject(), { credential_version: version, marker: 0 });
      assert.equal(rows.step(), false);
    } finally { rows.free(); }
  } finally { prior.close(); }
  assert.equal(store.connectionCredential(uid, current.id).version, version);
});

test('an asynchronous connection save cannot outlive the authorizing account session', async () => {
  const uid = user();
  const { run } = await import('./database/connection.js');
  const existing = await store.saveAiConnection(uid, modern());
  const version = store.connectionCredential(uid, existing.id).version;
  for (const id of [undefined, existing.id]) {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    setByokAddressResolverForTests(async () => {
      await pending;
      return [{ address: '8.8.8.8', family: 4 }];
    });
    try {
      const write = store.saveAiConnection(uid, { ...modern(), name: 'stale request' }, id);
      run('UPDATE users SET auth_version=COALESCE(auth_version,0)+1 WHERE id=?', [uid]);
      release();
      await assert.rejects(write, (error: unknown) => error instanceof store.AiConnectionError && error.status === 403);
    } finally {
      setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]);
    }
    assert.equal(store.connectionCredential(uid, existing.id).version, version);
    assert.deepEqual(store.listSavedConnections(uid), [existing]);
  }
});

test('a pre-existing vault generation mismatch stays untouched on delete or rotate', async () => {
  const uid = user();
  const existing = await store.saveAiConnection(uid, modern());
  const live = entry(existing.id, uid);
  vault.saveSecret('ai-conn', uid + ':' + existing.id, { current: { version: randomUUID(), key: randomUUID() } });
  const other = fs.readFileSync(live);
  assert.throws(() => store.deleteAiConnection(uid, existing.id), /凭据/);
  assert.equal(fs.readFileSync(live).equals(other), true);
  await assert.rejects(store.saveAiConnection(uid, modern(), existing.id), /凭据/);
  assert.equal(fs.readFileSync(live).equals(other), true);
  assert.equal(store.listSavedConnections(uid)[0].connected, false);
});

test('an incomplete write of the owned staging file leaves the prior generation usable', async t => {
  const uid = user(), current = await store.saveAiConnection(uid, modern());
  const before = files(), version = store.connectionCredential(uid, current.id).version;
  const directory = path.join(root, '.orbit-secrets');
  const open = fs.openSync, write = fs.writeFileSync;
  let target = -1, failed = false;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    const fd = open(...args);
    if (String(args[0]).startsWith(directory + path.sep) && args[1] === 'wx') target = fd;
    return fd;
  });
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof fs.writeFileSync>) => {
    if (!failed && target >= 0 && args[0] === target && Buffer.isBuffer(args[1])) {
      failed = true;
      write(target, args[1].subarray(0, 7));
      throw new Error('simulated short write');
    }
    return write(...args);
  });
  await assert.rejects(store.saveAiConnection(uid, modern(), current.id));
  assert.equal(failed, true);
  await db.initDb();
  assert.equal(store.connectionCredential(uid, current.id).version, version);
  assert.deepEqual(files(), before);
});

test('the first replacement of a legacy-only key never exposes new metadata to an old reader without its file', async t => {
  const uid = user(), original = old();
  vault.saveSecret('byok-' + slot, uid, original);
  const legacy = store.getLegacyConnection(uid, slot)!;
  const file = entry(legacy.id, uid);
  let sawPublication = false, risk = false;
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === file) {
      sawPublication = true;
      // The previous application re-imported a stale legacy slot if the
      // versions differed and it could not read a modern file.
      const row = queryOne<{ credential_version: string }>('SELECT credential_version FROM ai_connections WHERE id=?', [legacy.id]);
      risk = row?.credential_version !== original.version && !fs.existsSync(file);
    }
    return rename(from, to);
  });
  await store.saveAiConnection(uid, modern(), legacy.id);
  assert.equal(sawPublication, true);
  assert.equal(risk, false);
  assert.equal(store.connectionCredential(uid, legacy.id).name, 'current');
});

test('a lone superseding legacy file cannot be deleted as the old version', async () => {
  const uid = user();
  vault.saveSecret('byok-' + slot, uid, old());
  const first = store.getLegacyConnection(uid, slot)!;
  const newer = old();
  vault.saveSecret('byok-' + slot, uid, newer);
  assert.equal(store.getLegacyConnection(uid, slot)?.connected, false);
  await db.initDb();
  assert.throws(() => store.deleteAiConnection(uid, first.id), /凭据/);
  assert.equal(vault.loadSecret<{ version: string }>('byok-' + slot, uid)?.version, newer.version);
  assert.equal(store.readConnection(uid, first.id).name, first.name);
});

test('legacy address normalization is identical at discovery and at use, invalid addresses stay disconnected', async () => {
  const uid = user();
  const previous = { ...old(), baseUrl: 'https://Former.EXAMPLE.invalid/v1/' };
  vault.saveSecret('byok-' + slot, uid, previous);
  const found = store.getLegacyConnection(uid, slot)!;
  assert.equal(found.baseUrl, 'https://former.example.invalid/v1');
  assert.equal(found.connected, true);
  assert.equal(store.connectionCredential(uid, found.id).version, previous.version);
  assert.equal((await store.saveAiConnection(uid, { name: 'changed' }, found.id)).name, 'changed');
  const invalid = user();
  vault.saveSecret('byok-' + slot, invalid, { ...old(), baseUrl: '' });
  assert.equal(store.getLegacyConnection(invalid, slot)?.connected, false);
  assert.equal(store.getLegacyConnection(invalid, slot)?.enabled, false);
});

test('an invalid percent encoding produces a public validation error and no new row', async () => {
  const uid = user();
  await assert.rejects(store.saveAiConnection(uid, { ...modern(), baseUrl: 'https://api.example.invalid/abc%XX' }),
    (error: unknown) => error instanceof store.AiConnectionError && error.status === 400);
  assert.deepEqual(store.listSavedConnections(uid), []);
});

test('a replaced short file is not discarded as this writer’s incomplete stage', async t => {
  const uid = user(), existing = await store.saveAiConnection(uid, modern());
  const version = store.connectionCredential(uid, existing.id).version;
  const directory = path.join(root, '.orbit-secrets');
  const open = fs.openSync, write = fs.writeFileSync;
  let fd = -1, stage = '';
  const original = path.join(root, 'held-partial');
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    const result = open(...args);
    if (String(args[0]).startsWith(directory + path.sep) && args[1] === 'wx') {
      fd = result;
      stage = String(args[0]);
    }
    return result;
  });
  const replacement = Buffer.from('other');
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof fs.writeFileSync>) => {
    if (fd >= 0 && args[0] === fd && Buffer.isBuffer(args[1])) {
      write(fd, args[1].subarray(0, 7));
      fd = -1;
      fs.renameSync(stage, original);
      write(stage, replacement);
      throw new Error('synthetic partial followed by replacement');
    }
    return write(...args);
  });
  await assert.rejects(store.saveAiConnection(uid, modern(), existing.id), /凭据状态/);
  await db.initDb();
  assert.throws(() => store.listSavedConnections(uid), /凭据状态/);
  assert.deepEqual(fs.readFileSync(stage), replacement);
  fs.renameSync(original, stage);
  assert.equal(store.connectionCredential(uid, existing.id).version, version);
  assert.equal(fs.existsSync(stage), false);
});

test('a rejected first rotation after legacy-only publication preserves the original key and address', async t => {
  const uid = user(), original = old();
  vault.saveSecret('byok-' + slot, uid, original);
  const current = store.getLegacyConnection(uid, slot)!;
  const live = entry(current.id, uid);
  const rename = fs.renameSync;
  let afterPublish = false, failed = false, previousVersion: string | undefined;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === live) afterPublish = true;
    if (afterPublish && !failed && to === path.join(root, 'chat.db')) {
      failed = true;
      const sealed = vault.loadSecret<{ previous: { version: string } }>('ai-conn', uid + ':' + current.id);
      previousVersion = sealed?.previous.version;
      throw new Error('simulated rejected first rotation');
    }
    return rename(from, to);
  });
  await assert.rejects(store.saveAiConnection(uid, modern(), current.id), /未保存/);
  assert.ok(failed);
  assert.equal(previousVersion, original.version);
  await db.initDb();
  assert.equal(fs.existsSync(live), false);
  assert.deepEqual(store.getLegacyConnection(uid, slot), current);
  assert.equal(store.connectionCredential(uid, current.id).version, original.version);
});

test('a key with percent escapes cannot become a public address through either connection format', async () => {
  const uid = user(), key = randomUUID() + '%20tail';
  const baseUrl = 'https://example.invalid/' + key;
  await assert.rejects(store.saveAiConnection(uid, { ...modern(), apiKey: key, baseUrl }),
    (error: unknown) => error instanceof store.AiConnectionError && error.status === 400 && !error.message.includes(key));
  assert.deepEqual(store.listSavedConnections(uid), []);
  vault.saveSecret('byok-' + slot, uid, { ...old(), key, baseUrl });
  const legacy = store.getLegacyConnection(uid, slot)!;
  assert.equal(legacy.enabled, false);
  assert.equal(legacy.connected, false);
  assert.equal(legacy.baseUrl, '');
  assert.ok(!JSON.stringify(store.readConnection(uid, legacy.id)).includes(key));
});

test('previously persisted addresses containing a literal key stay private and disconnected until explicitly repaired', async () => {
  const { run } = await import('./database/connection.js');
  const { byokStatus } = await import('./ai-provider-byok.js');
  for (const origin of ['modern', 'legacy']) {
    const uid = user(), key = randomUUID() + '%20tail';
    const input = { ...modern(), apiKey: key };
    const connection = origin === 'modern'
      ? await store.saveAiConnection(uid, input)
      : (() => {
          vault.saveSecret('byok-' + slot, uid, { ...old(), key });
          return store.getLegacyConnection(uid, slot)!;
        })();
    const address = input.baseUrl + '/' + key;
    if (origin === 'legacy') {
      const prior = vault.loadSecret<ReturnType<typeof old>>('byok-' + slot, uid)!;
      vault.saveSecret('byok-' + slot, uid, { ...prior, baseUrl: address });
    }
    run('UPDATE ai_connections SET base_url=? WHERE user_id=? AND id=?', [address, uid, connection.id]);
    await db.initDb();
    const [row] = store.listSavedConnections(uid);
    assert.ok(!JSON.stringify(row).includes(key));
    assert.equal(row.baseUrl, '');
    assert.equal(row.connected, false);
    assert.equal(row.enabled, false);
    if (origin === 'legacy') assert.equal(byokStatus(uid, slot).baseUrl, '');
    assert.throws(() => store.connectionCredential(uid, row.id), /凭据/);
    await assert.rejects(store.saveAiConnection(uid, { apiKey: randomUUID() }, row.id));
    await assert.rejects(store.saveAiConnection(uid, { ...modern(), baseUrl: address }, row.id));
    const replaced = await store.saveAiConnection(uid, modern(), row.id);
    assert.ok(replaced.connected && replaced.enabled);
    assert.equal(replaced.baseUrl, input.baseUrl);
    assert.equal(store.connectionCredential(uid, row.id).baseUrl, input.baseUrl);
  }
});
