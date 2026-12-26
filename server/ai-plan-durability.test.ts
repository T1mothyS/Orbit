import assert from 'node:assert/strict';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { PendingAiSchedulePlan } from './ai-chat-state.js';

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = createTemporaryFixture('orbit-confirm-unknown-');
const { DurabilityUnknown, assertPersistenceReady } = await import('./persistence.js');
const { executeAiScheduleOperations, executeAiScheduleOperationBatch } = await import('./ai-chat-state.js');
const plan: PendingAiSchedulePlan = {
  id: 'synthetic', userId: 'owner', today: '2030-01-01', intent: 'create', targetCalendarId: 'personal',
  reply: '', warnings: [], expiresAt: Date.now() + 60_000, operations: [],
};

test('an unknown durability error inside a plan action must not become an ordinary rejected item', () => {
  assert.throws(() => executeAiScheduleOperationBatch({ ...plan, operations: [{
    key: '0', type: 'create', data: {
      title: 'Synthetic',
      get reminder_minutes() { throw new DurabilityUnknown(undefined); },
    },
  }] }), DurabilityUnknown);
});

test('uncertain persistence stops the confirmation before the next item and disables writes', () => {
  let observed = 0;
  assert.throws(() => executeAiScheduleOperations({ ...plan, operations: [
    { key: '0', type: 'create', get data(): never { throw new DurabilityUnknown(undefined); } },
    { key: '1', get type() { observed++; return 'create' as const; }, data: {} },
  ] }), DurabilityUnknown);
  assert.equal(observed, 0);
  assert.throws(assertPersistenceReady, DurabilityUnknown);
});
