import test from 'node:test';
import assert from 'node:assert/strict';
import { chatAttachments, attachmentBlob } from '../src/services/chat-attachments.js';
import { accountRequest } from '../src/services/session.js';

const cid = 'thread-1';
const id = 'file-1';
const draft = { id, conversationId: cid, name: 'doc.txt', mime: 'text/plain', size: 6, state: 'ready', sent: false };

test('draft reads keep unsent files from one conversation and never merge client-only fields', async () => {
  const list = (attachments: unknown) => chatAttachments(cid, async (url, init) => {
    assert.equal(url, '/api/orbit/conversations/thread-1/attachments');
    assert.equal(init.method, 'GET');
    return Response.json({ attachments });
  }).list();
  const [file, pending] = await list([
    { ...draft, source: 'not a local file', progress: 9 },
    { ...draft, id: 'pending', state: 'processing' }, { ...draft, id: 'history', sent: true },
  ]);
  assert.deepEqual(file, { id, name: 'doc.txt', mime: 'text/plain', size: 6, state: 'ready', sent: false });
  assert.equal(pending.state, 'processing');
  assert.deepEqual(await list([{ ...draft, sent: true }]), []);
  for (const invalid of [
    null, {}, [null], [draft, draft], [{ ...draft, conversationId: 'other' }], [{ ...draft, id: '' }],
    [{ ...draft, size: -1 }], [{ ...draft, name: null }], [{ ...draft, mime: 1 }], [{ ...draft, sent: 'no' }],
  ]) await assert.rejects(list(invalid), /附件响应格式不正确/);
});

test('upload and retry require an unsent completed receipt for the requested file and conversation', async () => {
  for (const [attachment, valid] of [
    [draft, true], [{ ...draft, state: 'failed', error: '解析失败' }, true], [null, false],
    [{ ...draft, id: 'different' }, false], [{ ...draft, conversationId: 'other' }, false],
    [{ ...draft, sent: true }, false], [{ ...draft, state: 'processing' }, false],
    [{ ...draft, state: 'unknown' }, false], [{ ...draft, error: {} }, false],
  ] as const) {
    const api = chatAttachments(cid, async (url, init) => {
      assert.equal(url, '/api/orbit/attachments/file-1/retry');
      assert.equal(init.method, 'POST');
      return Response.json({ attachment });
    });
    if (valid) assert.deepEqual(await api.retry(id), api.receipt({ attachment }, id));
    else {
      assert.throws(() => api.receipt({ attachment }, id), /附件响应格式不正确/);
      await assert.rejects(api.retry(id), /附件响应格式不正确/);
    }
  }
});

test('removal requires an explicit success and does not retry an uncertain or refused result', async () => {
  for (const [reply, status] of [
    [{ success: true }, 200], [{}, 200], [{ success: true, error: '冲突' }, 200],
    [{ success: false }, 200], [{ success: true }, 403], [{ error: '暂时不可用' }, 503],
  ] as const) {
    let calls = 0;
    const api = chatAttachments(cid, async (url, init) => {
      assert.equal(url, '/api/orbit/attachments/file-1');
      assert.equal(init.method, 'DELETE');
      calls++;
      return Response.json(reply, { status });
    });
    if (status === 200 && 'success' in reply && reply.success && !('error' in reply)) await api.remove(id);
    else await assert.rejects(api.remove(id));
    assert.equal(calls, 1);
  }
});

test('only an uncertain upload can already be absent without a removal acknowledgement', async () => {
  for (const [status, error, uncertain, absent] of [
    [400, '附件不存在', true, true], [400, '附件不存在', false, false],
    [400, '附件正在使用，请先取消请求', true, false], [403, '附件不存在', true, false],
    [500, '附件不存在', true, false],
  ] as const) {
    const api = chatAttachments(cid, async () => Response.json({ error }, { status }));
    const removal = api.remove(id, uncertain);
    if (absent) await removal;
    else await assert.rejects(removal, { status, message: error });
  }
});

test('an account change while reading a binary body prevents its display or download', async () => {
  for (const action of ['read', 'change', 'close'] as const) {
    let current = 'first';
    const lifetime = new AbortController();
    const request = accountRequest(current, lifetime.signal, async (url, init) => {
      assert.equal(url, '/api/orbit/attachments/file-1');
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer first');
      return new class extends Response {
        override async blob() {
          const result = await super.blob();
          if (action === 'change') current = 'second';
          if (action === 'close') lifetime.abort();
          return result;
        }
      }('sample');
    }, () => current);
    if (action === 'read') assert.equal(await (await attachmentBlob(id, request)).text(), 'sample');
    else await assert.rejects(attachmentBlob(id, request), { name: 'AbortError' });
  }
});
