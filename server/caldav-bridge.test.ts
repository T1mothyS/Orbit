import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { withBridgeWork, withBridgeSnapshot, bridgeActive } from './caldav-control.js';
import { enterMaintenance, exitMaintenance, maintenanceStatus } from './runtime/maintenance.js';
import { bridgeConfig, createCaldavBridge, createDavTransport, type BridgeConfig, type DavTransport, type SourceSnapshot } from './caldav-bridge.js';
import { digest, icalHash, projectEvent } from './caldav-projection.js';
import type { Schedule } from './schedule-store.js';
process.env.DATA_DIR = createTemporaryFixture('aical-caldav-bridge-data-');
const config: BridgeConfig = { userId: 'owner', calendarIds: ['owner:personal'], collectionUrl: 'https://caldav.example.invalid/poc-reader/poc/', username: 'synthetic', password: 'synthetic-only', timezone: 'Asia/Shanghai', alarms: false, writeEnabled: true, includeCompleted: false };
function event(overrides: Partial<Schedule> = {}): Schedule {
  return { id: 'one', user_id: 'owner', calendar_id: 'owner:personal', type: 'event', title: '会议 📅', start_time: '2026-09-20T14:00:00', end_time: '2026-09-20T15:00:00', all_day: false, category: 'work', priority: 'medium', is_completed: false, is_repeated: false, is_high_risk: false, reminders: [], created_at: '2026-09-18T00:00:00Z', updated_at: '2026-09-18T01:00:00Z', ...overrides };
}
function fixture() {
  const file = path.join(createTemporaryFixture('aical-caldav-unit-'), 'state.json');
  const source: SourceSnapshot = { complete: true, calendars: ['owner:personal'], schedules: [event()] };
  const remote = new Map<string, { etag: string; hash: string; ical?: string }>(); let sequence = 0;
  const calls: string[] = [];
  const transport: DavTransport = {
    async get(key) { calls.push('GET'); return remote.get(key) || null; },
    async put(key, ical, tag) { calls.push('PUT'); assert.equal(remote.get(key)?.etag || null, tag); remote.set(key, { etag: `"${++sequence}"`, hash: icalHash(ical), ical }); },
    async delete(key, tag) { calls.push('DELETE'); assert.equal(remote.get(key)?.etag, tag); remote.delete(key); },
  };
  return { source, remote, calls, file, transport, bridge: createCaldavBridge(config, file, () => source, transport) };
}
async function apply(bridge: ReturnType<typeof createCaldavBridge>) { return bridge.sync((await bridge.preview()).planToken); }

