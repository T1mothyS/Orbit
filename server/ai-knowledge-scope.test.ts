import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import initSqlJs from 'sql.js';
import type { ProviderRequest } from './ai-provider-contract.js';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

// Keep these real queue requests in their own app with the normal per-IP limits.
Object.assign(process.env, {
  DATA_DIR: createTemporaryFixture('orbit-knowledge-scope-'), NODE_ENV: 'test', APP_ENV: 'development',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false',
  SMTP_PASS: '', IMAP_PASS: '', BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const store = await import('./orbit-store.js');
const { workBuddyProvider } = await import('./ai-provider-workbuddy.js');

test('a library opt-out blocks searches, tools and previous source metadata for this request only', async t => {
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/api/orbit/requests';
  const stamp = new Date().toISOString();
  const user = db.createUser({ id: 'knowledge-owner', email: 'owner@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
  db.upsertUserApiKey({ id: randomUUID(), user_id: user.id, api_key: 'synthetic-only', base_url: null,
    created_at: stamp, updated_at: stamp });
  const cid = store.createConversation(user.id, '本轮检索范围').id;
  const entry = randomUUID(), note = randomUUID();
  const title = 'HiddenLibraryTitle', snippet = 'HiddenLibrarySnippet', keyword = '弹簧标定专有词';
  db.createLibraryEntry({ id: entry, user_id: user.id, kind: 'article', type: 'knowledge', slug: title,
    source_id: title, title, content: keyword + snippet, summary: keyword + snippet, tags_json: '[]', status: 'active',
    source_type: 'local', source_ref: null, source_url: null, metadata_json: '{}', relations_json: '[]', content_hash: title,
    created_at: stamp, updated_at: stamp, published_at: stamp, archived_at: null });
  db.createNoteItem({ id: note, user_id: user.id, content: 'VisibleNote', is_optimized: 0, optimization_count: 0,
    optimization_previous_content: null, content_revision: 0, completed: 0, completed_at: null, color: 'neutral',
    linked_schedule_ids: '[]', created_at: stamp, updated_at: stamp });

  const { Database } = await initSqlJs();
  const prepare = Database.prototype.prepare;
  let reads = 0, prompt = '', tools: string[] = [];
  t.mock.method(Database.prototype, 'prepare', function (this: InstanceType<typeof Database>, ...args: Parameters<typeof prepare>) {
    if (/\bFROM\s+library_entries\b/i.test(args[0])) reads++;
    return prepare.apply(this, args);
  });
  t.mock.method(workBuddyProvider, 'generate', async (req: ProviderRequest) => {
    prompt = JSON.stringify([req.instructions, req.input]);
    tools = req.tools?.map(tool => tool.name) ?? [];
    return JSON.stringify({ reply: '普通对话保留[知识:' + entry + ']', knowledgeSourceIds: [entry] });
  });
  async function ask(text: string, enabled: boolean, extra: { contextScopes?: string[]; knowledgeScope?: boolean } = {}) {
    reads = 0;
    prompt = '';
    tools = [];
    const requestId = randomUUID();
    const response = await fetch(url, {
      method: 'POST', headers: { Authorization: 'Bearer ' + api.signUserToken(user), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, conversationId: cid, requestId, ...extra }),
    });
    assert.equal(response.status, 202);
    await response.arrayBuffer();
    let row = store.getRequest(user.id, requestId)!;
    for (let i = 0; i < 400 && ['queued', 'running'].includes(row.state); i++) {
      await wait(20);
      row = store.getRequest(user.id, requestId)!;
    }
    assert.equal(row.state, 'completed');
    const reply = JSON.parse(row.result!);
    assert.equal(tools.includes('knowledge'), enabled);
    assert.equal(reads > 0, enabled);
    assert.ok(prompt.includes(text));
    for (const value of [title, snippet, entry]) assert.equal(prompt.includes(value), enabled);
    assert.deepEqual(reply.knowledgeSources.map((item: { id: string }) => item.id), enabled ? [entry] : []);
    assert.equal(reply.reply, enabled ? '普通对话保留[1]' : '普通对话保留');
    return JSON.parse(row.body);
  }

  store.setAiPreference(user.id, false);
  await ask('搜索' + keyword + '，不读取知识库', false);
  assert.ok(tools.includes('search'));
  await ask('请参考知识库中的' + keyword, true);
  store.setAiPreference(user.id, true);
  const frozen = await ask('这篇，请联网搜索' + keyword + '，不要参考我的知识库', false, { contextScopes: ['library', 'note'] });
  assert.deepEqual(frozen.contextScopes, ['library', 'note']);
  assert.ok(tools.includes('search') && prompt.includes('VisibleNote') && prompt.includes('普通对话保留'));
  assert.equal((await ask('这篇，不要从知识库查' + keyword, false, { knowledgeScope: true })).knowledgeScope, true);
  await ask("Don't use the Knowledge Library. " + keyword, false);
  await ask("Don't use my knowledge base. " + keyword, false);
  assert.equal(store.getAiPreference(user.id), true);
  const round = store.requestExecution(store.getRequest(user.id, frozen.requestId)!).roundStartedAt;
  assert.deepEqual(store.previousKnowledgeIds(user.id, cid, round), [entry]);
  await ask('解释' + keyword, true);
});
