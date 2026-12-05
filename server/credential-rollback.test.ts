import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-rollback-compat-'));
process.env.DATA_DIR = directory;
const db = await import('./db.js');
const { queryOne, run } = await import('./database/connection.js');
const { isSealedWorkBuddyKey, sealWorkBuddyKey } = await import('./database/queries/credentials.js');
const { getAiSelection } = await import('./orbit-store.js');
await db.initDb();
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));

test('rollback bridge preserves legacy writes and reads migrated credentials without modifying stored selections', () => {
  const owner = 'synthetic-rollback-owner';
  const stamp = new Date().toISOString();
  db.createUser({ id: owner, email: 'rollback@example.invalid', password_hash: 'synthetic', role: 'admin', disabled: 0, created_at: stamp, updated_at: stamp });
  const credential = { id: 'synthetic-credential', user_id: owner, api_key: 'synthetic-old', base_url: null, created_at: stamp, updated_at: stamp };
  const stored = () => queryOne<{ api_key: string }>('SELECT api_key FROM user_api_keys WHERE user_id=?', [owner])!.api_key;
  db.upsertUserApiKey(credential);
  assert.equal(stored(), 'synthetic-old');
  run('UPDATE user_api_keys SET api_key=? WHERE user_id=?', [sealWorkBuddyKey(owner, 'synthetic-new'), owner]);
  assert.equal(db.getUserApiKey(owner)?.api_key, 'synthetic-new');
  assert.equal(db.getAdminSharedApiKey()?.api_key, 'synthetic-new');
  db.upsertUserApiKey({ ...credential, api_key: 'synthetic-updated' });
  assert.ok(isSealedWorkBuddyKey(stored()));
  assert.equal(db.getUserApiKey(owner)?.api_key, 'synthetic-updated');
  const selection = JSON.stringify({ provider: 'gemini', models: { workbuddy: 'synthetic-model', gemini: 'synthetic-gemini' } });
  run('INSERT INTO orbit_preferences (user_id,ai_selection) VALUES (?,?)', [owner, selection]);
  assert.equal(getAiSelection(owner), null);
  assert.equal(queryOne<{ ai_selection: string }>('SELECT ai_selection FROM orbit_preferences WHERE user_id=?',[owner])!.ai_selection, selection);
  run('UPDATE orbit_preferences SET ai_selection=? WHERE user_id=?', [selection.replace('"provider":"gemini"', '"provider":"workbuddy"'), owner]);
  assert.deepEqual(getAiSelection(owner), { provider: 'workbuddy', models: { workbuddy: 'synthetic-model' } });
});