test('CalDAV projection: stable UID, UTC, cross-day, all-day, recurrence and UTF-8 folding', () => {
  const a = projectEvent(event({ notes: '多行; , \\ \n' + '中文📅'.repeat(50), is_repeated: true, repeat_rule: 'weekly' }), config);
  assert.match(a.ical, /DTSTART:20260920T060000Z/); assert.match(a.ical, /RRULE:FREQ=WEEKLY/);
  assert(a.ical.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  assert.equal(projectEvent(event({ title: 'new' }), config).key, a.key);
  assert.notEqual(projectEvent(event({ user_id: 'other' }), config).key, a.key);
  assert.match(projectEvent(event({ all_day: true, start_time: '2026-09-20T00:00:00', end_time: undefined }), config).ical, /DTEND;VALUE=DATE:20260921/);
  assert.match(projectEvent(event({ start_time: '2026-09-20T23:30:00+08:00', end_time: '2026-09-21T00:30:00+08:00' }), config).ical, /DTEND:20260920T163000Z/);
  assert.match(projectEvent(event({ end_time: undefined }), config).ical, /DTEND:20260920T070000Z/);
  assert.equal(projectEvent(event({ start_time: '2026-09-20T06:00:00Z' }), config).hash, projectEvent(event(), config).hash);
});
test('unsupported semantics fail explicitly; alarm mapping is opt-in', () => {
  for (const overrides of [{ is_repeated: true, repeat_rule: 'monthly' }, { start_time: '2026-02-30T10:00:00' }, { all_day: true }, { repeat_rule: 'RRULE:FREQ=DAILY' }]) assert.throws(() => projectEvent(event(overrides), config));
  assert.throws(() => projectEvent(event(), { ...config, timezone: 'America/New_York' }));
  assert.doesNotMatch(projectEvent(event({ reminders: ['10'] }), config).ical, /VALARM/);
  assert.match(projectEvent(event({ reminders: ['10'] }), { ...config, alarms: true }).ical, /TRIGGER:-PT10M/);
  for (const reminders of [['bad'], ['5', '10']]) assert.throws(() => projectEvent(event({ reminders }), { ...config, alarms: true }));
});
test('preview has no mutations; sync is idempotent and removes only ledger-owned objects', async () => {
  const f = fixture(); const p = await f.bridge.preview(); assert(!fs.existsSync(f.file)); assert.deepEqual(f.calls, ['GET']);
  await f.bridge.sync(p.planToken); await apply(f.bridge); assert.equal(f.calls.filter(c => c === 'PUT').length, 1);
  f.remote.set('seed.ics', { etag: '"seed"', hash: 'seed' }); f.source.schedules[0].title = 'changed'; await apply(f.bridge);
  f.source.schedules = []; await apply(f.bridge); assert.equal(f.remote.size, 1); assert(f.remote.has('seed.ics'));
});
test('completed source events are excluded and existing projections are retired', async () => {
  const f = fixture(); await apply(f.bridge); assert.equal(f.remote.size, 1);
  f.source.schedules[0].is_completed = true;
  const preview = await f.bridge.preview();
  assert.equal(preview.excluded, 1); assert.equal(preview.operations[0].action, 'delete');
  await f.bridge.sync(preview.planToken); assert.equal(f.remote.size, 0);
});
test('source gaps, unsupported events and stale preview cannot delete', async () => {
  const f = fixture(); await apply(f.bridge); f.source.calendars = []; await assert.rejects(f.bridge.preview(), /SOURCE_SNAPSHOT_INCOMPLETE/);
  f.source.calendars = config.calendarIds; f.source.schedules[0].is_repeated = true; f.source.schedules[0].repeat_rule = 'monthly';
  const held = await f.bridge.preview(); assert.equal(held.complete, false); assert.equal(held.operations[0].action, 'held');
  await f.bridge.sync(held.planToken); assert.equal(f.remote.size, 1);
  await assert.rejects(f.bridge.sync(''), /PREVIEW_CHANGED/);
  f.source.schedules = [event()]; const p = await f.bridge.preview(); f.source.schedules[0].title = 'changed';
  await assert.rejects(f.bridge.sync(p.planToken), /PREVIEW_CHANGED/); assert(!f.calls.includes('DELETE'));
});
test('network read/write failure prevents delete phase and preserves state', async () => {
  const f = fixture(); await apply(f.bridge); f.source.schedules = [event({ id: 'two' })];
  const get = f.transport.get; f.transport.get = async () => { throw new Error('synthetic outage'); };
  await assert.rejects(f.bridge.preview()); f.transport.get = get; const p = await f.bridge.preview();
  f.transport.put = async () => { throw new Error('synthetic write outage'); };
  await assert.rejects(f.bridge.sync(p.planToken)); assert(!f.calls.includes('DELETE')); assert.equal(f.remote.size, 1); assert(fs.existsSync(f.file));
});
test('ambiguous successful PUT recovers after restart without duplication', async () => {
  const f = fixture(); const put = f.transport.put; f.transport.put = async (...args) => { await put(...args); throw new Error('response lost'); };
  await assert.rejects(apply(f.bridge)); f.transport.put = put;
  const restarted = createCaldavBridge(config, f.file, () => f.source, f.transport);
  assert.equal((await restarted.preview()).operations[0].action, 'recover'); await apply(restarted);
  assert.equal(f.calls.filter(c => c === 'PUT').length, 1); assert.equal((await restarted.preview()).operations[0].action, 'unchanged');
});
test('external edits, absent/corrupt ledger and scope change fail closed', async () => {
  const f = fixture(); await apply(f.bridge); f.remote.values().next().value!.etag = '"external"'; await assert.rejects(f.bridge.preview(), /REMOTE_CHANGED/);
  await assert.rejects(createCaldavBridge(config, f.file + '.new', () => f.source, f.transport).preview(), /UNMANAGED_RESOURCE_COLLISION/);
  await assert.rejects(createCaldavBridge({ ...config, collectionUrl: 'https://example.invalid/other/' }, f.file, () => f.source, f.transport).preview(), /BRIDGE_STATE_INVALID/);
  fs.writeFileSync(f.file, '{broken'); await assert.rejects(f.bridge.preview(), /BRIDGE_STATE_INVALID/);
});
test('lock blocks other writers; disabled sync creates no state', async () => {
  const f = fixture(); fs.writeFileSync(f.file + '.lock', 'synthetic'); await assert.rejects(f.bridge.sync('invalid'), /BRIDGE_LOCKED/);
  await assert.rejects(createCaldavBridge({ ...config, writeEnabled: false }, f.file + '.off', () => f.source, f.transport).sync('invalid'), /BRIDGE_WRITES_DISABLED/);
  assert(!fs.existsSync(f.file + '.off'));
});
test('unsafe configuration URLs and sensitive transport errors are rejected', async () => {
  assert.equal(bridgeConfig({}), null);
  const env = { CALDAV_BRIDGE_ENABLED: 'true', CALDAV_BRIDGE_USER_ID: 'owner', CALDAV_BRIDGE_CALENDAR_IDS: 'owner:personal', CALDAV_BRIDGE_USERNAME: 'writer', CALDAV_BRIDGE_PASSWORD: 'not-real' };
  for (const url of ['http://localhost/c/', 'https://name:secret@example.invalid/c/', 'https://example.invalid/', 'https://example.invalid/c/?secret=foo']) assert.throws(() => bridgeConfig({ ...env, CALDAV_BRIDGE_COLLECTION_URL: url }));
  const transport = createDavTransport(config, (async (_url, init) => { assert.equal(init?.redirect, 'error'); assert(init?.signal); throw new Error('secret-upstream-body'); }) as typeof fetch);
  await assert.rejects(transport.get(projectEvent(event(), config).key), error => String(error).includes('CALDAV_NETWORK_ERROR') && !String(error).includes('secret-upstream-body'));
});

test('bridge defaults to all calendars when scope is not explicitly configured', () => {
  const env = { CALDAV_BRIDGE_ENABLED: 'true', CALDAV_BRIDGE_USER_ID: 'owner', CALDAV_BRIDGE_CALENDAR_IDS: 'owner:personal', CALDAV_BRIDGE_COLLECTION_URL: 'https://example.invalid/calendar/', CALDAV_BRIDGE_USERNAME: 'writer', CALDAV_BRIDGE_PASSWORD: 'not-real' };
  assert.equal(bridgeConfig(env)?.scope, 'all');
});

test('failed pending update can change again before retry without losing ownership', async () => {
  const f = fixture(); await apply(f.bridge); const put = f.transport.put;
  f.source.schedules[0].title = 'first revision'; f.transport.put = async () => { throw new Error('before send'); };
  await assert.rejects(apply(f.bridge)); f.source.schedules[0].title = 'second revision'; f.transport.put = put;
  await apply(f.bridge); assert.equal((await f.bridge.preview()).operations[0].action, 'unchanged');
});

test('source exceptions and crossed account snapshots cause no remote access', async () => {
  const f = fixture();
  await assert.rejects(createCaldavBridge(config, f.file, () => { throw new Error('read failed'); }, f.transport).preview());
  f.source.schedules[0].user_id = 'other'; await assert.rejects(f.bridge.preview(), /SOURCE_SNAPSHOT_INCOMPLETE/);
  assert.equal(f.calls.length, 0);
});

test('pilot limit includes retiring resources before any remote mutation', async () => {
  const f = fixture(); await apply(f.bridge); const before = fs.readFileSync(f.file, 'utf8'); f.calls.length = 0;
  f.source.schedules = Array.from({ length: 500 }, (_, index) => event({ id: `replacement-${index}` }));
  await assert.rejects(f.bridge.preview(), /PILOT_LIMIT_EXCEEDED/);
  assert.equal(f.calls.length, 0); assert.equal(fs.readFileSync(f.file, 'utf8'), before);
});

test('all scope projects scheduled todos, hidden/new calendars and authoritative cycles without source mutations', async () => {
  const f = fixture(); f.source.cycles = []; f.source.calendars.push('hidden');
  f.source.schedules.push(event({ id: 'todo', type: 'todo', calendar_id: 'hidden' }), event({ id: 'unscheduled', type: 'todo', is_unscheduled: true }), event({ id: 'done', is_completed: true }), event({ id: 'reminder-cycle:cycle', type: 'todo' }));
  f.source.cycles.push({ task: { id: 'task', userId: 'owner', type: 'sim', name: '合成保号', enabled: true, timezone: 'Asia/Shanghai', config: {} as any, createdAt: '2026-09-18T00:00:00Z', updatedAt: '2026-09-18T00:00:00Z' }, cycle: { id: 'cycle', taskId: 'task', cycleKey: 'test', periodStart: '2026-09-01', dueDate: '2026-09-20', status: 'expired', completedAt: null, completedNote: null, createdAt: '2026-09-18T00:00:00Z', updatedAt: '2026-09-18T00:00:00Z' } });
  const before = JSON.stringify(f.source); const bridge = createCaldavBridge({ ...config, scope: 'all' }, f.file, () => f.source, f.transport);
  const plan = await bridge.preview(); assert.deepEqual(plan.counts, { event: 1, todo: 1, cycle: 1 });
  await bridge.sync(plan.planToken); assert.equal(JSON.stringify(f.source), before); assert.equal(f.remote.size, 3);
  assert([...f.remote.values()].some(r => r.ical?.includes('SUMMARY:待办：')));
  const cycle = [...f.remote.values()].find(r => r.ical?.includes('SUMMARY:周期事务：'))!;
  assert.match(cycle.ical!, /DTSTART;VALUE=DATE:20260920/); assert.doesNotMatch(cycle.ical!, /RRULE/);
  const todoKey = projectEvent(f.source.schedules[1], config).key;
  f.source.schedules[1].title = '更新'; await apply(bridge); assert(f.remote.has(todoKey));
  f.source.schedules[1].is_completed = true; f.source.cycles[0].task.enabled = false; await apply(bridge); assert.equal(f.remote.size, 2);
  f.source.schedules[1].is_completed = false; f.source.cycles[0].task.enabled = true;
  f.source.cycles[0].current = false;
  f.source.cycles.push({ ...f.source.cycles[0], current: true, cycle: { ...f.source.cycles[0].cycle!, id: 'next', dueDate: '2026-10-20' } });
  f.source.calendars.push('new'); f.source.schedules.push(event({ id: 'new-event', calendar_id: 'new' }));
  await apply(bridge); assert.equal(f.remote.size, 5); assert(f.remote.has(todoKey));
});

test('all scope keeps overdue unfinished events eligible', async () => {
  const f = fixture(); f.source.cycles = [];
  f.source.schedules = [event({ id: 'overdue', start_time: '2026-01-01T09:00:00', end_time: '2026-01-01T10:00:00' })];
  const bridge = createCaldavBridge({ ...config, scope: 'all' }, f.file, () => f.source, f.transport);
  const plan = await bridge.preview();
  assert.equal(plan.counts?.event, 1);
  assert.equal(plan.exclusions?.completed, undefined);
});

test('quarantined conversion preserves old resource while unrelated changes proceed', async () => {
  const f = fixture(); await apply(f.bridge); const old = [...f.remote.values()][0];
  f.source.schedules[0].is_repeated = true; f.source.schedules[0].repeat_rule = 'monthly';
  f.source.schedules.push(event({ id: 'valid-new' }));
  const plan = await f.bridge.preview(); assert.equal(plan.complete, false); assert.equal(plan.operations.filter(o => o.action === 'held').length, 1);
  await f.bridge.sync(plan.planToken); assert.equal(f.remote.size, 2); assert.equal([...f.remote.values()][0], old);
});

test('v1 migration backs up remote content before preserving UID and adopting all scope', async () => {
  const f = fixture(); await apply(f.bridge); const ledger = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  ledger.version = 1; ledger.binding = digest(JSON.stringify([config.userId, config.calendarIds, config.collectionUrl])); fs.writeFileSync(f.file, JSON.stringify(ledger));
  f.source.cycles = []; const bridge = createCaldavBridge({ ...config, scope: 'all' }, f.file, () => f.source, f.transport);
  const keys = [...f.remote.keys()]; const plan = await bridge.preview(); assert.equal(plan.migrationRequired, true);
  assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8')).version, 1);
  await bridge.sync(plan.planToken); assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8')).version, 2); assert.deepEqual([...f.remote.keys()], keys);
  const backupName = fs.readdirSync(path.dirname(f.file)).find(name => name.startsWith('migration-'))!;
  const backup = JSON.parse(fs.readFileSync(path.join(path.dirname(f.file), backupName), 'utf8'));
  assert.equal(backup.ledger.version, 1); assert.match(backup.resources[keys[0]].ical, /BEGIN:VEVENT/);
});

test('missing cycle snapshot blocks access and bulk deletions are flagged', async () => {
  const f = fixture(); const bridge = createCaldavBridge({ ...config, scope: 'all' }, f.file, () => f.source, f.transport);
  await assert.rejects(bridge.preview(), /SOURCE_SNAPSHOT_INCOMPLETE/); assert.equal(f.calls.length, 0);
  f.source.cycles = []; f.source.schedules = Array.from({ length: 10 }, (_, i) => event({ id: String(i) }));
  await apply(bridge); f.source.schedules = []; assert.equal((await bridge.preview()).requiresDeleteConfirmation, true);
});


test('completed events and todos retain UID, suppress alarms and reopen in place', async () => {
  const f = fixture(); f.source.cycles = [];
  f.source.schedules = [event({ reminders: ['10'] }), event({ id: 'todo', type: 'todo', reminders: ['10'], is_repeated: true, repeat_rule: 'weekly' })];
  const bridge = createCaldavBridge({ ...config, scope: 'all', includeCompleted: true, alarms: true }, f.file, () => f.source, f.transport);
  await apply(bridge); const keys = [...f.remote.keys()];
  f.source.schedules.forEach(row => row.is_completed = true);
  const plan = await bridge.preview(); assert(plan.operations.every(op => op.action === 'update')); assert.equal(plan.breakdown?.completed, 2);
  await bridge.sync(plan.planToken); assert.deepEqual([...f.remote.keys()], keys);
  for (const remote of f.remote.values()) { assert.match(remote.ical!, /SUMMARY:【已完成】/); assert.doesNotMatch(remote.ical!, /VALARM|STATUS:COMPLETED/); }
  f.source.schedules.forEach(row => row.is_completed = false); await apply(bridge);
  assert.deepEqual([...f.remote.keys()], keys);
  for (const remote of f.remote.values()) { assert.doesNotMatch(remote.ical!, /已完成/); assert.match(remote.ical!, /VALARM/); }
  const compatibility = createCaldavBridge({ ...config, scope: 'all' }, f.file, () => f.source, f.transport);
  assert.notEqual(bridge.scopeVersion, compatibility.scopeVersion);
  await assert.rejects(compatibility.sync(plan.planToken), /PREVIEW_CHANGED/);
});

function cycleSource(id: string, status: 'pending' | 'completed' | 'cancelled' = 'pending', current = true, enabled = true): NonNullable<SourceSnapshot['cycles']>[number] {
  return { task: { id: 'task', userId: 'owner', type: 'sim', name: 'Synthetic cycle', enabled, timezone: 'Asia/Shanghai', config: {} as any, createdAt: '2026-09-18T00:00:00Z', updatedAt: '2026-09-18T00:00:00Z' },
    cycle: { id, taskId: 'task', cycleKey: id, periodStart: '2026-09-01', dueDate: '2026-09-20', status, completedAt: status === 'completed' ? '2026-09-19T00:00:00Z' : null, completedNote: null, createdAt: '2026-09-18T00:00:00Z', updatedAt: '2026-09-18T00:00:00Z' }, current };
}

test('cycle history, cancelled and disabled instances are mapped once and survive progression', async () => {
  const f = fixture(); f.source.schedules = [event({ id: 'reminder-cycle:old' }), event({ id: 'reminder-cycle:current' })];
  f.source.cycles = [cycleSource('old', 'completed', false, false), cycleSource('current', 'cancelled', true, false)];
  const bridge = createCaldavBridge({ ...config, scope: 'all', includeCompleted: true, alarms: true }, f.file, () => f.source, f.transport);
  const before = JSON.stringify(f.source); const plan = await bridge.preview();
  assert.equal(plan.exclusions?.derived_cycle, undefined); assert.equal(plan.breakdown?.merged_copy, 2);
  assert.equal(plan.breakdown?.historical_cycle, 1); assert.equal(plan.breakdown?.disabled_cycle, 2); assert.equal(plan.breakdown?.cancelled_cycle, 1);
  assert.deepEqual(plan.sourceMappings?.map(m => m.derivedSourceIds), [['reminder-cycle:old'], ['reminder-cycle:current']]);
  await bridge.sync(plan.planToken); assert.equal(JSON.stringify(f.source), before); const keys = [...f.remote.keys()];
  for (const value of f.remote.values()) { assert.match(value.ical!, /已停用/); assert.doesNotMatch(value.ical!, /VALARM|RRULE/); }
  assert([...f.remote.values()].some(v => v.ical!.includes('已取消')));
  f.source.cycles[1].current = false; f.source.cycles.push(cycleSource('next'));
  await apply(bridge); assert.equal(f.remote.size, 3); keys.forEach(k => assert(f.remote.has(k)));
  assert((await bridge.preview()).operations.every(op => op.action === 'unchanged'));
  f.source.cycles = []; f.calls.length = 0;
  await assert.rejects(bridge.preview(), /ORPHANED_CYCLE_COPY/); assert.deepEqual(f.calls, []); assert.equal(f.remote.size, 3);
  f.source.cycles = [cycleSource('old')]; f.source.cycles[0].task.userId = 'other';
  await assert.rejects(bridge.preview(), /SOURCE_SNAPSHOT_INCOMPLETE/); assert.deepEqual(f.calls, []);
});

test('500 candidates allowed, 501 blocked without truncation or remote access', async () => {
  const f = fixture(); f.source.cycles = [];
  f.source.schedules = Array.from({ length: 500 }, (_, i) => event({ id: String(i), is_completed: true }));
  const bridge = createCaldavBridge({ ...config, scope: 'all', includeCompleted: true }, f.file, () => f.source, f.transport);
  assert.equal((await bridge.preview()).operations.length, 500);
  f.source.schedules.push(event({ id: '501' })); f.calls.length = 0;
  await assert.rejects(bridge.preview(), /PILOT_LIMIT_EXCEEDED/); assert.deepEqual(f.calls, []);
});

function observe(work: Promise<unknown>) {
  let state = 'waiting';
  const done = work.then(() => { state = 'success'; }, error => { state = error.code || error.message; });
  return { current: () => state, done };
}

for (const method of ['GET', 'PUT', 'DELETE']) {
  test(`CalDAV ${method} stops waiting even if fetch ignores abort and discards late bodies`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const key = projectEvent(event(), config).key;
    let signal!: AbortSignal, finish!: (response: Response) => void, cancelled = 0;
    const dav = createDavTransport(config, async (_url, init) => {
      assert.equal(init?.method, method);
      assert.equal(init?.redirect, 'error');
      signal = init!.signal!;
      if (method !== 'GET') assert.equal(new Headers(init!.headers).get('if-match'), '"tag"');
      return new Promise<Response>(resolve => { finish = resolve; });
    });
    const work = observe(method === 'GET' ? dav.get(key) : method === 'PUT' ? dav.put(key, 'fixture', '"tag"') : dav.delete(key, '"tag"'));
    await nextTurn();
    t.mock.timers.tick(14_999); await nextTurn();
    assert.equal(signal.aborted, false);
    assert.equal(work.current(), 'waiting');
    t.mock.timers.tick(1); await nextTurn();
    const atLimit = work.current(), aborted = signal.aborted;
    finish(new Response(new ReadableStream({ cancel() { cancelled++; } }), { status: 401 }));
    await nextTurn();
    assert.equal(atLimit, 'CALDAV_NETWORK_ERROR');
    assert.equal(aborted, true);
    assert.equal(work.current(), atLimit);
    assert.equal(cancelled, 1);
  });
}

