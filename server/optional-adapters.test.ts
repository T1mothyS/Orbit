import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

function runFixture(root: string, hook: string, body: string, env: Record<string, string> = {}, setup = '') {
  const script = `
    import { register } from 'node:module';
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import net from 'node:net';
    let external = 0;
    net.Socket.prototype.connect = globalThis.fetch = () => { external++; throw new Error('external connection forbidden'); };
    register(${JSON.stringify('data:text/javascript,' + encodeURIComponent(hook))});
    ${setup}
    const { initializeServer } = await import('./server/application.ts');
    await initializeServer();
    const db = await import('./server/db.ts');
    const now = new Date().toISOString();
    const owner = 'fixture-owner';
    db.createUser({ id: owner, email: 'optional@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0,
      created_at: now, updated_at: now });
    const { readUserMail, saveUserMailAccount, deleteUserMailAccount } = await import('./server/user-mail-service.ts');
    const { pollEmailImports } = await import('./server/email-import-service.ts');
    const { orbitAiProvider } = await import('./server/ai-provider-registry.ts');
    const { sendQueuedNotificationEmail } = await import('./server/email-service.ts');
    const { getAvailableModels } = await import('./server/ai-credentials.ts');
    ${body}
    assert.equal(external, 0);
  `;
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    encoding: 'utf8', timeout: 45_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: root, TMPDIR: root, HOME: root,
      NODE_ENV: 'test', APP_ENV: 'development', BACKGROUND_JOBS_ENABLED: 'false', DATA_DIR: path.join(root, 'data'),
      ...env },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr.slice(-1200));
}

test('optional model and mail engines are unnecessary for cold boot and disabled accounts', () => {
  const root = createTemporaryFixture('orbit-optionals-');
  const log = path.join(root, 'loads.txt');
  const hook = `
    import { appendFileSync } from 'node:fs';
    export async function resolve(name, context, next) {
      if (['@tencent-ai/agent-sdk', 'imapflow', 'mailparser', 'nodemailer'].includes(name)) {
        appendFileSync(${JSON.stringify(log)}, name + '\\n');
        throw new Error('synthetic missing dependency');
      }
      return next(name, context);
    }
  `;
  runFixture(root, hook, `
    const request = { userId: owner, input: [], instructions: '', model: 'synthetic' };
    assert.equal((await readUserMail(owner)).status, 'UNAVAILABLE');
    assert.equal((await pollEmailImports({})).status, 'unconfigured');
    await assert.rejects(orbitAiProvider('workbuddy').generate(request), /请先配置/);
    let submissions = 0;
    const send = () => sendQueuedNotificationEmail('fixture@example.invalid', '合成标题', '测试',
      () => { submissions++; return 'fixture'; });
    await assert.rejects(send(), /SMTP_PASS/);
    assert.equal(fs.existsSync(${JSON.stringify(log)}), false, 'disabled paths must not try to load engines');

    process.env.IMAP_USER = 'preview@example.invalid';
    process.env.IMAP_PASS = 'synthetic-only';
    for (let i = 0; i < 2; i++) {
      const poll = await pollEmailImports({});
      assert.equal(poll.status, 'error');
      assert.doesNotMatch(poll.message, /synthetic|missing dependency/);
    }
    process.env.SMTP_PASS = 'synthetic-only';
    await assert.rejects(send(), error => error.code === 'OPTIONAL_MODULE_UNAVAILABLE');
    assert.equal(submissions, 0, 'an unavailable transport cannot consume the handoff');
    db.upsertUserApiKey({ id: 'optional', user_id: owner, api_key: 'synthetic-only', base_url: null, created_at: now, updated_at: now });
    await assert.rejects(getAvailableModels(owner, db.getUserApiKey(owner)), error => error.code === 'OPTIONAL_MODULE_UNAVAILABLE');
    await assert.rejects(orbitAiProvider('workbuddy').generate(request), error => error.code === 'INTERNAL' && error.stage === 'provider-load');
    assert.equal(db.getUserById(owner).id, owner);
  `);

  const loads = readFileSync(log, 'utf8').trim().split('\n');
  for (const dependency of ['imapflow', 'mailparser', 'nodemailer', '@tencent-ai/agent-sdk']) assert.ok(loads.includes(dependency));
});


