import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import { enterMaintenance, exitMaintenance, maintenanceStatus } from './runtime/maintenance.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
const root = createTemporaryFixture('aical-caldav-api-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false', CALDAV_BRIDGE_ENABLED: 'true', CALDAV_BRIDGE_WRITE_ENABLED: 'false', CALDAV_BRIDGE_USER_ID: 'bridge-owner', CALDAV_BRIDGE_CALENDAR_IDS: 'bridge-owner:personal', CALDAV_BRIDGE_COLLECTION_URL: 'https://fixture.invalid/reader/calendar/', CALDAV_BRIDGE_USERNAME: 'synthetic', CALDAV_BRIDGE_PASSWORD: 'synthetic-only' });
const api = await import('./index.js'); await api.initializeServer();
const db = await import('./db.js'); const schedules = await import('./schedule-store.js'); const now = new Date().toISOString();
const tokens = ['bridge-owner', 'other'].map(id => api.signUserToken(db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: now, updated_at: now })));
schedules.getAllCalendars('bridge-owner');
test('bridge API authentication, account isolation, input and pure read preview', async () => {
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/integrations/caldav/`;
  const request = (action: string, token?: string, body = {}) => fetch(base + action, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await request('preview')).status, 401); assert.equal((await request('preview', tokens[1])).status, 403);
    assert.equal((await request('preview', tokens[0], { userId: 'other' })).status, 400);
    assert.equal((await fetch(base + 'status')).status, 401);
    assert.equal((await fetch(base + 'status', { headers: { Authorization: 'Bearer ' + tokens[1] } })).status, 403);
    const status = await fetch(base + 'status', { headers: { Authorization: 'Bearer ' + tokens[0] } });
    assert.equal(status.status, 200); const statusText = await status.text(); assert(!statusText.includes('synthetic-only')); assert(!statusText.includes('fixture.invalid'));
    assert.equal((await request('automation', tokens[0], { enabled: true, scopeVersion: 'a'.repeat(64), phoneVerified: true })).status, 403);
    assert.equal((await request('automation', tokens[0], { enabled: 'true' })).status, 400);
    const before = schedules.exportScheduleDb(); const preview = await request('preview', tokens[0]); assert.equal(preview.status, 200);
    const result = await preview.json(); assert.deepEqual(result.operations, []); assert.deepEqual(schedules.exportScheduleDb(), before); assert(!fs.existsSync(path.join(root, 'caldav-bridge')));
    assert.equal((await request('sync', tokens[0])).status, 400); assert.equal((await request('sync', tokens[0], { planToken: result.planToken })).status, 403);
    await enterMaintenance(); assert.equal((await request('preview', tokens[0])).status, 503);
  } finally {
    if (maintenanceStatus().state === 'MAINTENANCE') await exitMaintenance();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('read-only calendar and current-cycle queries do not seed or mutate stores', async () => {
  const reminders = await import('./reminder-store.js');
  const beforeSchedules = schedules.exportScheduleDb(); const beforeReminders = reminders.exportReminderDb();
  assert.deepEqual(schedules.readOwnedCalendars('never-created'), []);
  assert.deepEqual(reminders.readReminderProjectionSources('never-created'), []);
  assert.deepEqual(schedules.exportScheduleDb(), beforeSchedules); assert.deepEqual(reminders.exportReminderDb(), beforeReminders);
});

test('disabled source account stops background projection instead of appearing empty', async () => {
  const { getCaldavService } = await import('./caldav-service.js');
  db.updateUserDisabled('bridge-owner', 1);
  try { await assert.rejects(getCaldavService().service.preview(), /SOURCE_ACCOUNT_UNAVAILABLE/); }
  finally { db.updateUserDisabled('bridge-owner', 0); }
});


test('all saved reminder cycles are read without mutations, including completed history', async () => {
  const reminders = await import('./reminder-store.js');
  const task = reminders.createReminderTask({ userId: 'bridge-owner', type: 'generic', name: 'Synthetic history', config: { templateKey: 'custom', rule: { frequency: 'monthly', anchorDate: '2026-09-25', dayOfMonth: 25, interval: 1, advancePolicy: 'calendar' }, reminderOffsets: [], reminderTime: '12:00', priority: 'medium', actionGuide: '' } });
  reminders.completeReminderCycle(task.id, 'bridge-owner', task.currentCycle!.id, '2026-09-19');
  reminders.updateReminderTask(task.id, 'bridge-owner', { enabled: false });
  const before = reminders.exportReminderDb(); const schedulesBefore = schedules.exportScheduleDb();
  const rows = reminders.readReminderProjectionSources('bridge-owner').filter(row => row.task.id === task.id);
  assert.equal(rows.length, 2); assert.equal(rows.filter(row => row.current).length, 1);
  assert(rows.some(row => row.cycle?.status === 'completed' && !row.current));
  assert(rows.every(row => !row.task.enabled)); assert.deepEqual(reminders.readReminderProjectionSources('other'), []);
  assert.deepEqual(reminders.exportReminderDb(), before); assert.deepEqual(schedules.exportScheduleDb(), schedulesBefore);
});

test('a disconnected read-only preview relinquishes the bridge and request writers', { timeout: 8000 }, async t => {
  const { service, config } = (await import('./caldav-service.js')).getCaldavService();
  const { createDavTransport } = await import('./caldav-bridge.js');
  const { bridgeActive } = await import('./caldav-control.js');
  const { setTimeout: wait } = await import('node:timers/promises');
  let started!: () => void, release!: (response: Response) => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let downstream!: AbortSignal;
  const dav = createDavTransport(config, async (_url, init) => {
    downstream = init!.signal!;
    started();
    return new Promise<Response>(resolve => { release = resolve; });
  });
  t.mock.method(service, 'preview', async (signal?: AbortSignal) => {
    await dav.get('aical-' + 'a'.repeat(64) + '.ics', signal);
    throw new Error('unexpected completion');
  });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert(address && typeof address !== 'string');
  const client = new AbortController();
  // Re-enabling the owner in the earlier test invalidates the original session.
  const token = api.signUserToken(db.getUserById('bridge-owner')!);
  const request = fetch(`http://127.0.0.1:${address.port}/api/integrations/caldav/preview`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: '{}', signal: client.signal,
  }).then(response => { throw new Error('unexpected status ' + response.status); }, e => e.name);
  try {
    await Promise.race([ready, request]);
    assert.equal(bridgeActive(), true);
    client.abort();
    assert.equal(await request, 'AbortError');
    for (let i = 0; i < 100 && (bridgeActive() || maintenanceStatus().activeWriters); i++) await wait(10);
    assert.equal(downstream.aborted, true);
    assert.equal(bridgeActive(), false);
    assert.equal(maintenanceStatus().activeWriters, 0);
  } finally {
    release?.(new Response(null, { status: 404 }));
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