test('CalDAV body shares the initial GET deadline and a hung cancel cannot retain the reader', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish!: (r: Response) => void, cancelled = 0;
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(Buffer.from('BEGIN:VCALENDAR')); },
    cancel() { cancelled++; return new Promise(() => {}); },
  });
  const dav = createDavTransport(config, async () => new Promise<Response>(resolve => { finish = resolve; }));
  const work = observe(dav.get(projectEvent(event(), config).key));
  await nextTurn(); t.mock.timers.tick(14_000);
  finish(new Response(body, { headers: { etag: '"ok"' } })); await nextTurn();
  assert.equal(body.locked, true);
  t.mock.timers.tick(1000); await nextTurn();
  assert.equal(work.current(), 'CALDAV_BODY_FAILED');
  assert.equal(cancelled, 1);
  assert.equal(body.locked, false);
});

test('CalDAV skips unused bodies without masking status on stalled or failed cancellation', async () => {
  const key = projectEvent(event(), config).key;
  for (const [status, code] of [[404, 'success'], [403, 'CALDAV_AUTH_FAILED'], [500, 'CALDAV_READ_FAILED'],
    [201, 'success'], [412, 'CALDAV_CONFLICT'], [200, 'success']] as const) {
    let cancelled = 0;
    const dav = createDavTransport(config, async () => new Response(new ReadableStream({
      cancel() { cancelled++; return status === 404 ? new Promise(() => {}) : Promise.reject(new Error('private upstream')); },
    }), { status }));
    const work = observe(status === 201 ? dav.put(key, 'fixture', null) : [200, 412].includes(status) ? dav.delete(key, '"tag"') : dav.get(key));
    await nextTurn();
    assert.equal(work.current(), code);
    assert.equal(cancelled, 1);
  }
});