function runTransportFixture(body: string) {
  const root = createTemporaryFixture('orbit-http-optional-');
  const startup = `
    const { default: Module, syncBuiltinESMExports } = await import('node:module');
    const original = Module.createRequire;
    let loads = 0, mode = 'missing', cancel;
    Module.createRequire = where => new Proxy(original(where), {
      apply(target, self, args) {
        if (args[0] !== 'undici') return Reflect.apply(target, self, args);
        loads++;
        if (mode === 'missing') throw new Error('mock-path-with-private-details');
        if (mode === 'incomplete') return {};
        if (mode === 'bad-agent') return { Agent: class { constructor() { throw Error('mock-path-with-private-details'); } } };
        const transport = Reflect.apply(target, self, args);
        if (mode === 'proxy-only') return { ProxyAgent: transport.ProxyAgent };
        cancel?.abort();
        return transport;
      },
    });
    syncBuiltinESMExports();
  `;
  const address = 'http://127.0.0.1:1';
  const hook = `
    export function resolve(name, ctx, next) {
      if (name === 'undici') throw Error('unexpected module import');
      return next(name, ctx);
    }
  `;
  runFixture(root, hook, body, { ORBIT_OPENAI_PROXY_URL: address, ORBIT_GEMINI_PROXY_URL: address }, startup);
}

test('optional HTTP transport stays cold until a configured proxy or validated media fetch needs it', () => {
  runTransportFixture(`
    const { openAIFetch } = await import('./server/openai-fetch.ts');
    const { requestByok } = await import('./server/ai-byok-transport.ts');
    const { controlledMediaFetch } = await import('./server/daily-report-media-service.ts');
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/openai/models');
    const open = 'https://api.openai.com/v1/models';
    let submissions = 0;
    const generate = signal => requestByok(url, 'fixture', signal, undefined, undefined, () => {
      submissions++; throw new Error('stop at synthetic handoff');
    });
    const cancelled = AbortSignal.abort();
    await assert.rejects(generate(cancelled), { name: 'AbortError' });
    await assert.rejects(openAIFetch(open, { signal: cancelled }), { name: 'AbortError' });
    await assert.rejects(openAIFetch(new Request(open, { signal: cancelled })), { name: 'AbortError' });
    const lookup = async () => [{ address: '8.8.8.8', family: 4 }];
    const media = fetcher => controlledMediaFetch('https://images.example.invalid/file.png', { lookup, fetcher });
    await assert.rejects(controlledMediaFetch('http://127.0.0.1/file.png'), { code: 'SSRF_BLOCKED' });
    const savedProxy = process.env.ORBIT_OPENAI_PROXY_URL;
    const offline = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      assert.equal(input, open);
      assert.equal(init?.dispatcher, undefined);
      return new Response('direct');
    };
    delete process.env.ORBIT_OPENAI_PROXY_URL;
    assert.equal(await (await openAIFetch(open)).text(), 'direct');
    process.env.ORBIT_OPENAI_PROXY_URL = 'invalid';
    await assert.rejects(openAIFetch(open), /ORBIT_OPENAI_PROXY_URL/);
    process.env.ORBIT_OPENAI_PROXY_URL = savedProxy;
    globalThis.fetch = offline;
    assert.equal(loads, 0, 'cold start, cancellation and blocked media must not need a dispatcher');

    for (mode of ['missing', 'incomplete']) {
      const before = loads;
      for (const [request, code] of [
        [() => openAIFetch(open), 'OPTIONAL_MODULE_UNAVAILABLE'],
        [() => generate(new AbortController().signal), 'INTERNAL'],
        [() => media(), 'FETCH_ERROR'],
      ]) {
        await assert.rejects(request(), error => {
          assert.equal(error.code, code);
          if (code === 'INTERNAL') assert.equal(error.stage, 'provider-load');
          assert.doesNotMatch(error.message, /fixture|127[.]0[.]0[.]1|mock-path|incomplete|node_modules/);
          return true;
        });
      }
      assert.ok(loads > before);
      assert.equal(submissions, 0);
      assert.equal(external, 0);
      assert.equal(db.getUserById(owner).id, owner);
    }

    mode = 'bad-agent';
    await assert.rejects(media(), error => {
      assert.equal(error.code, 'FETCH_ERROR');
      assert.doesNotMatch(error.message, /mock-path/);
      return true;
    });
    mode = 'proxy-only';
    await assert.rejects(generate(new AbortController().signal), { code: 'INTERNAL', stage: 'provider-load' });
    assert.equal(submissions, 0, 'proxy alone cannot submit a request');
    mode = 'available';
    cancel = new AbortController();
    await assert.rejects(generate(cancel.signal), { name: 'AbortError' });
    assert.equal(submissions, 0);
    cancel = new AbortController();
    await assert.rejects(openAIFetch(open, { signal: cancel.signal }), { name: 'AbortError' });
    assert.equal(external, 0);
    cancel = undefined;
    let proxy, mediaAgent;
    globalThis.fetch = async (input, init) => {
      assert.equal(input, open);
      assert.equal(init.redirect, 'error');
      proxy = init.dispatcher;
      return new Response('ok');
    };
    await openAIFetch(open);
    assert.equal(typeof proxy.dispatch, 'function');
    const previous = proxy;
    await openAIFetch(open);
    assert.equal(proxy, previous);
    await assert.rejects(generate(new AbortController().signal));
    assert.equal(submissions, 1);
    await assert.rejects(media(async (_, init) => {
      mediaAgent = init.dispatcher;
      assert.equal(init.redirect, 'manual');
      return new Response(null, { status: 404 });
    }), { code: 'HTTP_ERROR' });
    assert.equal(mediaAgent.destroyed, true);
    await proxy.close();
  `);
});

