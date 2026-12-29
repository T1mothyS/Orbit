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

test('cycle completion projects real instants into the task day and preserves literal dates', async t => {
  const instant = '2031-12-31T16:00:01.000Z';
  const today = '2032-01-01';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(instant) });
  const before = process.env.APP_TIMEZONE;
  process.env.APP_TIMEZONE = 'America/Los_Angeles';
  t.after(() => {
    if (before === undefined) delete process.env.APP_TIMEZONE;
    else process.env.APP_TIMEZONE = before;
  });
  assert.equal(reminders.todayInTimezone(), '2031-12-31');
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const base = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
  const post = (url: string, body: object, account = 0) => fetch(base + url, {
    method: 'POST', body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + api.signUserToken(users[account]), 'Content-Type': 'application/json' },
  });
  const create = (anchorDate?: unknown) => post('/api/cycle-reminders', { type: 'generic', name: 'Interval', config: {
    templateKey: 'custom', reminderOffsets: [0], reminderTime: '12:00', priority: 'medium',
    rule: { frequency: 'interval', unit: 'day', interval: 7, advancePolicy: 'completion', anchorDate },
  } });
  for (const value of ['2031-02-29', '2032-04-31', false, [today], '']) {
    assert.equal((await create(value)).status, 400);
    assert.equal((await post('/api/cycle-reminders', { type: 'sim', name: 'SIM', config: { lastOperationDate: value } })).status, 400);
  }
  const initial = await create();
  assert.equal(initial.status, 200);
  assert.equal((await initial.json()).task.currentCycle.dueDate, today);

  for (const [entry, value, expected, zone] of [
    ['cycle', undefined, today], ['center', undefined, today],
    ['cycle', undefined, '2031-12-31', 'UTC'], ['center', instant, '2031-12-31', 'Pacific/Honolulu'],
    ['cycle', '2032-02-29', '2032-02-29'], ['center', instant, today],
    ['center', '2031-12-31T09:00:00-08:00', today], ['center', '2032-01-02T02:00:00+14:00', today],
    ['center', '2032-01-04', '2032-01-04'], ['center', '2032-01-04T01:00:00', '2032-01-04'],
    ['cycle', '2031-02-29', null], ['cycle', instant, null], ['cycle', 0, null],
    ['center', '2031-02-29T12:00:00Z', null], ['center', '2032-01-01T24:00:00Z', null], ['center', [today], null],
  ] as const) {
    const { task } = await (await create(today)).json();
    const id = task.currentCycle.id;
    if (zone) reminders.updateReminderTask(task.id, 'owner', { timezone: zone });
    const complete = (account = 0) => entry === 'cycle'
      ? post('/api/cycle-reminders/' + task.id + '/complete', { cycleId: id, completedDate: value }, account)
      : post('/api/completions', { sourceType: 'reminder', sourceId: task.id, instanceId: id, completedAt: value }, account);
    if (expected) assert.equal((await complete(1)).status, 404);
    const response = await complete();
    const history = reminders.getReminderHistory(task.id, 'owner');
    const old = history.find(cycle => cycle.id === id)!;
    const records = store.listCompletions('owner', { sourceId: task.id, sourceType: 'reminder' });
    assert.equal(response.status, expected ? 200 : 400, entry + ' ' + value);
    assert.equal(schedules.getSchedule('reminder-cycle:' + id)?.is_completed, !!expected);
    if (!expected) {
      assert.deepEqual([old.status, old.completedAt, history.length, records.length], ['pending', null, 1, 0]);
      continue;
    }
    assert.equal(old.completedAt, expected + 'T04:00:00.000Z');
    assert.equal(history.length, 2);
    const next = history.find(cycle => cycle.id !== id)!;
    assert.equal(next.periodStart, expected);
    assert.equal(next.dueDate, new Date(Date.parse(expected) + 7 * 86_400_000).toISOString().slice(0, 10));
    assert.equal(records.length, 1);
    assert.equal(records[0].completedAt, entry === 'center' ? value ?? instant : old.completedAt);
  }
  assert.equal(store.listCompletions('other', { sourceType: 'reminder' }).length, 0);
});