test('CalDAV enforces the 128 KiB read limit without waiting on cancel', async () => {
  for (const size of [128 * 1024, 128 * 1024 + 1]) {
    let cancelled = 0;
    const dav = createDavTransport(config, async () => new Response(new ReadableStream({
      start(c) { c.enqueue(Buffer.alloc(size, 65)); if (size === 128 * 1024) c.close(); },
      cancel() { cancelled++; return new Promise(() => {}); },
    }), { headers: { etag: '"strong"' } }));
    const work = observe(dav.get(projectEvent(event(), config).key));
    await nextTurn();
    assert.equal(work.current(), size === 128 * 1024 ? 'success' : 'CALDAV_BODY_FAILED');
    assert.equal(cancelled, size === 128 * 1024 ? 0 : 1);
  }
});

test('a scheduled backup can drain a multi-resource preview after the current GET', async () => {
  const f = fixture(); f.source.schedules.push(event({ id: 'two' }));
  let capture!: Promise<void>, captured = false;
  const get = f.transport.get;
  f.transport.get = async key => {
    if (!f.calls.length) capture = withBridgeSnapshot(() => { assert.equal(bridgeActive(), false); captured = true; });
    return get(key);
  };
  const result = observe(withBridgeWork(() => f.bridge.preview()));
  await result.done; await capture;
  assert.equal(captured, true);
  assert.equal(result.current(), 'BRIDGE_MAINTENANCE_MODE');
  assert.deepEqual(f.calls, ['GET']);
  assert.equal(fs.existsSync(f.file), false);
  await apply(f.bridge);
  assert.equal(f.remote.size, 2);
});