test('ChatGPT usage starts after proxy setup and counts each submitted attempt once', () => {
  runTransportFixture(`
    const { generateChatGPT } = await import('./server/ai-provider-chatgpt.ts');
    const { queryOne } = await import('./server/database/connection.ts');
    const request = { userId: owner, model: 'synthetic', input: [], instructions: '' };
    const generateChat = (extra = {}, fetcher) => generateChatGPT({ ...request, ...extra }, 'fixture', fetcher);
    const usage = () => ({
      events: queryOne('SELECT COUNT(*) AS count FROM orbit_ai_usage_events WHERE user_id=?', [owner]).count,
      monthly: queryOne('SELECT COALESCE(SUM(requests),0) AS count FROM orbit_ai_usage_connections_monthly WHERE user_id=?', [owner]).count,
    });
    const empty = { events: 0, monthly: 0 };
    assert.deepEqual(usage(), empty);
    await assert.rejects(generateChat({ assertAuthorized() { throw Error('stale'); } }), /stale/);
    assert.equal(loads, 0);
    for (mode of ['missing', 'incomplete']) {
      await assert.rejects(generateChat(), { code: 'OPTIONAL_MODULE_UNAVAILABLE' });
      assert.deepEqual(usage(), empty);
    }
    mode = 'available';
    cancel = new AbortController();
    await assert.rejects(generateChat({ controller: cancel }), { name: 'AbortError' });
    assert.deepEqual(usage(), empty);
    cancel = undefined;
    assert.equal(external, 0);

    let calls = 0, proxy;
    globalThis.fetch = async (input, init) => {
      calls++;
      assert.equal(input, 'https://api.openai.com/v1/responses');
      assert.equal(init.redirect, 'error');
      proxy = init.dispatcher;
      assert.equal(typeof proxy.dispatch, 'function');
      if (calls === 1) throw new TypeError('synthetic network failure');
      const output = [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }];
      const event = { type: 'response.completed', response: { status: 'completed', output } };
      return new Response('data: ' + JSON.stringify(event) + '\\n\\n');
    };
    assert.equal(await generateChat(), 'ok');
    assert.equal(calls, 2);
    assert.deepEqual(usage(), { events: 2, monthly: 2 });
    assert.equal(queryOne("SELECT COUNT(*) AS count FROM orbit_ai_usage_events WHERE user_id=? AND status='error'", [owner]).count, 1);
    await proxy.close();
    await assert.rejects(generateChat({}, async () => { throw Error('synthetic adapter error'); }), /adapter error/);
    assert.deepEqual(usage(), { events: 3, monthly: 3 });
  `);
});