test('both cycle entry points replay the first receipt without editing it or superseding a later completion', async t => {
  const firstInstant = '2032-02-27T17:23:00.000Z';
  const date = '2032-02-28';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(firstInstant) });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const base = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
  const request = (path: string, body: object, account = 0, method = 'POST') => fetch(base + path, {
    method, body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + api.signUserToken(users[account]), 'Content-Type': 'application/json' },
  });
  const proof = { note: '  original  ', amountCents: 235, currency: 'usd', billDate: date };
  for (const centerFirst of [true, false]) {
    const task = reminders.createReminderTask({ userId: 'owner', type: 'generic', name: 'Receipt', config: {
      templateKey: 'custom', rule: { frequency: 'once', anchorDate: date, advancePolicy: 'calendar' },
      reminderOffsets: [0], reminderTime: '12:00', priority: 'medium', actionGuide: '',
    } });
    const instanceId = task.currentCycle!.id;
    const post = (center: boolean, fields: object, account = 0) => center
      ? request('/api/completions', { sourceType: 'reminder', sourceId: task.id, instanceId, ...fields }, account)
      : request('/api/cycle-reminders/' + task.id + '/complete', { cycleId: instanceId, ...fields }, account);
    const first = { ...proof, ...(centerFirst ? { completedAt: firstInstant } : { completedDate: date }) };
    const invalidAmounts = ['', '  ', '1e-320', '0x10', '1.5', -1, 0.5, Number.MAX_SAFE_INTEGER + 1];
    for (const amountCents of invalidAmounts) {
      assert.equal((await post(centerFirst, { ...first, amountCents })).status, 400);
    }
    assert.deepEqual(store.listCompletions('owner', { sourceId: task.id }), []);
    const response = await post(centerFirst, first);
    assert.equal(response.status, 200);
    const { completion } = await response.json();
    const initialCycle = reminders.getReminderHistory(task.id, 'owner');
    const edit = '/api/completions/' + completion.id;
    const reopen = edit + '/reopen';
    t.mock.timers.tick(86_400_000);
    for (const center of [true, false]) {
      assert.equal((await post(center, {}, 1)).status, 404);
      const replay = await post(center, {});
      assert.equal(replay.status, 200);
      const saved = await replay.json();
      assert.deepEqual(saved.completion, completion);
      assert.equal(saved.task?.id, center ? undefined : task.id);
      for (const changed of [{ note: 'changed' }, { amountCents: 0 }, { billDate: null }, { currency: 'CNY' },
        center ? { completedAt: '2032-02-29T00:00:00Z' } : { completedDate: '2032-02-29' }]) {
        assert.equal((await post(center, changed)).status, 409);
      }
    }
    assert.deepEqual((await (await post(centerFirst, first)).json()).completion, completion);
    assert.deepEqual(reminders.getReminderHistory(task.id, 'owner'), initialCycle);
    assert.deepEqual(store.listCompletions('owner', { sourceId: task.id }), [completion]);
    for (const invalid of [{ note: 'a\0b' }, { note: 'a\udfff' }, { completedAt: '2031-02-29T12:00:00Z' },
      { completedAt: '2032-02-28T24:00:00Z' }, { completedAt: [date] }, { completedAt: false }]) {
      assert.equal((await request(edit, invalid, 0, 'PUT')).status, 400);
    }
    for (const amountCents of invalidAmounts) {
      assert.equal((await request(edit, { amountCents }, 0, 'PUT')).status, 400);
      assert.equal((await post(!centerFirst, { amountCents })).status, 400);
    }
    assert.equal((await request(edit, { completedAt: '2032-03-01' }, 0, 'PUT')).status, 409);
    assert.deepEqual(store.getCompletion(completion.id, 'owner'), completion);
    assert.equal((await request(edit, { note: 'corrected' }, 0, 'PUT')).status, 200);
    assert.equal((await post(centerFirst, first)).status, 409);
    assert.equal(store.getCompletion(completion.id, 'owner')?.note, 'corrected');
    assert.equal((await request(reopen, {})).status, 200);
    const reopened = store.getCompletion(completion.id, 'owner');
    const second = await post(!centerFirst, { note: 'new' });
    assert.equal(second.status, 200);
    const next = (await second.json()).completion;
    assert.notEqual(next.id, completion.id);
    assert.equal((await request(reopen, {})).status, 409);
    assert.equal((await request(edit, { note: 'late' }, 0, 'PUT')).status, 409);
    assert.deepEqual(store.getCompletion(completion.id, 'owner'), reopened);
    assert.deepEqual(store.getCompletion(next.id, 'owner'), next);
    assert.equal(reminders.getReminderHistory(task.id, 'owner')[0].status, 'completed');
    assert.equal(schedules.getSchedule('reminder-cycle:' + instanceId)?.is_completed, true);
  }
});

