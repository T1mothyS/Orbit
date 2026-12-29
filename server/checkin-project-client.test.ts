import assert from 'node:assert/strict';
import test from 'node:test';
import { saveCheckinProject } from '../src/services/checkin-project.js';
import { JsonRequestError, type JsonFetcher } from '../src/services/json-client.js';
import { CHECKIN_DEFAULT, type CheckinConfig } from '../src/utils/checkin.js';

const config = { ...CHECKIN_DEFAULT, name: '散步' };
const project = { projectId: 'walk', id: 'v1', createdAt: '2032-03-01T04:00:00Z', effectiveAt: '2032-02-29T16:00:00Z',
  timezone: 'Asia/Shanghai', config };
const paused = { ...config, status: 'paused' } as const;
const saved = { ...project, id: 'v2', effectiveAt: '2032-03-02T04:00:00Z', config: paused };
const reply = (data: unknown, status = 200): JsonFetcher => async () => Response.json(data, { status });

test('check-in project updates require the submitted revision on the request and the correct returned project', async () => {
  const calls: string[] = [];
  const update: JsonFetcher = async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init.body)), { ...paused, revisionId: project.id });
    assert.ok(init.signal);
    return Response.json(saved);
  };
  assert.deepEqual(await saveCheckinProject(update, paused, project), saved);
  assert.deepEqual(calls, ['/api/checkin/projects/walk']);
  // An unchanged edit may legitimately keep its revision.
  assert.deepEqual(await saveCheckinProject(reply(project), config, project), project);
  for (const invalid of [
    {}, project, { ...saved, id: project.id }, { ...saved, projectId: 'other' }, { ...saved, success: false },
    { ...saved, error: 'unknown' }, { ...saved, config: { ...paused, weekdays: [1] } },
    { ...saved, config: { ...paused, windowMinutes: 0 } },
  ]) await assert.rejects(saveCheckinProject(reply(invalid), paused, project), { name: 'UnknownWrite' });
  for (const status of [201, 202, 206, 503]) {
    await assert.rejects(saveCheckinProject(reply(saved, status), paused, project), { name: 'UnknownWrite' });
  }
});

test('project creation compares the canonical fields without changing the submitted values or option order', async () => {
  const draft: CheckinConfig = { ...config, name: ' 散步 ', category: ' 日常 ', description: ' 河边 ', unit: '公里',
    fields: ['choice'], options: [' 往 ', '返'], required: ['choice'], weekdays: [5, 1], times: ['18:00', '09:00'] };
  const body = { ...project, config: { ...draft, name: '散步', category: '日常', description: '河边', unit: '',
    options: ['往', '返'], weekdays: [1, 5], times: ['09:00', '18:00'] } };
  const before = structuredClone(draft);
  const create: JsonFetcher = async (url, init) => {
    assert.equal(url, '/api/checkin/projects');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), before);
    return Response.json(body);
  };
  assert.deepEqual(await saveCheckinProject(create, draft), body);
  assert.deepEqual(draft, before);
  await assert.rejects(saveCheckinProject(reply({ ...body, config: { ...body.config, options: ['返', '往'] } }), draft), { name: 'UnknownWrite' });
});

test('a reported rejection is distinct from an interrupted write, neither is retried', async () => {
  for (const status of [400, 409, 422]) await assert.rejects(saveCheckinProject(reply({ error: '请核对项目' }, status), config),
    (error: unknown) => error instanceof JsonRequestError && error.status === status && error.message === '请核对项目');
  let calls = 0;
  await assert.rejects(saveCheckinProject(async () => { calls++; throw new TypeError(); }, config), { name: 'UnknownWrite' });
  assert.equal(calls, 1);
  await assert.rejects(saveCheckinProject(reply({ error: '结果不明' }, 400), config), { name: 'UnknownWrite' });
});

test('a saved project keeps its immutable creation date and its revision metadata', async () => {
  for (const row of [
    { ...saved, effectiveAt: '2032-02-30T00:00:00Z' },
    { ...saved, createdAt: 'yesterday' },
    { ...saved, createdAt: saved.effectiveAt },
    { ...saved, effectiveAt: '2032-02-10T00:00:00Z' },
    { ...project, timezone: 'Europe/Berlin' },
    { ...project, effectiveAt: saved.effectiveAt },
  ]) {
    await assert.rejects(saveCheckinProject(reply(row), row.config, project), { name: 'UnknownWrite' });
  }
  const equivalent = { ...project, createdAt: '2032-03-01T12:00:00+08:00' };
  assert.deepEqual(await saveCheckinProject(reply(equivalent), config, project), equivalent);
  const nextTimezone = { ...saved, timezone: 'Europe/Berlin' };
  assert.deepEqual(await saveCheckinProject(reply(nextTimezone), paused, project), nextTimezone);
});
