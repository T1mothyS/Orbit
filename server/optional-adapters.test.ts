import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

function runFixture(root: string, hook: string, body: string, env: Record<string, string> = {}) {
  const script = `
    import { register } from 'node:module';
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import net from 'node:net';
    let external = 0;
    net.Socket.prototype.connect = globalThis.fetch = () => { external++; throw new Error('external connection forbidden'); };
    register(${JSON.stringify('data:text/javascript,' + encodeURIComponent(hook))});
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