test('maintenance drains after a conditional PUT, preserving intent for next preview without additional requests', async () => {
  const f = fixture();
  await apply(f.bridge);
  f.source.schedules = [event({ id: 'new-one' }), event({ id: 'new-two' })];
  const plan = await f.bridge.preview();
  f.calls.length = 0;
  let drain!: Promise<void>;
  const put = f.transport.put;
  f.transport.put = async (...args) => {
    await put(...args);
    drain ??= enterMaintenance();
    await nextTurn();
  };
  const result = observe(withBridgeWork(() => f.bridge.sync(plan.planToken)));
  await result.done; await drain;
  try {
    assert.equal(result.current(), 'BRIDGE_MAINTENANCE_MODE');
    assert.equal(maintenanceStatus().activeWriters, 0);
    assert.equal(bridgeActive(), false);
    assert.equal(f.bridge.lockStatus(), 'free');
    assert.deepEqual(f.calls, ['GET', 'GET', 'GET', 'PUT']);
    assert.equal(f.remote.size, 2);
    const raw = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    assert.equal(Object.keys(raw.entries).length, 2);
    assert.equal(Object.values(raw.entries).filter((e: any) => e.pending).length, 1);
  } finally { await exitMaintenance(); }
  f.transport.put = put;
  const renewed = await f.bridge.preview();
  assert.deepEqual(renewed.operations.map(op => op.action).sort(), ['create', 'delete', 'recover']);
  await f.bridge.sync(renewed.planToken);
  assert.equal(f.calls.filter(c => c === 'PUT').length, 2);
  assert.equal(f.remote.size, 2);
  assert.equal(f.calls.at(-1), 'DELETE');
});

test('ambiguous PUT timeout keeps pending, releases both locks and reconciles before deleting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(); await apply(f.bridge);
  f.source.schedules = [event({ id: 'two' })];
  const put = f.transport.put;
  let release!: (r: Response) => void;
  const dav = createDavTransport(config, async () => new Promise<Response>(resolve => { release = resolve; }));
  f.transport.put = async (...args) => { await put(...args); return dav.put(...args); };
  const plan = await f.bridge.preview();
  const work = observe(withBridgeWork(() => f.bridge.sync(plan.planToken)));
  await nextTurn(); t.mock.timers.tick(15_000); await nextTurn();
  const state = work.current();
  release(new Response(null, { status: 201 })); await nextTurn();
  assert.equal(state, 'CALDAV_NETWORK_ERROR');
  assert.equal(f.bridge.lockStatus(), 'free'); assert.equal(bridgeActive(), false);
  assert.equal(maintenanceStatus().activeWriters, 0);
  assert.equal(f.calls.includes('DELETE'), false);
  const after = await f.bridge.preview();
  assert.deepEqual(after.operations.map(op => op.action).sort(), ['delete', 'recover']);
  await f.bridge.sync(after.planToken);
  assert.equal(f.calls.filter(c => c === 'PUT').length, 2);
  assert.equal(f.remote.size, 1);
});

test('preview cancellation prevents the first request or stops a pending body without any writes', async () => {
  const f = fixture(); const controller = new AbortController();
  let cancelled = 0, requests = 0;
  const dav = createDavTransport(config, async () => {
    requests++;
    return new Response(new ReadableStream({ cancel() { cancelled++; } }), { headers: { etag: '"fixture"' } });
  });
  const bridge = createCaldavBridge(config, f.file, () => f.source, dav);
  await assert.rejects(bridge.preview(AbortSignal.abort()), /CALDAV_PREVIEW_CANCELLED/);
  assert.equal(requests, 0);
  const preview = observe(bridge.preview(controller.signal));
  await nextTurn();
  assert.equal(requests, 1);
  controller.abort(); await nextTurn();
  assert.equal(preview.current(), 'CALDAV_PREVIEW_CANCELLED');
  assert.equal(bridge.busy, false);
  assert.equal(cancelled, 1);
  assert.equal(fs.existsSync(f.file), false);
});

test('an ambiguous DELETE preserves the ledger and reconciles a missing resource before any retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(); await apply(f.bridge);
  const initial = fs.readFileSync(f.file, 'utf8');
  f.source.schedules = [];
  const remove = f.transport.delete;
  let reject!: (cause: Error) => void;
  const dav = createDavTransport(config, async () => new Promise<Response>((_, fail) => { reject = fail; }));
  f.transport.delete = async (...args) => { await remove(...args); return dav.delete(...args); };
  const work = observe(apply(f.bridge));
  await nextTurn(); t.mock.timers.tick(15_000); await nextTurn();
  assert.equal(work.current(), 'CALDAV_NETWORK_ERROR');
  assert.equal(fs.readFileSync(f.file, 'utf8'), initial);
  assert.equal(f.bridge.lockStatus(), 'free');
  await apply(f.bridge); reject(new Error('late')); await nextTurn();
  assert.equal(f.calls.filter(c => c === 'DELETE').length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).entries, {});
});

