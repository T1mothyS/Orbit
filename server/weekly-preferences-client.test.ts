import assert from 'node:assert/strict';
import test from 'node:test';
import { readWeeklyPreferences, saveWeeklyPreferences } from '../src/services/weekly-preferences.js';

const path = '/api/orbit/weekly/preferences';
const initial = { enabled: true, weekday: 0, hour: 0, minute: 59,
  timezone: 'Australia/Lord_Howe', runnerEnabled: false, emailRunnerEnabled: true };

test('weekly reads require the whole preference and preserve the selected day, clock and runner flags', async () => {
  const read = (body: unknown) => readWeeklyPreferences(async (url, init) => {
    assert.equal(url, path);
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal);
    return Response.json(body);
  }, new AbortController().signal);
  assert.deepEqual(await read(initial), initial);
  for (const delta of [
    { enabled: 0 }, { weekday: 3.5 }, { weekday: 7 }, { weekday: -1 }, { hour: 24 }, { hour: -1 }, { minute: 60 },
    { minute: '00' }, { timezone: 'Unknown' }, { timezone: null }, { emailRunnerEnabled: undefined },
    { runnerEnabled: 'false' }, { success: false }, { error: 'busy' },
  ]) await assert.rejects(read({ ...initial, ...delta }), /周报设置/);
});

test('weekly updates send only editable fields and require matching confirmation before another edit', async () => {
  const request = async (response: Response) => saveWeeklyPreferences(async (url, init) => {
    assert.equal(url, path);
    assert.equal(init.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init.body)), { enabled: true, weekday: 0, hour: 0, minute: 59 });
    return response;
  }, initial);
  const changed = { ...initial, runnerEnabled: true };
  assert.deepEqual(await request(Response.json(changed)), changed);
  for (const delta of [{ enabled: false }, { weekday: 2 }, { hour: 12 }, { minute: 30 }, { timezone: '' }]) {
    await assert.rejects(request(Response.json({ ...initial, ...delta })), { name: 'UnknownWrite' });
  }
  await assert.rejects(request(Response.json({ error: '操作未完成' }, { status: 503 })), { name: 'UnknownWrite' });
  await assert.rejects(request(Response.json({ error: '格式不正确' }, { status: 400 })), /格式不正确/);
  let calls = 0;
  await assert.rejects(saveWeeklyPreferences(async () => { calls++; throw new TypeError('offline'); }, initial),
    { name: 'UnknownWrite' });
  assert.equal(calls, 1);
});

test('a partial response or an accepted request cannot confirm the weekly schedule', async () => {
  for (const status of [202, 206]) {
    const response = async () => Response.json(initial, { status });
    await assert.rejects(readWeeklyPreferences(response, new AbortController().signal), /周报设置/);
    await assert.rejects(saveWeeklyPreferences(response, initial), { name: 'UnknownWrite' });
  }
});