test('a later cycle keeps its sent reminders when a stale client reopens or advances the wrong day', async t => {
  const day = '2032-01-01';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(day + 'T00:00:01+08:00') });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const base = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
  const post = (path: string, fields: object) => fetch(base + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + api.signUserToken(users[0]), 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  const config = { templateKey: 'custom', reminderOffsets: [7, 0], reminderTime: '00:00', actionGuide: '', priority: 'medium',
    rule: { frequency: 'interval', unit: 'day', interval: 7, advancePolicy: 'completion', anchorDate: day } };
  const created = await post('/api/cycle-reminders', { type: 'generic', name: 'Receipts', config });
  const { task } = await created.json();
  const id = task.currentCycle.id;
  const url = '/api/cycle-reminders/' + task.id + '/complete';
  const state = () => ({
    cycles: reminders.getReminderHistory(task.id, 'owner'),
    deliveries: reminders.readReminderDeliveries('owner', task.id),
    proof: store.listCompletions('owner', { sourceType: 'reminder', sourceId: task.id }),
  });
  const before = state();
  t.mock.timers.setTime(Date.parse(day + 'T00:00:00+08:00'));
  const skew = await post(url, { cycleId: id, completedDate: day });
  assert.equal(skew.status, 400);
  assert.match((await skew.json()).error, /系统时间/);
  assert.deepEqual(state(), before);
  t.mock.timers.setTime(Date.parse(day + 'T00:00:01+08:00'));
  for (const fields of [{ completedDate: '2031-12-25' }, { note: 'a\0b' }, { note: 'a\udbffb' }]) {
    assert.equal((await post(url, { cycleId: id, ...fields })).status, 400);
    assert.deepEqual(state(), before);
  }
  const first = { cycleId: id, completedDate: day, currency: '', note: '🗓️' };
  const receipt = await (await post(url, first)).json();
  assert.equal(receipt.completion.currency, 'CNY');
  assert.equal(receipt.completion.note, first.note);
  const nextId = receipt.task.currentCycle.id;
  assert.notEqual(nextId, id);
  const delivery = reminders.getDueReminders().find(item => item.cycleId === nextId)!;
  assert.equal(reminders.claimDelivery(delivery.id), true);
  reminders.markDeliverySent(delivery.id);
  const settled = state();
  assert.ok(settled.deliveries.some(item => item.id === delivery.id && item.status === 'sent'));
  assert.deepEqual((await (await post(url, first)).json()).completion, receipt.completion);
  const reopened = await post('/api/completions/' + receipt.completion.id + '/reopen', {});
  assert.equal(reopened.status, 409);
  assert.match((await reopened.json()).error, /后续周期/);
  assert.equal((await post(url, { cycleId: nextId, completedDate: day })).status, 400);
  assert.deepEqual(state(), settled);
  assert.equal(reminders.getDueReminders().some(item => item.cycleId === nextId), false);
  assert.equal(schedules.getSchedule('reminder-cycle:' + id)?.is_completed, true);
  assert.equal(schedules.getSchedule('reminder-cycle:' + nextId)?.is_completed, false);
  assert.equal(schedules.getSchedule('reminder-cycle:' + nextId)?.start_time, '2032-01-08T00:00:00');
  reminders.updateReminderTask(task.id, 'owner', { timezone: 'Pacific/Honolulu' });
  const replay = await post('/api/completions', {
    sourceType: 'reminder', sourceId: task.id, instanceId: id, completedAt: receipt.completion.completedAt,
  });
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).completion, receipt.completion);
  const advanced = await post(url, { cycleId: nextId, completedDate: '2032-01-08' });
  assert.equal(advanced.status, 200);
  assert.equal((await advanced.json()).task.currentCycle.dueDate, '2032-01-15');
});

