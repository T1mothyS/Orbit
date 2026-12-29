import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmPlan, readPlanResult } from '../src/services/plan-confirmation.js';
import { JsonRequestError, type JsonFetcher } from '../src/services/json-client.js';

const item = { id: 'entry', title: '周末出游', start_time: '2031-04-17T10:00:00' };
const details = { created: [item], updated: [], recurring: [], deleted: [], failures: [] };
const receipt = { success: true, changed: true, reply: '已经创建', scheduleItems: [item], changedDetails: details, partial: false };
const pending = { state: 'unknown' };
const response = (data: unknown, status = 200): JsonFetcher => async () => Response.json(data, { status });

test('confirmation keeps the plan revision and accepts a coherent receipt including partial and recurring results', async () => {
  const sent: unknown[] = [];
  const complete = await confirmPlan(async (path, init) => {
    sent.push([path, init.method, JSON.parse(String(init.body))]);
    return Response.json(receipt);
  }, 'plan', 3);
  assert.deepEqual(sent, [['/api/ai-chat/confirm', 'POST', { planId: 'plan', expectedRevision: 3 }]]);
  assert.deepEqual(complete, { state: 'committed', receipt: { reply: receipt.reply, items: [item], created: [item], changed: true } });
  for (const [overrides, items] of [
    [{ updated: [item] }, [item]], [{ deleted: ['old'] }, []], [{ recurring: [{ id: 'cycle' }] }, []],
    [{ recurring: [{ id: 'cycle' }], failures: [{ message: '部分未执行' }] }, []],
    [{ failures: [{ message: '未执行' }] }, []],
  ] as const) {
    const partial = 'failures' in overrides;
    const changed = !partial || 'recurring' in overrides;
    const data = { ...receipt, partial, changed, scheduleItems: items, changedDetails: { ...details, created: [], ...overrides } };
    assert.deepEqual(await confirmPlan(response(data), 'plan', 3),
      { state: 'committed', receipt: { reply: receipt.reply, items, created: [], changed } });
  }
});

test('a partial HTTP response, missing fields or conflicting projections never acknowledge execution', async () => {
  for (const status of [202, 206, 500]) assert.deepEqual(await confirmPlan(response(receipt, status), 'p1', 1), pending);
  for (const override of [
    { success: false }, { error: '中断' }, { reply: '' }, { changed: false }, { partial: true },
    { scheduleItems: [] }, { scheduleItems: [{ ...item, title: {} }] }, { scheduleItems: [{ ...item, notes: {} }] },
    { scheduleItems: [{ ...item, id: 'other' }] }, { scheduleItems: [{ ...item, start_time: '2032-01-01' }] },
    { changedDetails: {} }, { changedDetails: { ...details, created: [null] } },
    { changedDetails: { ...details, deleted: [null] } }, { changedDetails: { ...details, recurring: [null] } },
    { changedDetails: { ...details, failures: [{}] }, partial: true },
  ]) assert.deepEqual(await confirmPlan(response({ ...receipt, ...override }), 'p1', 1), pending);
  assert.deepEqual(await confirmPlan(async () => { throw new TypeError('offline'); }, 'p1', 1), pending);
  assert.deepEqual(await confirmPlan(async () => new Response('{'), 'p1', 1), pending);
  await assert.rejects(confirmPlan(response({ error: '计划已更新，请刷新后操作' }, 409), 'p1', 1),
    (error: unknown) => error instanceof JsonRequestError && error.status === 409);
});

test('manual verification is a read for the same plan, without replay on missing or inconclusive evidence', async () => {
  const record = { operationId: 'plan/one', state: 'committed', result: receipt };
  const sent: unknown[] = [];
  const result = await readPlanResult(async (path, init) => {
    sent.push([path, init.method, init.body, init.cache]);
    return Response.json(record);
  }, record.operationId);
  assert.equal(result.state, 'committed');
  assert.deepEqual(sent, [['/api/operations/ai-plan/plan%2Fone', 'GET', undefined, 'no-store']]);
  for (const override of [
    { operationId: 'other' }, { state: 'uncommitted' }, { state: 'durability_unknown' },
    { result: { reply: '已创建' } }, { result: undefined }, { success: false },
  ]) assert.deepEqual(await readPlanResult(response({ ...record, ...override }), record.operationId), pending);
  const clear = { operationId: 'p1', state: 'uncommitted' };
  assert.deepEqual(await readPlanResult(response(clear, 206), 'p1'), pending);
  assert.deepEqual(await readPlanResult(response(clear), 'p2'), pending);
  assert.deepEqual(await readPlanResult(response(clear), 'p1'), { state: 'uncommitted' });
});

test('the duration and date mode of a returned schedule must match its receipt', async () => {
  for (const overrides of [{ end_time: '2032-01-01' }, { all_day: true }, { is_unscheduled: true }, { type: 'todo' }]) {
    assert.deepEqual(await confirmPlan(response({ ...receipt, scheduleItems: [{ ...item, ...overrides }] }), 'plan', 3), pending);
  }
});

test('every visible schedule field agrees with the matching detail, even when optional', async () => {
  for (const patch of [{ is_completed: true }, { location: '书房' }, { notes: '车票' }, { category: 'work' }]) {
    assert.deepEqual(await confirmPlan(response({ ...receipt, scheduleItems: [{ ...item, ...patch }] }), 'plan', 2), pending);
  }
  for (const patch of [{ is_completed: 1 }, { all_day: 'false' }, { is_unscheduled: {} }, { type: 'other' }]) {
    const row = { ...item, ...patch };
    const result = { ...receipt, scheduleItems: [row], changedDetails: { ...details, created: [row] } };
    assert.deepEqual(await readPlanResult(response({ operationId: 'plan', state: 'committed', result }), 'plan'), pending);
  }
});
