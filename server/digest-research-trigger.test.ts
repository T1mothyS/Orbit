import assert from 'node:assert/strict';
import test from 'node:test';
import { triggerWorkspaceResearch } from './digest-research-trigger.js';
import type { ResearchRun } from './digest-research-store.js';

const run: ResearchRun = {
  id: 'synthetic-run', userId: 'synthetic-user', candidateKey: 'synthetic-candidate',
  subjectKey: 'synthetic-subject', subjectTitle: 'Synthetic Subject', question: 'What changed?',
  eventRevisionId: null, status: 'pending', resultBody: null,
  createdAt: '2026-09-27T00:00:00.000Z', updatedAt: '2026-09-27T00:00:00.000Z',
  leaseUntil: null, attempts: 0,
};

test('D13 synthetic Workspace Agent trigger sends a bounded request and treats 202 as queued only', async () => {
  let calls = 0;
  const fakeSend: typeof fetch = async (input, init) => {
    calls++;
    assert.equal(String(input), 'https://api.chatgpt.com/v1/workspace_agents/agtch_synthetic/trigger');
    assert.equal(init?.method, 'POST');
    assert.equal((init?.headers as Record<string, string>)['Idempotency-Key'], run.id);
    assert.match(String(init?.body), /What changed/);
    assert.doesNotMatch(String(init?.body), /synthetic-user/);
    return new Response(JSON.stringify({ conversation_url: 'https://chatgpt.com/c/synthetic', agent_trigger_run_id: 'apirun_synthetic' }), { status: 202 });
  };
  const result = await triggerWorkspaceResearch(run, { triggerId: 'agtch_synthetic', accessToken: 'synthetic-token' }, fakeSend);
  assert.deepEqual(result, { conversationUrl: 'https://chatgpt.com/c/synthetic', agentRunId: 'apirun_synthetic' });
  assert.equal(calls, 1);
  await assert.rejects(() => triggerWorkspaceResearch(run, { triggerId: 'agtch_synthetic', accessToken: 'synthetic-token' },
    async () => new Response('{}', { status: 401 })), /HTTP 401/);
  await assert.rejects(() => triggerWorkspaceResearch(run, { triggerId: 'agtch_synthetic', accessToken: 'synthetic-token' },
    async () => new Response('{}', { status: 202 })), /回执无效/);
  await assert.rejects(() => triggerWorkspaceResearch(run, { triggerId: '', accessToken: '' }, fakeSend), /未配置/);
  assert.equal(calls, 1);
});

for (const step of ['headers', 'body']) {
  test(`research ${step} timeout leaves acceptance unknown without a second POST`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { setImmediate: nextTurn } = await import('node:timers/promises');
    let calls = 0, discarded = 0, signal!: AbortSignal, finish!: (r: Response) => void;
    const stream = new ReadableStream({ cancel() { discarded++; return new Promise(() => {}); } });
    const response = new Response(stream, { status: 202 });
    let outcome = 'pending';
    const job = triggerWorkspaceResearch(run, { triggerId: 'agtch_synthetic', accessToken: 'synthetic' }, async (_, init) => {
      signal = init!.signal!; calls++;
      return new Promise(resolve => { finish = resolve; });
    }).then(() => { outcome = 'accepted'; }, error => { outcome = error.message; });
    t.mock.timers.tick(14_999);
    if (step === 'body') finish(response);
    await nextTurn();
    assert.equal(outcome, 'pending');
    t.mock.timers.tick(1); await nextTurn();
    assert.match(outcome, /超时.*未知/);
    assert(signal.aborted);
    if (step === 'headers') finish(response);
    await job; await nextTurn();
    assert.equal(stream.locked, false);
    assert.equal(discarded, 1);
    assert.equal(calls, 1);
  });
}

test('the research probe refuses redirects, excessive or malformed receipts and releases HTTP errors', async () => {
  const config = { triggerId: 'agtch_synthetic', accessToken: 'synthetic' };
  let discarded = 0, policy: string | undefined;
  await assert.rejects(triggerWorkspaceResearch(run, config, async (_, init) => {
    policy = init?.redirect;
    return new Response(new ReadableStream({ cancel() { discarded++; } }), { status: 403 });
  }), /HTTP 403/);
  assert.equal(policy, 'error');
  assert.equal(discarded, 1);
  for (const body of [null, 'invalid fixture', JSON.stringify({ conversation_url: 'https://chatgpt.com/c/' + 'x'.repeat(65536) })]) {
    await assert.rejects(triggerWorkspaceResearch(run, config, async () => new Response(body, { status: 202 })), /回执无效/);
  }
});

test('research receipts retain Response.json handling of a single UTF-8 byte order mark', async () => {
  const config = { triggerId: 'agtch_synthetic', accessToken: 'synthetic' };
  const receipt = JSON.stringify({ conversation_url: 'https://chatgpt.com/c/synthetic' });
  const send = (count: number) => async () => new Response('\uFEFF'.repeat(count) + receipt, { status: 202 });
  assert.deepEqual(await triggerWorkspaceResearch(run, config, send(1)), {
    conversationUrl: 'https://chatgpt.com/c/synthetic', agentRunId: null,
  });
  await assert.rejects(triggerWorkspaceResearch(run, config, send(2)), /回执无效/);
});