test('a failed completion audit rolls back the edit in memory and on disk', async t => {
  const { default: initSqlJs } = await import('sql.js');
  const SQL = await initSqlJs();
  const file = path.join(root, 'activity.db');
  const setup = async (statement: string) => {
    const copy = new SQL.Database(fs.readFileSync(file));
    try {
      copy.run(statement);
      fs.writeFileSync(file, copy.export());
    } finally { copy.close(); }
    await store.initActivityDb();
  };
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const base = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
  const headers = { Authorization: 'Bearer ' + api.signUserToken(users[0]), 'Content-Type': 'application/json' };
  const day = '2032-04-10';
  const task = reminders.createReminderTask({ userId: 'owner', type: 'generic', name: 'Rollback', config: {
    templateKey: 'custom', rule: { frequency: 'once', anchorDate: day, advancePolicy: 'calendar' },
    reminderOffsets: [0], reminderTime: '12:00', priority: 'medium', actionGuide: '',
  } });
  const receipt = await fetch(base + '/api/cycle-reminders/' + task.id + '/complete', {
    method: 'POST', headers, body: JSON.stringify({ cycleId: task.currentCycle!.id, completedDate: day, note: 'original', amountCents: 375 }),
  });
  assert.equal(receipt.status, 200);
  const { completion } = await receipt.json();
  const edit = () => fetch(base + '/api/completions/' + completion.id, {
    method: 'PUT', headers, body: JSON.stringify({ note: 'revised', amountCents: 988 }),
  });
  await setup("CREATE TRIGGER refuse_edit BEFORE INSERT ON activity_audit_logs WHEN NEW.action='updated' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
  try {
    const failed = await edit();
    assert.equal(failed.status, 400);
    assert.match((await failed.json()).error, /synthetic audit failure/);
    assert.deepEqual(store.getCompletion(completion.id, 'owner'), completion);
    await store.initActivityDb();
    assert.deepEqual(store.getCompletion(completion.id, 'owner'), completion);
  } finally { await setup('DROP TRIGGER refuse_edit'); }
  assert.equal((await edit()).status, 200);
  await store.initActivityDb();
  assert.equal(store.getCompletion(completion.id, 'owner')?.amountCents, 988);
});

test('ordinary completion retries keep a single receipt and obsolete undo cannot affect a later completion', async () => {
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/`;
  const send = async (path: string, body: object, method = 'POST', account = 0) => {
    const r = await fetch(endpoint + path, {
      method, headers: { Authorization: 'Bearer ' + tokens[account], 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    const { body: { schedule } } = await send('schedules', { type: 'todo', title: 'Schedule', start_time: '2032-02-29T08:30:00' });
    const source = { sourceType: 'schedule', sourceId: schedule.id };
    const list = () => store.listCompletions('owner', source);
    const begin = (extra: object = {}) => send('completions', { ...source, ...extra });
    const proof = { note: 'Payment', amountCents: 497, currency: 'USD', billDate: '2032-02-29' };
    const saved = (await begin(proof)).body.completion;
    const path = 'completions/' + saved.id, undo = path + '/reopen';
    const original = schedules.getSchedule(schedule.id);
    for (const retry of [{}, { note: 'Payment' }, { currency: 'usd' }, { amountCents: '497' }, proof]) {
      const second = await begin(retry);
      assert.equal(second.status, 200);
      assert.deepEqual(second.body.completion, saved);
    }
    for (const conflict of [{ note: null }, { amountCents: 0 }, { currency: 'CNY' }, { billDate: '' }, { completedAt: '2032-03-01' }]) {
      assert.equal((await begin(conflict)).status, 409);
    }
    for (const invalid of [{ amountCents: '' }, { amountCents: 0.5 }, { amountCents: 2 ** 53 }, { note: 'x\0y' },
      { billDate: '2031-02-29' }, { currency: [] }, { completedAt: '2032-02-30T00:00Z' }]) {
      assert.equal((await begin(invalid)).status, 400);
      assert.equal((await send(path, invalid, 'PUT')).status, 400);
    }
    assert.equal((await send('completions', source, 'POST', 1)).status, 404);
    assert.equal((await send(undo, {}, 'POST', 1)).status, 404);
    assert.deepEqual(schedules.getSchedule(schedule.id), original);
    assert.deepEqual(list(), [saved]);
    const edited = await send(path, { amountCents: 105, note: null }, 'PUT');
    assert.equal(edited.status, 200);
    assert.equal(edited.body.completion.amountCents, 105);
    const old = (await send(undo, {})).body.completion;
    assert.ok(old.reopenedAt);
    assert.deepEqual((await send(undo, {})).body.completion, old);
    assert.equal((await send(path, { billDate: '' }, 'PUT')).status, 409);
    const newer = (await begin({ note: 'new' })).body.completion;
    assert.notEqual(newer.id, old.id);
    assert.equal((await send(undo, {})).status, 409);
    assert.equal((await send(path, { note: 'replayed' }, 'PUT')).status, 409);
    assert.deepEqual(list().filter(c => !c.reopenedAt), [newer]);
    assert.equal(schedules.getSchedule(schedule.id)?.is_completed, true);
    store.createCompletion({ userId: 'owner', sourceType: 'schedule', sourceId: schedule.id });
    assert.equal((await begin()).status, 409);
    assert.equal((await send('completions/' + newer.id + '/reopen', {})).status, 409);
    assert.equal((await send('schedules/' + schedule.id + '/toggle', { completed: false })).status, 409);
    assert.equal(list().filter(c => !c.reopenedAt).length, 2);
    assert.equal(schedules.getSchedule(schedule.id)?.is_completed, true);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('schedule create, PUT, PATCH and toggle share the state transition and preserve previous receipts', async t => {
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/schedules`;
  const send = async (path: string, body: object, method = 'POST') => {
    const response = await fetch(endpoint + path, {
      method, headers: { Authorization: 'Bearer ' + tokens[0], 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  try {
    const created = await send('', { type: 'todo', title: 'New', start_time: '2031-12-31T12:00:00', is_completed: true });
    assert.equal(created.status, 200);
    const id = created.data.schedule.id, pathId = '/' + id;
    const payments = () => store.listCompletions('owner', { sourceId: id, sourceType: 'schedule' });
    const current = () => payments().filter(row => !row.reopenedAt);
    const original = current();
    assert.equal(original.length, 1);
    assert.equal((await send(pathId, { title: 'Renamed', is_completed: true }, 'PUT')).status, 200);
    assert.equal((await send(pathId, { is_completed: 'false' }, 'PATCH')).status, 400);
    assert.deepEqual(current(), original);
    assert.equal((await send(pathId, { is_completed: false }, 'PATCH')).status, 200);
    assert.ok(payments().find(x => x.id === original[0].id)?.reopenedAt);
    const before = schedules.getSchedule(id);
    let failed = false;
    const rename = fs.renameSync;
    const injected = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (!failed && String(to) === path.join(root, 'activity.db')) {
        failed = true;
        throw new Error('synthetic receipt write failure');
      }
      rename(from, to);
    });
    const body = { title: 'With receipt', is_completed: true, reminders: ['20'] };
    try { assert.equal((await send(pathId, body, 'PUT')).status, 400); }
    finally { injected.mock.restore(); }
    assert.equal(failed, true);
    assert.deepEqual(schedules.getSchedule(id), before);
    assert.deepEqual(current(), []);
    await store.initActivityDb();
    await schedules.initScheduleDb();
    assert.deepEqual(schedules.getSchedule(id), before);
    assert.deepEqual(current(), []);
    assert.equal((await send(pathId, body, 'PUT')).status, 200);
    assert.equal((await send(pathId + '/toggle', { completed: true })).status, 200);
    assert.equal(current().length, 1);
    assert.notEqual(current()[0].id, original[0].id);
    const { queryOne, run } = await import('./database/connection.js');
    const rule = () => queryOne<{ enabled: number; minutes: number; use_offsets: number }>(
      'SELECT enabled, minutes, use_offsets FROM orbit_schedule_reminders WHERE user_id=? AND schedule_id=?', ['owner', id]);
    const state = () => [schedules.getSchedule(id), rule(), payments()];
    const prior = state();
    assert.equal(rule()?.minutes, 20);
    run('CREATE TRIGGER skip_rule BEFORE UPDATE ON orbit_schedule_reminders BEGIN SELECT RAISE(IGNORE); END');
    try {
      for (const update of [{ reminders: ['35'] }, { reminders: ['35', '5'] }, { all_day: true, start_time: '2032-01-02' }]) {
        const change = await send(pathId, { ...update, is_completed: false }, 'PATCH');
        assert.equal(change.status, 400);
        assert.match(change.data.error, /提醒规则/);
        assert.deepEqual(state(), prior);
      }
    } finally { run('DROP TRIGGER skip_rule'); }
    assert.equal((await send(pathId + '/toggle', { completed: false })).status, 200);
    assert.equal(current().length, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('a skipped receipt or audit statement rolls back its source in memory and after reopening', async t => {
  const SQL = await (await import('sql.js')).default();
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const send = async (pathname: string, fields: object, method = 'POST') => {
    const base = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
    const response = await fetch(base + '/api/' + pathname, { method, body: JSON.stringify(fields),
      headers: { Authorization: 'Bearer ' + tokens[0], 'Content-Type': 'application/json' } });
    return { status: response.status, data: await response.json() };
  };
  const inject = async (statement: string) => {
    const file = path.join(root, 'activity.db');
    const db = new SQL.Database(fs.readFileSync(file));
    try { db.run(statement); fs.writeFileSync(file, db.export()); }
    finally { db.close(); }
    await store.initActivityDb();
  };
  const item = await send('schedules', { type: 'todo', title: 'Proof', start_time: '2032-03-01T09:30:00' });
  assert.equal(item.status, 200);
  const { id } = item.data.schedule;
  const source = { sourceType: 'schedule', sourceId: id };
  const state = () => [schedules.getSchedule(id), store.listCompletions('owner', source)] as const;
  const saved = () => send('completions', { ...source, note: 'original', amountCents: 700 });
  const fails = async (event: string, write: () => Promise<{ status: number }>) => {
    const before = state();
    await inject('CREATE TRIGGER skip_write BEFORE ' + event + ' BEGIN SELECT RAISE(IGNORE); END');
    try {
      assert.equal((await write()).status, 400);
      assert.deepEqual(state(), before);
      await store.initActivityDb();
      await schedules.initScheduleDb();
      assert.deepEqual(state(), before);
    } finally { await inject('DROP TRIGGER skip_write'); }
  };
  const audit = 'INSERT ON activity_audit_logs';
  await fails('INSERT ON completion_records', saved);
  await fails(audit, () => send('schedules/' + id, { is_completed: true }, 'PATCH'));
  const receipt = await saved();
  assert.equal(receipt.status, 200);
  const url = 'completions/' + receipt.data.completion.id;
  for (const event of ['UPDATE ON completion_records', audit]) {
    await fails(event, () => send(url, { note: 'changed' }, 'PUT'));
    await fails(event, () => send(url + '/reopen', {}));
  }
  assert.equal((await send(url + '/reopen', {})).status, 200);
  assert.equal(state()[0]!.is_completed, false);
  assert.ok(state()[1][0].reopenedAt);
});