test('a missing source plus a 404 cannot forget the ownership proof for a late conditional create', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  const dav = createDavTransport(config, async () => new Promise<Response>(() => {}));
  const plan = await f.bridge.preview();
  const put = f.transport.put;
  let deliver!: () => Promise<void>;
  f.transport.put = async (...args) => {
    deliver = () => put(...args);
    await dav.put(...args);
  };
  const create = observe(f.bridge.sync(plan.planToken));
  await nextTurn(); t.mock.timers.tick(15_000); await nextTurn();
  assert.equal(create.current(), 'CALDAV_NETWORK_ERROR');
  const pending = fs.readFileSync(f.file, 'utf8');
  f.source.schedules = [];
  const restarted = createCaldavBridge(config, f.file, () => f.source, f.transport);
  const result = await apply(restarted);
  assert.equal(fs.readFileSync(f.file, 'utf8'), pending);
  assert.equal(result.complete, false);
  assert.deepEqual(result.issues, [{ sourceId: 'one', code: 'PENDING_RESOURCE_MISSING' }]);
  assert.equal(result.operations[0].action, 'held');
  assert.equal(f.calls.includes('DELETE'), false);
  await deliver();
  assert.equal(f.remote.size, 1);
  await assert.rejects(restarted.sync(result.planToken), /PREVIEW_CHANGED_OR_BLOCKED/);
  const reconciled = await apply(restarted);
  assert.equal(reconciled.operations[0].action, 'delete');
  assert.equal(reconciled.complete, true);
  assert.equal(f.remote.size, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).entries, {});
});

test('deferring a pending removal does not weaken the five-entry wipe confirmation', async () => {
  const f = fixture();
  f.source.schedules = Array.from({ length: 5 }, (_, index) => event({ id: 'set-' + index }));
  const put = f.transport.put; let count = 0;
  f.transport.put = async (...args) => {
    if (++count === 5) throw new Error('unconfirmed');
    await put(...args);
  };
  await assert.rejects(apply(f.bridge), /unconfirmed/);
  assert.equal(f.remote.size, 4);
  f.source.schedules = [];
  const plan = await f.bridge.preview();
  assert.equal(plan.operations.filter(op => op.action === 'delete').length, 4);
  assert.equal(plan.operations.filter(op => op.action === 'held').length, 1);
  assert.equal(plan.requiresDeleteConfirmation, true);
  assert.equal(plan.complete, false);
});

test('an unresolved create remains held across 404s while its source exists, even if the source changes', async () => {
  const f = fixture();
  let deliver!: () => Promise<void>;
  let submits = 0;
  const put = f.transport.put;
  f.transport.put = async (...args) => {
    if (++submits > 1) return put(...args);
    deliver = () => put(...args);
    throw new Error('lost response');
  };
  await assert.rejects(apply(f.bridge), /lost response/);
  const before = fs.readFileSync(f.file, 'utf8');
  for (const title of ['original', 'edited']) {
    if (title === 'edited') f.source.schedules[0].title = title;
    const restarted = createCaldavBridge(config, f.file, () => f.source, f.transport);
    const result = await apply(restarted);
    assert.equal(result.operations[0].action, 'held');
    assert.equal(result.complete, false);
    assert.equal(result.issues[0].code, 'PENDING_RESOURCE_MISSING');
    assert.equal(fs.readFileSync(f.file, 'utf8'), before);
  }
  assert.equal(submits, 1);
  f.source.schedules = []; await apply(f.bridge);
  await deliver();
  assert.equal(f.remote.size, 1);
  assert.equal((await apply(f.bridge)).operations[0].action, 'delete');
  assert.equal(submits, 1);
  assert.equal(f.remote.size, 0);
});

test('an explicit auth denial or failed precondition leaves no new claim and restores existing ownership', async () => {
  for (const status of [401, 403, 412]) {
    const dav = createDavTransport(config, async () => new Response(null, { status }));
    const f = fixture(); const put = f.transport.put;
    const reason = status === 412 ? /CALDAV_CONFLICT/ : /CALDAV_AUTH_FAILED/;
    f.transport.put = dav.put;
    await assert.rejects(apply(f.bridge), reason);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).entries, {});
    const item = projectEvent(f.source.schedules[0], config);
    f.remote.set(item.key, { etag: '"unmanaged"', hash: item.hash });
    await assert.rejects(f.bridge.preview(), /UNMANAGED_RESOURCE_COLLISION/);
    f.remote.clear();
    f.transport.put = put; await apply(f.bridge);
    const owner = fs.readFileSync(f.file, 'utf8');
    f.transport.put = dav.put;
    f.source.schedules[0].title = 'revision';
    await assert.rejects(apply(f.bridge), reason);
    assert.equal(fs.readFileSync(f.file, 'utf8'), owner);
    assert.equal((await f.bridge.preview()).operations[0].action, 'update');
  }
});

for (const reverse of [false, true]) {
  test(`a cross-calendar move keeps its previous projection while the new create is unconfirmed, reverse=${reverse}`, async () => {
    const f = fixture();
    const calendars = ['owner:personal', 'owner:other'].sort((a,b) =>
      projectEvent(event({ calendar_id: a }), config).key.localeCompare(projectEvent(event({ calendar_id: b }), config).key));
    if (reverse) calendars.reverse();
    f.source.calendars = calendars;
    const bridge = createCaldavBridge({ ...config, calendarIds: calendars }, f.file, () => f.source, f.transport);
    f.source.schedules[0].calendar_id = calendars[0];
    await apply(bridge);
    const old = [...f.remote.keys()][0];
    const put = f.transport.put; let finish!: () => Promise<void>;
    f.source.schedules[0].calendar_id = calendars[1];
    f.transport.put = async (...args) => { finish = () => put(...args); throw new Error('lost'); };
    await assert.rejects(apply(bridge), /lost/);
    const pending = fs.readFileSync(f.file, 'utf8');
    const plan = await apply(bridge);
    assert.equal(plan.complete, false);
    assert.deepEqual(plan.operations.map(op => op.action), ['held', 'held']);
    assert.equal(fs.readFileSync(f.file, 'utf8'), pending);
    assert.deepEqual([...f.remote.keys()], [old]);
    assert(!f.calls.includes('DELETE'));
    await finish();
    const committed = await apply(bridge);
    assert.equal(committed.complete, true);
    assert.deepEqual(committed.operations.map(op => op.action).sort(), ['delete', 'recover']);
    assert.equal(f.remote.size, 1);
    assert(!f.remote.has(old));
  });
}

