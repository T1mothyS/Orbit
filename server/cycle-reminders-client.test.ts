import assert from 'node:assert/strict';
import test from 'node:test';
import { definiteRejection } from '../src/utils/writeRecovery.js';
import { cycleReminders } from '../src/services/cycle-reminders.js';
import { JsonRequestError, type JsonFetcher } from '../src/services/json-client.js';
import { configToForm, reminderChanges, reminderOffsets } from '../src/features/reminders/reminderForm.js';

const response = {
  id: 'book', userId: 'reader', revision: 'a'.repeat(64), type: 'generic', enabled: true, name: '读书',
  timezone: 'Asia/Shanghai', currentCycle: { id: 'winter', taskId: 'book', status: 'pending', dueDate: '2032-12-01' },
  config: {
    templateKey: 'custom', reminderOffsets: [1, 0], reminderTime: '10:00', actionGuide: '第一章', priority: 'medium',
    rule: { frequency: 'monthly', interval: 2, advancePolicy: 'calendar', anchorDate: '2032-10-01', dayOfMonth: 1 },
  },
};

const api = (payload: unknown) => cycleReminders('reader', async () => Response.json(payload));
const read = (tasks: unknown[]) => api({ tasks }).list(new AbortController().signal);

test('reminder client distinguishes an empty list, HTTP denial, bad list and damaged rows', async () => {
  assert.deepEqual(await read([]), []);
  for (const status of [401, 403, 409, 500, 503]) {
    const client = cycleReminders('reader', async () => Response.json({ error: '请稍后核对' }, { status }));
    await assert.rejects(client.list(new AbortController().signal), error =>
      error instanceof JsonRequestError && error.status === status && error.reported && error.message === '请稍后核对');
  }
  const { config, currentCycle } = response;
  for (const partial of [
    { revision: null }, { revision: 'stale' }, { userId: 'another-reader' },
    { currentCycle: { ...currentCycle, taskId: 'another-task' } },
    { currentCycle: { ...currentCycle, dueDate: '2031-02-29' } },
    { config: { ...config, reminderOffsets: {} } }, { config: { ...config, actionGuide: {} } },
    { config: { ...config, rule: { ...config.rule, interval: 0 } } },
  ]) {
    await assert.rejects(read([{ ...response, ...partial }]), /格式/);
  }
  await assert.rejects(read([response, response]), /格式/);
  const legacy = { ...response, revision: undefined };
  assert.equal((await read([legacy]))[0].revision, undefined);
});

test('reminder edits separate the visible open date from the initial date and keep explicit zero', async () => {
  const [task] = await read([response]);
  const form = configToForm(task);
  assert.equal(form.anchorDate, response.currentCycle.dueDate);
  const nameOnly = reminderChanges({ ...form, name: '订阅' }, task);
  assert.deepEqual(nameOnly, { name: '订阅', type: response.type, config: response.config });
  assert.deepEqual(reminderChanges({ ...form, anchorDate: response.config.rule.anchorDate }, task),
    { type: response.type, name: response.name, config: response.config, currentDueDate: response.config.rule.anchorDate });
  for (const [type, limit] of [['credit_card', 60], ['sim', 180], ['generic', 365]] as const) {
    const parse = (value: string) => reminderOffsets({ type, reminderOffsets: value });
    assert.deepEqual(parse('，,  '), []);
    assert.deepEqual(parse(' 0, 0 ，' + limit + ', '), [0, limit]);
    assert.equal(parse(String(limit + 1)), null);
    assert.equal(parse('2.5,1'), null);
  }
});

test('reminder client rejects unrelated or partial acknowledgements and never retries a write', async () => {
  const [task] = await read([response]);
  for (const changed of [
    { id: 'other' }, { revision: undefined }, { name: '其他记录' }, { currentCycle: null, config: {} },
    { config: { ...response.config, priority: 'high' } },
  ]) {
    let calls = 0;
    const send: JsonFetcher = async (path, init) => {
      calls++;
      assert.equal(init.method, 'PATCH');
      assert.equal(path, '/api/cycle-reminders/book');
      assert.equal(JSON.parse(String(init.body)).expectedRevision, task.revision);
      return Response.json({ task: { ...response, ...changed } });
    };
    await assert.rejects(cycleReminders('reader', send).save(task, reminderChanges(configToForm(task), task)), /格式/);
    assert.equal(calls, 1);
  }
  await assert.rejects(api({ success: false }).remove(task), /格式/);
  await assert.rejects(api({ task: response }).save(task, { enabled: false }), /格式/);
});

test('versioned reminder rows always identify the current period and plain edits cannot move it', async () => {
  const [task] = await read([response]);
  for (const period of [undefined, null]) {
    await assert.rejects(read([{ ...response, currentCycle: period }]), /格式/);
  }
  for (const partial of [{ id: 'earlier' }, { dueDate: response.config.rule.anchorDate }]) {
    const currentCycle = { ...response.currentCycle, ...partial };
    await assert.rejects(api({ task: { ...response, currentCycle } }).save(task, { name: task.name }), /格式/);
  }
});

test('reminder write errors distinguish explicit rejection from an unconfirmed result', () => {
  for (const status of [408, 499, 500, 502, 503, 504]) {
    assert.equal(definiteRejection(new JsonRequestError('网关响应', status, undefined, true)), false);
  }
  assert.equal(definiteRejection(new JsonRequestError('暂不可用', 400, 'ORBIT_DURABILITY_UNKNOWN', true)), false);
  assert.equal(definiteRejection(new JsonRequestError('无法确认操作是否已持久化。', 400, undefined, true)), false);
  assert.equal(definiteRejection(new JsonRequestError('维护中', 503, 'ORBIT_MAINTENANCE', true)), true);
  assert.equal(definiteRejection(new JsonRequestError('请填写账单日和还款日', 400, undefined, true)), true);
});

test('partial or pending cycle responses cannot confirm a list, history, saved rule or removal', async () => {
  const signal = new AbortController().signal;
  for (const status of [202, 206]) {
    const client = cycleReminders('reader', async () => Response.json({ tasks: [response],
      history: [{ ...response.currentCycle, periodStart: '2032-12-01' }], task: response, success: true }, { status }));
    await assert.rejects(client.list(signal), /返回格式异常/);
    await assert.rejects(client.period('book', 'winter', signal), /返回格式异常/);
    const [entry] = await api({ tasks: [response] }).list(signal);
    await assert.rejects(client.save(entry, { name: '读书' }), /返回格式异常/);
    await assert.rejects(client.remove(entry), /返回格式异常/);
  }
});

test('cycles accept omitted success on ordinary reads but reject ambiguous success fields', async () => {
  const signal = new AbortController().signal;
  const [entry] = await api({ tasks: [response] }).list(signal);
  assert.equal(entry.id, response.id);
  for (const success of [null, 0, 'false']) {
    const client = api({ success, tasks: [response], task: response });
    await assert.rejects(client.list(signal), /返回格式异常/);
    await assert.rejects(client.save(entry, { name: '读书' }), /返回格式异常/);
  }
});
