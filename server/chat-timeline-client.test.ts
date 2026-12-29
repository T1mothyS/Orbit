import test from 'node:test';
import assert from 'node:assert/strict';
import { readHistory, readRequestStatus, replyAfterSnapshot, submitMessageRequest } from '../src/services/chat-timeline.js';

const signal = new AbortController().signal;
const message = { id: 'one', role: 'assistant', content: '旧版正文', created_at: '2031-06-01T08:00Z' };
const request = { id: 'task', state: 'completed', responseMessageId: 'one' };
const send = (data: unknown, status = 200) => async () => Response.json(data, { status });

test('only a confirmed reply newer than both conversation clocks can overtake a zero count', () => {
  const row = { id: 'album', title: '相册', unread: 0, updated_at: '2031-04-16T03:00:00.109Z', last_read_at: null };
  const reply = { id: 'reply', role: 'assistant', text: '收到', orbitMeta: { origin: 'chat', requestId: 'request' },
    conversationId: row.id, timestamp: '2031-04-16T03:00:00.219Z' } as const;
  assert.equal(replyAfterSnapshot(row, reply), true);
  assert.equal(replyAfterSnapshot({ ...row, last_read_at: row.updated_at }, reply), true);
  for (const patch of [
    { unread: undefined }, { unread: 1 }, { id: 'other' }, { last_read_at: undefined }, { last_read_at: 'not-a-clock' },
    { last_read_at: reply.timestamp }, { last_read_at: '2031-04-16T03:00:01.000Z' }, { updated_at: reply.timestamp },
    { updated_at: '2031-04-16T03:00:01.000Z' }, { updated_at: '2031-04-16T02:00' }, { updated_at: undefined },
  ]) assert.equal(replyAfterSnapshot({ ...row, ...patch }, reply), false);
  for (const patch of [
    { role: 'user' as const }, { conversationId: undefined }, { timestamp: undefined }, { timestamp: '2031-02-30T12:30:00.000Z' },
    { orbitMeta: undefined }, { orbitMeta: { origin: 'notification' } }, { orbitMeta: { origin: 'chat', requestId: '  ' } },
  ]) assert.equal(replyAfterSnapshot(row, { ...reply, ...patch }), false);
});

test('old history fields and opaque cursors stay intact in either direction', async () => {
  const urls: string[] = [];
  const cid = '相册 & 日历';
  const body = { messages: [message], requests: [request], start: 'old-boundary', nextBefore: 'before-1' };
  for (const query of [{ after: 't+/&' }, { before: 't+/&' }, { after: null }]) {
    assert.deepEqual(await readHistory(async (path, init) => {
      assert.equal(init.method, 'GET');
      urls.push(path);
      return Response.json(body);
    }, cid, signal, query), body);
  }
  const probes = urls.map(path => new URL(path, 'https://orbit.invalid'));
  for (const probe of probes) {
    assert.equal(probe.pathname, '/api/ai-schedule/history');
    assert.equal(probe.searchParams.get('conversationId'), cid);
    assert.equal(probe.searchParams.get('limit'), '60');
  }
  assert.equal(probes[0].searchParams.get('after'), 't+/&');
  assert.equal(probes[1].searchParams.get('before'), 't+/&');
  assert.equal(probes[2].searchParams.size, 2);
  assert.deepEqual(await readHistory(send({ messages: [] }), cid, signal, {}),
    { messages: [], requests: [], start: null, nextBefore: null });
});

test('incomplete messages do not become a successful read or advance paging', async () => {
  const read = (row: object, status = 200) => readHistory(send({ messages: [message], ...row }, status), 'one', signal, { before: 'edge' });
  for (const code of [202, 206]) await assert.rejects(read({}, code), /对话内容不完整/);
  for (const row of [{ success: false }, { messages: null }, { requests: {} }, { start: 1 }, { nextBefore: 'edge' },
    { messages: [message, message] }, { requests: [{ ...request, conversationId: 'two' }] }]) {
    await assert.rejects(read(row), /对话内容不完整/);
  }
  for (const patch of [{ conversationId: 'two' }, { id: '' }, { text: {} }, { attachments: [null] },
    { role: undefined }, { scheduleItems: [null] }, { plan: { operations: {} } }, { knowledgeSources: [1] },
    { orbitMeta: { settingRefs: 1 } }]) await assert.rejects(read({ messages: [{ ...message, ...patch }] }), /对话内容不完整/);
});

test('request lists distinguish a complete empty queue from missing or invalid status rows', async () => {
  const read = (requests: unknown, status = 200) => readRequestStatus(send({ requests }, status), 'one', signal);
  assert.deepEqual(await read([]), []);
  assert.deepEqual(await read([request]), [request]);
  for (const rows of [null, undefined, {}, [request, request], [null], [{ ...request, state: '' }],
    [{ ...request, conversationId: 'two' }], [{ ...request, steps: 'bad' }],
    [{ ...request, evidence: [{ tool: 'example', data: 'item', args: null }] }]]) {
    await assert.rejects(read(rows), /对话内容不完整/);
  }
  await assert.rejects(read([], 206), /对话内容不完整/);
});

