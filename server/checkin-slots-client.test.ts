import assert from 'node:assert/strict';
import test from 'node:test';
import { CHECKIN_DEFAULT, checkinRecordSummary, type CheckinEntry, type CheckinRecord, type CheckinValues } from '../src/utils/checkin.js';
import { readCheckinSlot, savePlannedCheckin } from '../src/services/checkin-slots.js';

const stamp = new Date().toISOString(), day = stamp.slice(0, 10);
const slot: CheckinEntry = {
  day, projectId: 'books', instanceId: 'edition.' + day + '.1200', state: 'open',
  startsAt: stamp, opensAt: new Date(Date.parse(stamp) - 43_200_000).toISOString(),
  endsAt: new Date(Date.parse(stamp) + 43_200_000).toISOString(),
  config: { ...CHECKIN_DEFAULT, name: '读书', fields: ['number', 'note', 'choice'], required: ['number'], multi: true },
};
const values: CheckinValues = { numberValue: 14, note: ' 第一部分 ', outcome: 'completed', choices: [' 读 ', '读', '写'], photoIds: [] };
const record: CheckinRecord = {
  ...values, choices: ['读', '写'], note: '第一部分', projectId: slot.projectId, instanceId: slot.instanceId, revisionId: 'edition',
  id: 'record-one', version: 1, day, plannedAt: stamp, submittedAt: stamp, actualAt: stamp, updatedAt: stamp,
};
const ok = { created: true, record };
const reply = (body: unknown, status = 200) => async () => Response.json(body, { status });
const inspect = (response: unknown, status = 200) => savePlannedCheckin(reply(response, status), slot, 'UTC', values);

test('a recorded zero remains visible in both the command result and the planned check-in', () => {
  const zero = { ...record, numberValue: 0, choices: [], note: '' };
  assert.equal(checkinRecordSummary(zero), '0');
  assert.equal(checkinRecordSummary(zero, '次'), '0 次');
  assert.equal(checkinRecordSummary({ ...zero, numberValue: null }, '次'), '');
  assert.equal(checkinRecordSummary({ ...record, numberValue: 0 }, '页'), '0 页 · 读、写 · 第一部分');
});

test('planned saves require a matching first receipt and compare the normalized input', async () => {
  const expected = { state: 'created', record };
  let sent: { path: string; method?: string; body: object } | undefined;
  assert.deepEqual(await savePlannedCheckin(async (path, init) => {
    sent = { path, method: init.method, body: JSON.parse(String(init.body)) };
    return Response.json(ok);
  }, slot, 'UTC', values, stamp, true), expected);
  assert.deepEqual(sent, { path: '/api/checkin/records', method: 'POST',
    body: { ...values, projectId: slot.projectId, instanceId: slot.instanceId, actualAt: stamp, rememberChoices: true } });
  assert.deepEqual(await inspect(ok), expected);
  for (const patch of [{ id: '' }, { revisionId: 'other' }, { version: 2 }, { numberValue: 15 }, { choices: ['读'] },
    { photoIds: ['extra'] }, { note: '' }, { plannedAt: slot.opensAt }, { outcome: 'incomplete' }, { actualAt: slot.endsAt },
    { submittedAt: 'never' }, { day: '2025-02-01' }, { projectId: 'other' }, { instanceId: 'other' }]) {
    assert.deepEqual(await inspect({ created: true, record: { ...record, ...patch } }), { state: 'unknown' }, JSON.stringify(patch));
  }
  assert.deepEqual(await savePlannedCheckin(reply(ok), slot, 'UTC', values, slot.opensAt), { state: 'unknown' });
});

test('a first receipt must describe the exact revision and an actual time no later than submission inside the slot', async () => {
  const checkAt = (patch: Partial<CheckinRecord>, actualAt = stamp) =>
    savePlannedCheckin(reply({ created: true, record: { ...record, ...patch } }), slot, 'UTC', values, actualAt);
  assert.deepEqual(await checkAt({ revisionId: 'edition.' + day }), { state: 'unknown' });
  const oneSecondEarlier = new Date(Date.parse(stamp) - 1000).toISOString();
  for (const submittedAt of [oneSecondEarlier, slot.endsAt]) {
    assert.deepEqual(await checkAt({ submittedAt, updatedAt: submittedAt }), { state: 'unknown' });
  }
  const atOpening = { ...record, actualAt: slot.opensAt, submittedAt: slot.opensAt, updatedAt: slot.opensAt };
  assert.deepEqual(await checkAt(atOpening, slot.opensAt), { state: 'created', record: atOpening });
  const edited = { ...record, version: 2, submittedAt: oneSecondEarlier };
  assert.deepEqual(await inspect({ created: false, record: edited }), { state: 'existing', record: edited });
});

test('an existing time slot is never a receipt for the new values, even on an idempotent response', async () => {
  for (const prior of [record, { ...record, numberValue: 50, version: 2 }]) {
    assert.deepEqual(await inspect({ created: false, record: prior }), { state: 'existing', record: prior });
  }
  assert.deepEqual(await inspect({ created: false, record: { ...record, instanceId: 'unrelated' } }), { state: 'unknown' });
});

test('partial or interrupted planned writes are not retried and a definite rejection remains actionable', async () => {
  for (const status of [202, 206, 503]) assert.deepEqual(await inspect(ok, status), { state: 'unknown' });
  for (const data of [{}, { record }, { ...ok, error: '保存结果不明' }, { ...ok, success: false }]) {
    assert.deepEqual(await inspect(data), { state: 'unknown' });
  }
  let calls = 0;
  assert.deepEqual(await savePlannedCheckin(async () => { calls++; throw new TypeError('offline'); }, slot, 'UTC', values), { state: 'unknown' });
  assert.equal(calls, 1);
  await assert.rejects(inspect({ error: '请选择已发生的时间' }, 400), /请选择已发生的时间/);
  await assert.rejects(savePlannedCheckin(async () => { calls++; return Response.json(ok); },
    { ...slot, state: 'recorded', record }, 'UTC', values), /已结束或已变更/);
  assert.equal(calls, 1);
});

test('only a unique open slot can unlock a retry, a recorded slot must include the matching values', async () => {
  const overview = { timezone: 'UTC', today: day, day, instances: [slot] };
  const read = (patch: object, status = 200) => readCheckinSlot(reply({ ...overview, ...patch }, status), new AbortController().signal, slot, 'UTC');
  assert.equal(await read({}), 'open');
  const recorded = { ...slot, state: 'recorded', record };
  assert.deepEqual(await read({ instances: [recorded] }), record);
  for (const instances of [[], [slot, slot], [{ ...slot, instanceId: 'other' }], [{ ...slot, projectId: 'other' }],
    [{ ...slot, startsAt: slot.opensAt }], [{ ...slot, state: 'missed' }], [{ ...slot, record }], [{ ...recorded, record: undefined }],
    [{ ...recorded, record: { ...record, day: '2025-01-01' } }]]) {
    assert.equal(await read({ instances }), undefined);
  }
  for (const patch of [{ timezone: 'Pacific/Honolulu' }, { day: 'invalid' }, { success: false }]) assert.equal(await read(patch), undefined);
  assert.equal(await read({}, 206), undefined);
});
