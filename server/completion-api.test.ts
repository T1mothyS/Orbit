import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = createTemporaryFixture('orbit-completion-api-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false' });
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const store = await import('./activity-store.js');
const reminders = await import('./reminder-store.js');
const schedules = await import('./schedule-store.js');
const now = new Date().toISOString();
const users = ['owner', 'other'].map(id => db.createUser({ id, email: `${id}@example.invalid`, password_hash: 'synthetic', role: 'user', disabled: 0, created_at: now, updated_at: now }));
const tokens = users.map(api.signUserToken);

test('completion edit accepts explicit empty optional fields, preserves omitted fields and account ownership', async () => {
  const completion = store.createCompletion({ userId: 'owner', sourceType: 'schedule', sourceId: 'synthetic-source', completedAt: now, note: 'Original', billDate: '2026-10-04', amountCents: 1234, currency: 'CNY' });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as any).port}/api/completions/${completion.id}`;
  const update = (body: object, owner = 0) => fetch(url, { method: 'PUT', headers: { Authorization: `Bearer ${tokens[owner]}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(url, { method: 'PUT' })).status, 401);
    assert.equal((await update({ note: 'Other account' }, 1)).status, 404);
    const response = await update({ note: null, billDate: null });
    assert.equal(response.status, 200);
    const saved = (await response.json()).completion;
    assert.equal(saved.note, null);
    assert.equal(saved.billDate, null);
    assert.equal(saved.amountCents, 1234);
    assert.equal((await update({ billDate: '2026-02-30', note: 'Must not save' })).status, 400);
    assert.equal(store.getCompletion(completion.id, 'owner')?.note, null);
    assert.equal((await update({ billDate: '', note: '' })).status, 200);
    assert.equal(store.getCompletion(completion.id, 'owner')?.billDate, null);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('cycle projections are owned by the cycle across completion, reopen and edits', async (t) => {
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  const request = (method: string, pathname: string, body?: object, account = 0) => fetch(base + pathname, {
    method, headers: { Authorization: `Bearer ${tokens[account]}`, 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  try {
    const date = reminders.todayInTimezone('Asia/Shanghai');
    const config = { templateKey: 'custom', rule: { frequency: 'once', anchorDate: date, advancePolicy: 'calendar' },
      reminderTime: '12:00', reminderOffsets: [0], actionGuide: '', priority: 'medium' };
    const created = await request('POST', '/api/cycle-reminders', { type: 'generic', name: 'Synthetic cycle', config });
    assert.equal(created.status, 200);
    const { task } = await created.json();
    const cycleId = task.currentCycle.id;
    const id = `reminder-cycle:${cycleId}`;
    const cycleUrl = `/api/cycle-reminders/${task.id}`;
    const scheduleUrl = `/api/schedules/${encodeURIComponent(id)}`;
    assert.equal(schedules.getSchedule(id)?.is_completed, false);
    const legacy = store.createCompletion({ userId: 'owner', sourceType: 'schedule', sourceId: id, note: 'Historical record' });
    const blocked = await Promise.all([
      request('POST', scheduleUrl + '/toggle', { completed: true }),
      request('POST', '/api/completions', { sourceType: 'schedule', sourceId: id }),
      request('POST', `/api/completions/${legacy.id}/reopen`, {}),
      request('PUT', `/api/completions/${legacy.id}`, { note: 'Updated' }),
    ]);
    assert.deepEqual(blocked.map(response => response.status), [400, 400, 400, 400]);
    for (const response of blocked) assert.match((await response.json()).error, /周期/);
    assert.equal(schedules.getSchedule(id)?.is_completed, false);
    assert.equal(store.getCompletion(legacy.id, 'owner')?.note, 'Historical record');
    assert.equal(store.getCompletion(legacy.id, 'owner')?.reopenedAt, null);

    assert.equal((await request('PATCH', cycleUrl, { name: 'Renamed cycle' }, 1)).status, 404);
    assert.equal((await request('PATCH', cycleUrl, { name: 'Renamed cycle' })).status, 200);
    assert.equal(schedules.getSchedule(id)?.title, 'Renamed cycle');
    const rename = fs.renameSync;
    let failed = false;
    const injection = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (!failed && String(to) === path.join(root, 'schedule.db')) {
        failed = true;
        throw new Error('synthetic schedule write failure');
      }
      rename(from, to);
    });
    try {
      const rejected = await request('PATCH', cycleUrl, { name: 'Interrupted update' });
      assert.equal(rejected.status, 400);
      assert.equal(failed, true);
      assert.equal(reminders.getReminderTask(task.id, 'owner')?.name, 'Renamed cycle');
      assert.equal(schedules.getSchedule(id)?.title, 'Renamed cycle');
      assert.equal(fs.existsSync(path.join(root, '.persistence-undo.json')), false);
    } finally {
      injection.mock.restore();
    }
    const completed = await request('POST', cycleUrl + '/complete', { cycleId, completedDate: date });
    assert.equal(completed.status, 200);
    const { completion } = await completed.json();
    assert.equal(completion.sourceType, 'reminder');
    assert.equal(schedules.getSchedule(id)?.is_completed, true);
    assert.equal((await request('POST', scheduleUrl + '/toggle', { completed: false })).status, 400);
    assert.equal((await request('POST', `/api/completions/${completion.id}/reopen`, {})).status, 200);
    assert.equal(schedules.getSchedule(id)?.is_completed, false);
    assert.equal((await request('DELETE', cycleUrl)).status, 200);
    assert.equal(schedules.getSchedule(id), null);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