test('an optional module has one load with independent cancellation and bounded retries', async () => {
  const { optionalModule, OptionalModuleError } = await import('./runtime/optional-module.js');
  let attempts = 0;
  let finish!: (value: { id: number }) => void;
  const work = new Promise<{ id: number }>(resolve => { finish = resolve; });
  const load = optionalModule('合成适配器', () => { attempts++; return work; });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(load(controller.signal), { name: 'AbortError' });
  assert.equal(attempts, 0);
  const first = new AbortController();
  const pending = load(first.signal);
  const other = load();
  first.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  finish({ id: 1 });
  assert.equal(await other, await load());
  assert.equal(attempts, 1);
  await assert.rejects(load(controller.signal), { name: 'AbortError' });

  let finishLate!: (value: string) => void;
  const late = new Promise<string>(resolve => { finishLate = resolve; });
  let step = 0;
  const retry = optionalModule('合成适配器', async () => {
    step++;
    if (step === 1) throw Error('must remain internal');
    if (step === 2) return late;
    return 'available';
  }, 30);
  await assert.rejects(retry(), error => error instanceof OptionalModuleError
    && error.reason === 'load' && !error.message.includes('internal'));
  await assert.rejects(retry(), error => error instanceof OptionalModuleError && error.reason === 'timeout');
  assert.equal(await retry(), 'available');
  finishLate('obsolete');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(await retry(), 'available');
  assert.equal(step, 3);
});

test('a delayed import cannot win while the timeout callback is queued', async t => {
  const { optionalModule, OptionalModuleError } = await import('./runtime/optional-module.js');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  for (const scenario of ['just before', 'at deadline', 'after deadline', 'late rejection', 'queued start']) {
    let attempts = 0;
    let businesses = 0;
    const load = optionalModule('合成组件', async () => {
      attempts++;
      if (attempts === 1 && scenario !== 'queued start') {
        now += scenario === 'just before' ? 9_999 : scenario === 'at deadline' ? 10_000 : 10_001;
        if (scenario === 'late rejection') throw Error('internal');
      }
      return { attempt: attempts };
    });
    const run = async (signal?: AbortSignal) => {
      const component = await load(signal);
      businesses++;
      return component;
    };
    const first = run();
    const second = run(new AbortController().signal);
    if (scenario === 'queued start') now += 10_001;
    if (scenario === 'just before') {
      const [one, two] = await Promise.all([first, second]);
      assert.equal(one, two);
      assert.equal(one, await load());
      assert.equal(businesses, 2);
      assert.equal(attempts, 1);
      continue;
    }
    for (const waiting of [first, second]) {
      await assert.rejects(waiting, reason => reason instanceof OptionalModuleError
        && reason.reason === 'timeout' && !reason.message.includes('internal'), scenario);
    }
    assert.equal(businesses, 0);
    const started = scenario === 'queued start' ? 0 : 1;
    assert.equal(attempts, started, scenario);
    const fresh = await run();
    assert.equal(fresh.attempt, started + 1);
    assert.equal(fresh, await load());
    assert.equal(businesses, 1);
    assert.equal(attempts, started + 1);
  }
});