test('history only forwards usable collections to the plan and source renderers', async () => {
  const read = (fields: object) => readHistory(send({ messages: [{ ...message, ...fields }] }), 'one', signal, {});
  const plan = { id: 'plan', warnings: [], operations: [{ type: 'create', key: '0', title: '读书' }] };
  const step = { id: 'first', label: '整理', state: 'completed', at: message.created_at };
  const source = { title: '参考', url: 'https://example.invalid/', source: '材料', retrievedAt: message.created_at };
  await read({ type: 'plan', plan, orbitMeta: { steps: [step], sources: [source] } });
  for (const fields of [
    { type: 'plan', plan: { ...plan, warnings: null } },
    { type: 'plan', plan: { ...plan, id: '' } },
    { type: 'plan', plan: { ...plan, operations: [{ ...plan.operations[0], key: undefined }] } },
    { orbitMeta: { sources: [null] } }, { orbitMeta: { steps: 'broken' } },
    { orbitMeta: { steps: [{ ...step, query: {} }] } }, { orbitMeta: { sources: [{ ...source, title: {} }] } },
    { orbitMeta: { notification: { body: {} } } }, { knowledgeSources: [{ id: 'one', target: { path: [] } }] },
  ]) await assert.rejects(read(fields), /对话内容不完整/);
});

test('a text projection without a body cannot replace an older message with the same id', async () => {
  const plain = { id: 'one', type: 'text', role: 'assistant', timestamp: message.created_at };
  const read = (row: object) => readHistory(send({ messages: [{ ...plain, ...row }] }), 'one', signal, {});
  for (const fields of [{}, { text: null, attachments: [] }, { type: undefined, content: null, orbitMeta: {} },
    { text: '通知', orbitMeta: { origin: 'notification', sourceLabel: {} } }]) {
    await assert.rejects(read(fields), /对话内容不完整/);
  }
  for (const fields of [{ text: '' }, { content: '旧正文' }, { scheduleItems: [{ id: '1', title: '整理' }] },
    { attachments: [{ id: 'file1', name: '清单', mime: 'text/plain', size: 10 }] },
    { orbitMeta: { origin: 'notification', notification: { title: '提醒', body: '到期' } } }]) {
    assert.equal((await read(fields)).messages.length, 1);
  }
});

test('both projections of request progress respect the same seven states', async () => {
  for (const read of [
    (state: string) => readHistory(send({ messages: [], requests: [{ ...request, state }] }), 'one', signal, {}),
    (state: string) => readRequestStatus(send({ requests: [{ ...request, state }] }), 'one', signal),
  ]) {
    for (const state of ['queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted', 'partial']) await read(state);
    for (const state of ['broken', 'running ', 'unknown']) await assert.rejects(read(state), /对话内容不完整/);
  }
});

const submission = { requestId: 'send', conversationId: '工作 & 活动', text: '  下周的日程  ' };
const receipt = { id: 'send', conversationId: submission.conversationId, text: submission.text.trim(), state: 'queued' };

test('message submission needs a matching 202 and accepts terminal queue states without reporting execution', async () => {
  for (const state of ['queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted', 'partial']) {
    const methods: string[] = [];
    await submitMessageRequest(async (path, init) => {
      methods.push(init.method!);
      assert.equal(path, '/api/orbit/requests');
      assert.deepEqual(JSON.parse(String(init.body)), submission);
      return Response.json({ request: { ...receipt, state } }, { status: 202 });
    }, submission);
    assert.deepEqual(methods, ['POST']);
  }
});

test('message uncertainty verifies the exact request in the recent list without replaying a write', async () => {
  for (const [status, body] of [
    [200, { request: receipt }], [206, { request: receipt }], [202, {}],
    [202, { success: false, request: receipt }], [202, { error: '处理未完成', request: receipt }],
    [202, { request: { ...receipt, id: 'another' } }], [202, { request: { ...receipt, conversationId: 'other' } }],
    [202, { request: { ...receipt, text: '别的消息' } }], [202, { request: { ...receipt, state: 'unknown' } }],
    [503, { error: '服务繁忙' }], [0, null],
  ] as const) {
    const methods: string[] = [];
    await submitMessageRequest(async (path, init) => {
      methods.push(init.method!);
      if (init.method === 'POST') {
        if (!status) throw new TypeError('offline');
        return Response.json(body, { status });
      }
      assert.equal(path, '/api/orbit/requests?conversationId=' + encodeURIComponent(submission.conversationId));
      return Response.json({ requests: [{ ...receipt, id: 'other' }, receipt] });
    }, submission);
    assert.deepEqual(methods, ['POST', 'GET']);
  }
});

test('a partial, conflicting or display-only history entry cannot consume the submitted text', async () => {
  for (const [status, rows] of [
    [206, [receipt]], [200, [receipt, receipt]], [200, [{ id: receipt.id, state: 'queued' }]],
    [200, [{ ...receipt, text: '不同' }]], [200, [{ ...receipt, conversationId: 'other' }]],
    [200, [{ ...receipt, id: 'unrelated' }]], [200, []], [503, []],
  ] as const) {
    const methods: string[] = [];
    await assert.rejects(() => submitMessageRequest(async (_path, init) => {
      methods.push(init.method!);
      return init.method === 'POST' ? new Response('{', { status: 202 }) : Response.json({ requests: rows }, { status });
    }, submission), /发送结果暂未确认/);
    assert.deepEqual(methods, ['POST', 'GET']);
  }
});

test('an explicit rejection is shown without a status read or an automatic retry', async () => {
  for (const status of [400, 401, 403, 422, 429]) {
    const methods: string[] = [];
    await assert.rejects(() => submitMessageRequest(async (_path, init) => {
      methods.push(init.method!);
      return Response.json({ error: '未能受理' }, { status });
    }, submission), /未能受理/);
    assert.deepEqual(methods, ['POST']);
  }
});
