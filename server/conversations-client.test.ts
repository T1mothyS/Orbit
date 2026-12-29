import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversation, readConversations, removeConversationContent, renameConversation } from '../src/services/conversations.js';

const row = { id: 'camera', title: '摄影' };
const signal = new AbortController().signal;
const read = (body: object, status = 200) => readConversations(async (url, init) => {
  assert.equal(url, '/api/orbit/conversations');
  assert.equal(init.method, 'GET');
  assert.ok(init.signal);
  return Response.json(body, { status });
}, signal);

test('a complete conversation list preserves order and optional fields from older services', async () => {
  const conversations = [
    { id: 'primary', title: 'Orbit', unread: 0, is_main: 1, scope_schedule_id: null },
    row, { id: 'other', title: '其他', unread: 3, updated_at: '2031-08-02T10:20:04Z', is_main: 0 },
  ];
  assert.deepEqual(await read({ conversations }), conversations);
  assert.deepEqual(await read({ conversations: [row] }), [row]);
});

test('a partial or malformed list cannot drive selection or supersede a previous conversation list', async () => {
  for (const status of [202, 206]) await assert.rejects(read({ conversations: [row] }, status), { status });
  for (const value of [undefined, null, {}, [], [row, row], [null], [row, { id: 3, title: '标题' }],
    [{ ...row, title: [] }], [{ ...row, id: ' ' }], [{ ...row, unread: -1 }], [{ ...row, unread: 0.5 }],
    [{ ...row, is_main: 2 }], [{ ...row, updated_at: null }], [{ ...row, scope_schedule_id: [] }],
    [{ ...row, is_main: 1 }, { ...row, id: 'other', is_main: 1 }]]) {
    await assert.rejects(read({ conversations: value }), /对话列表/);
  }
  await assert.rejects(read({ success: false, conversations: [row] }), /对话列表/);
});

test('a marked list needs a main conversation while legacy unmarked rows stay valid', async () => {
  const child = { ...row, is_main: 0 };
  await assert.rejects(read({ conversations: [child] }), /对话列表/);
  await assert.rejects(read({ conversations: [child, { id: 'old', title: '旧对话' }] }), /对话列表/);
  assert.deepEqual(await read({ conversations: [row] }), [row]);
});

test('creating and renaming a conversation use different synchronous receipts', async () => {
  const conversation = { ...row, scope_schedule_id: 'album', is_main: 0 };
  const body = { title: row.title, scopeScheduleId: 'album' };
  assert.deepEqual(await createConversation(async (url, init) => {
    assert.equal(url, '/api/orbit/conversations');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), body);
    assert.ok(init.signal);
    return Response.json({ conversation });
  }, body), conversation);
  assert.deepEqual(await createConversation(async () => Response.json({ conversation: row }), {}), row);
  await renameConversation(async (url, init) => {
    assert.equal(url, '/api/orbit/conversations/A%2FB');
    assert.equal(init.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init.body)), { title: '摄影' });
    assert.ok(init.signal);
    return Response.json({ success: true });
  }, 'A/B', row.title);
});

test('uncertain conversation writes must not acknowledge success or repeat the request', async () => {
  const pending = { name: 'UnknownWrite' };
  for (const status of [202, 206, 503]) {
    const reply = () => Promise.resolve(Response.json({ success: true, conversation: row }, { status }));
    await assert.rejects(createConversation(reply, {}), pending);
    await assert.rejects(renameConversation(reply, row.id, row.title), pending);
  }
  for (const conversation of [null, {}, { id: 'x' }, { ...row, title: ' ' }, { ...row, id: ' ' },
    { ...row, is_main: 1 }, { ...row, scope_schedule_id: 'album' }]) {
    await assert.rejects(createConversation(async () => Response.json({ conversation }), {}), pending);
  }
  for (const body of [{}, { success: 1 }, { success: false }, { success: true, error: '未确认' }]) {
    await assert.rejects(renameConversation(async () => Response.json(body), row.id, row.title), pending);
  }
  let calls = 0;
  const offline = async () => { calls++; throw new TypeError('offline'); };
  await assert.rejects(createConversation(offline, {}), pending);
  assert.equal(calls, 1);
  await assert.rejects(renameConversation(offline, row.id, row.title), pending);
  assert.equal(calls, 2);
  const rejected = async () => Response.json({ error: '名称无效' }, { status: 422 });
  await assert.rejects(createConversation(rejected, {}), /名称无效/);
  await assert.rejects(renameConversation(rejected, row.id, row.title), /名称无效/);
});

test('the named conversation returned by creation must match the submitted title', async () => {
  const reply = (title: string) => async () => Response.json({ conversation: { ...row, title } });
  const named = { title: '  春日计划  ' };
  assert.equal((await createConversation(reply('春日计划'), named)).title, '春日计划');
  await assert.rejects(createConversation(reply('上次对话'), named), { name: 'UnknownWrite' });
  const long = '明'.repeat(103);
  assert.equal((await createConversation(reply(long.slice(0, 100)), { title: long })).title, long.slice(0, 100));
});

test('clear and delete only change the client after a completed receipt, keeping cleanup warnings separate', async () => {
  for (const scope of ['history', 'conversation'] as const) {
    const result = await removeConversationContent(async (url, init) => {
      assert.equal(url, scope === 'history' ? '/api/ai-schedule/history?conversationId=A%2FB' : '/api/orbit/conversations/A%2FB');
      assert.equal(init.method, 'DELETE');
      assert.ok(init.signal);
      return Response.json({ success: true, attachmentCleanupPending: true, ...(scope === 'history' ? { deleted: true } : {}) });
    }, 'A/B', scope);
    assert.deepEqual(result, { attachmentCleanupPending: true });
    assert.deepEqual(await removeConversationContent(async () => Response.json({ success: true }), row.id, scope),
      { attachmentCleanupPending: false });
    for (const response of [
      Response.json({ success: true }, { status: 202 }),
      Response.json({ success: true }, { status: 206 }),
      Response.json({ success: true }, { status: 503 }),
      Response.json({}), Response.json({ success: false }), Response.json({ success: 'true' }),
      Response.json({ success: true, deleted: false }), Response.json({ success: true, attachmentCleanupPending: 'false' }),
      Response.json({ success: true, error: '未确认' }), new Response('<html>'),
    ]) {
      let attempts = 0;
      await assert.rejects(removeConversationContent(async () => { attempts++; return response; }, row.id, scope),
        { name: 'UnknownWrite', message: /刷新.*核对/ });
      assert.equal(attempts, 1);
    }
    await assert.rejects(removeConversationContent(async () => Response.json({ error: '当前对话仍在处理' }, { status: 400 }),
      row.id, scope), /当前对话仍在处理/);
    await assert.rejects(removeConversationContent(async () => { throw new TypeError('offline'); }, row.id, scope), { name: 'UnknownWrite' });
    await assert.rejects(removeConversationContent(async () => assert.fail('missing conversation ID'), ' ', scope), /选择对话/);
  }
});