test('legacy unconfirmed creates cannot claim matching third-party resources even on manual sync', async () => {
  const f = fixture();
  const item = projectEvent(event(), config);
  const binding = digest(JSON.stringify([config.userId, config.collectionUrl]));
  const entry = { sourceId: item.sourceId, hash: item.hash, pending: true, etag: null };
  const before = JSON.stringify({ version: 2, binding, entries: { [item.key]: entry } });
  fs.writeFileSync(f.file, before);
  f.remote.set(item.key, { hash: item.hash, ical: item.ical, etag: '"outsider"' });
  for (const source of [[event()], []]) {
    f.source.schedules = source;
    const result = await apply(f.bridge);
    assert.equal(result.complete, false);
    assert.equal(result.operations[0].action, 'held');
    assert.equal(result.issues[0].code, 'PENDING_RESOURCE_REVIEW');
    assert.equal(fs.readFileSync(f.file, 'utf8'), before);
    assert.equal(f.remote.get(item.key)?.etag, '"outsider"');
    assert(f.calls.every(call => call === 'GET'));
  }
});

test('a late 412 and identical third-party content cannot turn a pending conditional create into ownership', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  const item = projectEvent(event(), config);
  let finish!: (r: Response) => void;
  const dav = createDavTransport(config, async () => new Promise<Response>(resolve => { finish = resolve; }));
  f.transport.put = dav.put;
  const work = observe(apply(f.bridge));
  await nextTurn(); t.mock.timers.tick(15_000); await nextTurn();
  assert.equal(work.current(), 'CALDAV_NETWORK_ERROR');
  const intent = fs.readFileSync(f.file, 'utf8');
  f.remote.set(item.key, { hash: item.hash, ical: item.ical, etag: '"outsider"' });
  f.source.schedules = [];
  finish(new Response(null, { status: 412 })); await nextTurn();
  await assert.rejects(apply(f.bridge), /REMOTE_CHANGED/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), intent);
  assert.equal(f.remote.get(item.key)?.etag, '"outsider"');
  assert(!f.calls.includes('DELETE'));
});

test('conditional writes carry distinct opaque attempt ids without changing the UID or rewriting stable entries', async () => {
  const f = fixture();
  const original = projectEvent(event(), config);
  const id = () => {
    const ical = f.remote.get(original.key)!.ical!;
    assert.equal(ical.match(/^UID:.+$/m)![0], original.ical.match(/^UID:.+$/m)![0]);
    assert(ical.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
    const ids = [...ical.matchAll(/^X-ORBIT-WRITE-ID:([0-9a-f-]{36})$/gm)];
    assert.equal(ids.length, 1);
    const entry = JSON.parse(fs.readFileSync(f.file,'utf8')).entries[original.key];
    assert.equal(entry.writeId, ids[0][1]);
    assert.equal(entry.hash, icalHash(ical));
    return entry.writeId;
  };
  await apply(f.bridge);
  const first = id();
  assert.equal((await apply(f.bridge)).operations[0].action, 'unchanged');
  assert.equal(id(), first);
  f.source.schedules[0].title = 'second';
  await apply(f.bridge);
  assert.notEqual(id(), first);
  assert.equal((await apply(f.bridge)).operations[0].action, 'unchanged');
  assert.equal(f.calls.filter(c => c === 'PUT').length, 2);
});

test('a recovered pending create is acknowledged before a DELETE whose response is lost', async () => {
  const f = fixture(); const put = f.transport.put;
  f.transport.put = async (...args) => { await put(...args); throw new Error('lost put'); };
  await assert.rejects(apply(f.bridge), /lost put/);
  f.source.schedules = [];
  const remove = f.transport.delete;
  f.transport.delete = async (...args) => { await remove(...args); throw new Error('lost delete'); };
  await assert.rejects(apply(f.bridge), /lost delete/);
  const restarted = createCaldavBridge(config, f.file, () => f.source, f.transport);
  assert.equal((await apply(restarted)).complete, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).entries, {});
  assert.equal(f.calls.filter(c => c === 'DELETE').length, 1);
});

for (const title of [event().title, 'third revision']) {
  test(`a delayed update winning the race before a lost precondition response is recognized, revert=${title === event().title}`, async () => {
    const f = fixture(); await apply(f.bridge);
    const put = f.transport.put; let first!: () => Promise<void>;
    f.source.schedules[0].title = 'in-flight';
    f.transport.put = async (...args) => { first = () => put(...args); throw new Error('no result'); };
    await assert.rejects(apply(f.bridge), /no result/);
    f.source.schedules[0].title = title;
    f.transport.put = async () => { await first(); throw new Error('late precondition'); };
    await assert.rejects(apply(f.bridge), /late precondition/);
    f.transport.put = put;
    const restarted = createCaldavBridge(config, f.file, () => f.source, f.transport);
    assert.equal((await apply(restarted)).operations[0].action, 'update');
    assert.equal((await apply(restarted)).operations[0].action, 'unchanged');
    assert.ok([...f.remote.values()][0].ical!.includes('SUMMARY:' + title));
  });
}

test('four outstanding conditional updates never evict the earliest possible winner', async () => {
  const f = fixture(); await apply(f.bridge);
  const put = f.transport.put;
  const lagging: Array<() => Promise<void>> = [];
  f.transport.put = async (...args) => { lagging.push(() => put(...args)); throw new Error('lost'); };
  for (let i = 1; i <= 4; i++) {
    f.source.schedules[0].title = 'edit ' + i;
    await assert.rejects(apply(f.bridge), /lost/);
  }
  const before = fs.readFileSync(f.file,'utf8');
  f.source.schedules[0].title = 'edit 5';
  const stop = await apply(f.bridge);
  assert.equal(stop.operations[0].action, 'held');
  assert.equal(stop.complete, false);
  assert.equal(stop.issues[0].code, 'PENDING_RESOURCE_REVIEW');
  assert.equal(fs.readFileSync(f.file,'utf8'), before);
  assert.equal(lagging.length, 4);
  await lagging[0]();
  f.transport.put = put;
  const restarted = createCaldavBridge(config, f.file, () => f.source, f.transport);
  const result = await apply(restarted);
  assert.equal(result.complete, true);
  assert.equal(result.operations[0].action, 'update');
  assert.ok([...f.remote.values()][0].ical!.includes('SUMMARY:edit 5'));
  const entry = JSON.parse(fs.readFileSync(f.file,'utf8')).entries[result.operations[0].key];
  assert.equal(entry.pending, undefined); assert.equal(entry.priorWrites, undefined);
});