test('on-demand engines recheck access, share code only and preserve the SMTP handoff order', () => {
  const root = createTemporaryFixture('orbit-engines-');
  const engines = {
    '@tencent-ai/agent-sdk': `
      export function unstable_v2_createSession() {
        calls.push('session');
        return {
          getAvailableModels: async () => [{ modelId: 'glm-5.1' }],
          getAvailableModelsRaw: async () => [],
          close: () => calls.push('close'),
        };
      }
      export async function* query() {
        calls.push('query');
        yield { type: 'result', subtype: 'success', result: 'fixture reply' };
      }
      export function tool() {}
      export function createSdkMcpServer() {}
    `,
    imapflow: `
      export class ImapFlow {
        constructor(options) { calls.push('client:' + options.auth.user); }
        async connect() { calls.push('connect'); }
        async getMailboxLock() { return { release: () => calls.push('release') }; }
        async search() { return []; }
        async fetchAll() { return []; }
        async logout() { calls.push('logout'); }
      }
    `,
    mailparser: 'export async function simpleParser() { throw new Error("no messages"); }',
    nodemailer: `
      export default {
        createTransport() {
          calls.push('transport');
          return { async sendMail(message) {
            calls.push('sent:' + message.messageId);
            return { accepted: [message.to], rejected: [], pending: [], messageId: message.messageId };
          } };
        },
      };
    `,
  };
  const hook = `
    const engines = ${JSON.stringify(engines)};
    export async function resolve(name, context, next) {
      if (Object.hasOwn(engines, name)) {
        return { url: 'data:text/javascript,' + encodeURIComponent(engines[name]), shortCircuit: true };
      }
      return next(name, context);
    }
  `;
  runFixture(root, hook, `
    globalThis.calls = [];
    db.upsertUserApiKey({ id: 'engine', user_id: owner, api_key: 'synthetic-only', base_url: null,
      created_at: now, updated_at: now });
    const saved = db.getUserApiKey(owner);
    const provider = orbitAiProvider('workbuddy');
    const request = { userId: owner, input: [{ type: 'text', text: 'fixture' }], instructions: '',
      responseMode: 'text', model: 'glm-5.1', controller: new AbortController() };
    const directory = getAvailableModels(owner, saved);
    const query = provider.generate(request);
    const controller = new AbortController();
    const cancelled = provider.generate({ ...request, controller });
    controller.abort();
    db.upsertUserApiKey({ ...saved, updated_at: new Date(Date.now() + 500).toISOString(), api_key: 'synthetic-new' });
    await Promise.all([
      assert.rejects(directory, { code: 'AUTH' }),
      assert.rejects(query, { code: 'AUTH' }),
      assert.rejects(cancelled, { name: 'AbortError' }),
    ]);
    assert.deepEqual(calls, []);
    const current = db.getUserApiKey(owner);
    assert.equal((await getAvailableModels(owner, current))[0].modelId, 'glm-5.1');
    assert.equal((await getAvailableModels(owner, current))[0].modelId, 'glm-5.1');
    assert.equal(await provider.generate(request), 'fixture reply');
    assert.deepEqual(calls.splice(0), ['session', 'close', 'query']);

    const account = { username: 'reader@example.invalid', authCode: 'synthetic-only', enabled: true };
    saveUserMailAccount(owner, account);
    const read = readUserMail(owner);
    deleteUserMailAccount(owner);
    assert.equal((await read).status, 'UNAVAILABLE');
    assert.deepEqual(calls, []);
    saveUserMailAccount(owner, account);
    assert.equal((await readUserMail(owner)).status, 'OK');
    assert.equal((await pollEmailImports({})).status, 'no_match');
    assert.deepEqual(calls.splice(0), [
      'client:reader@example.invalid', 'connect', 'release', 'logout',
      'client:import@example.invalid', 'connect', 'release', 'logout',
    ]);

    const send = before => sendQueuedNotificationEmail('fixture@example.invalid', '合成', '正文', before);
    await assert.rejects(send(() => { calls.push('refused'); throw new Error('synthetic refusal'); }), /synthetic refusal/);
    const result = await send(() => { calls.push('confirmed'); return 'simulated'; });
    assert.deepEqual(result.accepted, ['fixture@example.invalid']);
    assert.deepEqual(calls, ['transport', 'refused', 'confirmed', 'sent:simulated']);
  `, {
    IMAP_USER: 'import@example.invalid', IMAP_PASS: 'synthetic-only', SMTP_PASS: 'synthetic-only',
    MAIL_CREDENTIALS_ENCRYPTION_KEY: 'test-only-mail-encryption-key',
  });
});

test('partial installations cannot report an empty inbox, expose loader details or consume a submission', () => {
  const root = createTemporaryFixture('orbit-partial-engines-');
  const hook = `
    export async function resolve(name, context, next) {
      const fixture = {
        imapflow: 'export class ImapFlow { constructor() { throw new Error("client must not be created"); } }',
        mailparser: 'export const simpleParser = undefined;',
        nodemailer: 'export default { createTransport() { throw new Error("private fixture detail"); } };',
        '@tencent-ai/agent-sdk': 'export const unstable_v2_createSession = undefined;',
      };
      if (Object.hasOwn(fixture, name)) return {
        url: 'data:text/javascript,' + encodeURIComponent(fixture[name]), shortCircuit: true,
      };
      return next(name, context);
    }
  `;
  runFixture(root, hook, `
    const poll = await pollEmailImports({});
    assert.equal(poll.status, 'error');
    assert.match(poll.message, /邮箱读取暂不可用/);
    db.upsertUserApiKey({ id: 'engine', user_id: owner, api_key: 'synthetic-only', base_url: null,
      created_at: now, updated_at: now });
    await assert.rejects(getAvailableModels(owner, db.getUserApiKey(owner)), { code: 'OPTIONAL_MODULE_UNAVAILABLE' });
    let submissions = 0;
    await assert.rejects(sendQueuedNotificationEmail('fixture@example.invalid', '合成', '正文', () => {
      submissions++;
      return 'unused';
    }), error => error.code === 'OPTIONAL_MODULE_UNAVAILABLE' && !error.message.includes('private'));
    assert.equal(submissions, 0);
  `, { IMAP_USER: 'import@example.invalid', IMAP_PASS: 'synthetic-only', SMTP_PASS: 'synthetic-only' });
});
