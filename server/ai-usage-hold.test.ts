import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

// Use a separate process for the managed writer. A real storage hold
// survives until restart and must not be lifted between assertions.
Object.assign(process.env, { DATA_DIR: createTemporaryFixture('orbit-usage-hold-'), NODE_ENV: 'test',
  APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false', MAINTENANCE_MODE: 'false' });
const db = await import('./db.js');
const { startManagedStorage, runWriter, canWrite, releaseRuntimeDirectory, maintenanceStatus } =
  await import('./runtime/maintenance.js');
const { beginAiUsage } = await import('./ai-usage.js');
const { assertPersistenceReady, blockPersistenceUntilRestart, DurabilityUnknown } = await import('./persistence.js');

test('a managed storage hold is still a durability error to already admitted usage writers', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  await startManagedStorage(db.initDb);
  try {
    runWriter(() => {
      const id = randomUUID(), now = new Date().toISOString();
      db.createUser({ id, email: id + '@example.invalid', password_hash: 'fixture', role: 'user', disabled: 0,
        created_at: now, updated_at: now });
      const request = { userId: id, model: 'fixture' };
      const finish = beginAiUsage(request, 'workbuddy');
      assert.equal(canWrite(), true);
      blockPersistenceUntilRestart('STORAGE_DURABILITY_UNKNOWN');
      assert.equal(maintenanceStatus().state, 'FAILED_SAFE');
      assert.equal(canWrite(), false);
      assert.throws(assertPersistenceReady, DurabilityUnknown);
      assert.throws(() => finish({ input_tokens: 15, output_tokens: 2 }), DurabilityUnknown);
      assert.throws(() => beginAiUsage(request, 'workbuddy'), DurabilityUnknown);
      assert.equal(warn.mock.callCount(), 0);
    });
  } finally { releaseRuntimeDirectory(); }
});