test('a confirmed legacy projection remains stable and malformed write ids fail before GET', async () => {
  const f = fixture(); const old = projectEvent(event(), config);
  const binding = digest(JSON.stringify([config.userId, config.collectionUrl]));
  const entry = { hash: old.hash, sourceId: old.sourceId, etag: '"prior"' };
  const install = (extra: object) => fs.writeFileSync(f.file, JSON.stringify({ version: 2, binding, entries: { [old.key]: { ...entry, ...extra } } }));
  f.remote.set(old.key, { hash: old.hash, etag: entry.etag, ical: old.ical });
  install({});
  assert.equal((await apply(f.bridge)).operations[0].action, 'unchanged');
  assert(f.calls.every(method => method === 'GET'));
  f.calls.length = 0;
  const writeId = '12345678-abcd-4aaa-bbbb-123456789012';
  for (const extra of [{ writeId: 1 }, { writeId: 'bad' }, { writeId: writeId + '\n' },
    { writeId, priorWrites: [{}] }, { writeId, pending: true, priorWrites: [{ hash: old.hash, writeId }] }]) {
    install(extra);
    await assert.rejects(f.bridge.preview(), /BRIDGE_STATE_INVALID_OR_BINDING_CHANGED/);
  }
  assert.equal(f.calls.length, 0);
});

test('a marker that would push an event over the wire limit is held without a PUT', async () => {
  const f = fixture();
  let low = 1, high = 128 * 1024;
  while (high - low > 1) {
    const n = Math.floor((high + low) / 2);
    try { projectEvent(event({ notes: 'x'.repeat(n) }), config); low = n; }
    catch (e) { assert.match(String(e), /EVENT_TOO_LARGE/); high = n; }
  }
  f.source.schedules = [event({ notes: 'x'.repeat(low) })];
  const plan = await apply(f.bridge);
  assert.equal(plan.operations[0].action, 'held');
  assert.equal(plan.issues[0].code, 'EVENT_TOO_LARGE');
  assert.equal(plan.complete, false);
  assert(f.calls.every(method => method === 'GET'));
  assert(!fs.existsSync(f.file));
});

for (const [count, removing] of [[5, 5], [50, 10]]) {
  test(`a pending create with no remote copy cannot dilute the ${removing}/${count} delete gate`, async () => {
    const f = fixture();
    const events = Array.from({ length: count }, (_, index) => event({ id: 'prior-' + index }));
    f.source.schedules = [...events]; await apply(f.bridge);
    const waiting = event({ id: 'pending' });
    f.source.schedules.push(waiting);
    f.transport.put = async () => { throw new Error('lost'); };
    await assert.rejects(apply(f.bridge), /lost/);
    f.source.schedules = [...events.slice(removing), waiting];
    const plan = await f.bridge.preview();
    assert.equal(plan.operations.filter(op => op.action === 'delete').length, removing);
    assert.equal(plan.operations.filter(op => op.action === 'held').length, 1);
    assert.equal(plan.requiresDeleteConfirmation, true);
    assert.equal(f.remote.size, count);
    assert(!f.calls.includes('DELETE'));
    f.source.schedules = [...events.slice(removing - 1), waiting];
    assert.equal((await f.bridge.preview()).requiresDeleteConfirmation, false);
  });
}

test('an internally inconsistent write id cannot turn equal body hashes into deletion rights', async () => {
  for (const pending of [true, false]) {
    const f = fixture(); await apply(f.bridge);
    const [key, original] = [...f.remote][0];
    const ledger = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    ledger.entries[key].writeId = '12345678-abcd-4aaa-bbbb-123456789012';
    if (pending) Object.assign(ledger.entries[key], { pending: true, etag: null });
    const before = JSON.stringify(ledger);
    fs.writeFileSync(f.file, before); f.source.schedules = [];
    await assert.rejects(apply(f.bridge), /REMOTE_CHANGED/);
    assert.equal(fs.readFileSync(f.file, 'utf8'), before);
    assert.equal(f.remote.get(key), original);
    assert.equal(f.calls.includes('DELETE'), false);
  }
});

test('a folded wire id still verifies, duplicates and missing markers cannot confirm ownership', async () => {
  const f = fixture(); await apply(f.bridge);
  const [key, remote] = [...f.remote][0];
  const marker = remote.ical!.match(/^X-ORBIT-WRITE-ID:.*$/m)![0];
  const folded = remote.ical!.replace(marker, marker.slice(0,25) + '\r\n ' + marker.slice(25));
  f.remote.set(key, { ...remote, ical: folded, hash: icalHash(folded) });
  assert.equal((await apply(f.bridge)).operations[0].action, 'unchanged');
  for (const replacement of ['', marker + '\r\n' + marker]) {
    const ical = remote.ical!.replace(marker, replacement);
    const hash = icalHash(ical);
    f.remote.set(key, { ...remote, ical, hash });
    const ledger = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    ledger.entries[key].hash = hash;
    fs.writeFileSync(f.file, JSON.stringify(ledger));
    await assert.rejects(f.bridge.preview(), /REMOTE_CHANGED/);
  }
});

for (const outcome of ['absent', 'refused', 'created', 'body']) {
  test(`CalDAV rejects late ${outcome} even before the timeout callback gets a turn`, async t => {
    let now = 1, cancelled = 0, requestSignal!: AbortSignal;
    t.mock.method(performance, 'now', () => now);
    const key = projectEvent(event(), config).key;
    const dav = createDavTransport(config, async (_, init) => {
      requestSignal = init!.signal!;
      if (outcome === 'body') {
        return new Response(new ReadableStream<Uint8Array>({
          pull(c) { now += 15_000; c.enqueue(Buffer.from('fixture')); c.close(); },
        }, { highWaterMark: 0 }), { headers: { etag: '"ok"' } });
      }
      now += 15_000;
      return new Response(new ReadableStream({ cancel() { cancelled++; } }),
        { status: outcome === 'absent' ? 404 : outcome === 'refused' ? 412 : 201 });
    });
    const job = outcome === 'absent' || outcome === 'body' ? dav.get(key) : dav.put(key, 'fixture', null);
    await assert.rejects(job, { code: outcome === 'body' ? 'CALDAV_BODY_FAILED' : 'CALDAV_NETWORK_ERROR' });
    assert.equal(requestSignal.aborted, true);
    assert.equal(cancelled, outcome === 'body' ? 0 : 1);
  });
}
