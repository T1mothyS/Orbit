import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKIN_DEFAULT, type CheckinEntry } from '../src/utils/checkin.js';
import { readCheckinDay, readCheckinProjects } from '../src/services/checkin-read.js';
import { JsonRequestError, type JsonFetcher } from '../src/services/json-client.js';

const day = '2032-03-01', prior = '2032-02-29';
const at = day + 'T08:00:00.000Z';
const config = { ...CHECKIN_DEFAULT, name: '阅读两页' };
const project = { id: 'rev', projectId: 'book', config, timezone: 'UTC', effectiveAt: at, createdAt: at };
const slot: CheckinEntry = { projectId: 'book', instanceId: 'rev.2032-03-01.0800', day, config, state: 'open', startsAt: at,
  opensAt: prior + 'T20:00:00.000Z', endsAt: day + 'T20:00:00.000Z' };
const record = { id: 'r', projectId: slot.projectId, instanceId: slot.instanceId, revisionId: project.id, day, version: 1,
  plannedAt: at, submittedAt: at, actualAt: at, updatedAt: at, note: '晨读', outcome: 'completed', choices: [], photoIds: [], numberValue: null };
const planned = { ...slot, record, state: 'recorded' };
const quick = { config, record: { ...record, projectId: null, instanceId: null, revisionId: null, plannedAt: null, id: 'quick' } };
const page = { timezone: 'UTC', day, today: day, oldest: '2032-02-24', instances: [planned], adHoc: [quick] };
const signal = new AbortController().signal;
const reply = (data: unknown, status = 200): JsonFetcher => async (_, init) => {
  assert.equal(init.method || 'GET', 'GET');
  assert.equal(init.body, undefined);
  assert.ok(init.signal);
  return Response.json(data, { status });
};

test('check-in pages distinguish the history selection and adjacent open windows', async () => {
  assert.deepEqual(await readCheckinDay(reply(page), signal, ''), page);
  const previous = { ...page, day: prior, instances: [], adHoc: [] };
  const response = await readCheckinDay(async (url, init) => {
    assert.equal(url, '/api/checkin/day?date=2032-02-29');
    return reply(previous)(url, init);
  }, signal, prior);
  assert.deepEqual(response, previous);
  const adjacent = { ...slot, instanceId: 'rev.2032-02-29.2300', day: prior,
    opensAt: prior + 'T11:00:00.000Z', startsAt: prior + 'T23:00:00.000Z', endsAt: day + 'T11:00:00.000Z' };
  const overlap = { ...page, instances: [slot, adjacent] };
  assert.deepEqual(await readCheckinDay(reply(overlap), signal, ''), overlap);
  await assert.rejects(readCheckinDay(reply(overlap), signal, prior), JsonRequestError);
  await assert.rejects(readCheckinDay(reply(previous), signal, ''), JsonRequestError);
  await assert.rejects(readCheckinDay(reply({ ...previous, instances: [slot] }), signal, prior), JsonRequestError);
});

test('a check-in page needs complete entries and matching records even on a successful read', async () => {
  for (const bad of [
    { instances: null }, { day: '2032-02-30' }, { instances: [slot, slot] }, { timezone: 'Not/AZone' },
    { instances: [{ ...slot, opensAt: 'invalid' }] }, { instances: [{ ...planned, record: undefined }] },
    { instances: [{ ...planned, record: { ...record, revisionId: 'another' } }] },
    { adHoc: [quick, quick] }, { adHoc: [{ config, record: { ...quick.record, day: prior } }] },
    { instances: [{ ...slot, day: '2032-02-27' }] }, { instances: [{ ...slot, day: prior, state: 'missed' }] },
    { success: false }, { error: '稍后读取' },
  ]) await assert.rejects(readCheckinDay(reply({ ...page, ...bad }), signal, ''), JsonRequestError);
  await assert.rejects(readCheckinDay(reply(page, 206), signal, ''), JsonRequestError);
});

test('check-in projects separate empty, unavailable and invalid lists', async () => {
  for (const projects of [[], [project]]) {
    assert.deepEqual(await readCheckinProjects(reply({ projects }), signal), projects);
  }
  for (const projects of [null, [null], [project, project], [{ ...project, config: { ...config, icon: 'missing' } }],
    [{ ...project, config: { ...config, times: ['25:99'] } }], [{ ...project, config: { ...config, weekdays: null } }],
    ...[{ weekdays: [0, 7] }, { weekdays: [2, 2] }, { weekdays: [] }, { times: [] }, { times: ['08:00', '08:00'] }]
      .map(change => [{ ...project, config: { ...config, ...change } }])]) {
    await assert.rejects(readCheckinProjects(reply({ projects }), signal), JsonRequestError);
  }
  for (const status of [202, 206, 401, 403, 503]) {
    await assert.rejects(readCheckinProjects(reply({ projects: [] }, status), signal), { status });
  }
});

test('historic records outside the current window remain readable without qualifying as new receipts', async () => {
  const late = { ...record, actualAt: day + 'T21:00:00.000Z', submittedAt: day + 'T21:01:00.000Z',
    updatedAt: day + 'T21:01:00.000Z' };
  const old = { ...page, today: '2032-03-02', instances: [{ ...planned, record: late }] };
  assert.deepEqual(await readCheckinDay(reply(old), signal, day), old);
  const { readCheckinSlot } = await import('../src/services/checkin-slots.js');
  const active = { ...old, today: day };
  assert.equal(await readCheckinSlot(reply(active), signal, slot, 'UTC'), undefined);
  await assert.rejects(readCheckinDay(reply({ ...old, instances: [
    { ...planned, record: { ...late, plannedAt: day + 'T07:59:00.000Z' } },
  ] }), signal, day), JsonRequestError);
});

test('adjacent check-ins must overlap the account day including its start and excluding its end', async () => {
  const timezone = 'Asia/Shanghai';
  const check = (candidate: typeof slot) => readCheckinDay(reply({ ...page, timezone, instances: [candidate] }), signal, '');
  const yesterday = { ...slot, instanceId: 'rev.2032-02-29.1200', day: prior,
    startsAt: prior + 'T04:00:00Z', opensAt: '2032-02-28T16:00:00Z', endsAt: prior + 'T16:00:00Z' };
  const tomorrow = { ...slot, instanceId: 'rev.2032-03-02.1200', day: '2032-03-02',
    startsAt: '2032-03-02T04:00:00Z', opensAt: day + 'T16:00:00Z', endsAt: '2032-03-02T16:00:00Z' };
  await assert.rejects(check(yesterday), JsonRequestError);
  await assert.rejects(check(tomorrow), JsonRequestError);
  const crossesMidnight = { ...yesterday, endsAt: prior + 'T16:01:00Z' };
  assert.deepEqual((await check(crossesMidnight)).instances, [crossesMidnight]);
  assert.equal((await check({ ...tomorrow, opensAt: day + 'T15:59:00Z' })).instances.length, 1);
});
