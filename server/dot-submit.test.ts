import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import bcrypt from 'bcryptjs';

const userId = 'dot-owner';
const email = 'owner@example.org';
const hash = (text: string) => createHash('sha256').update(text);
Object.assign(process.env, {
  DATA_DIR: createTemporaryFixture('orbit-dot-submit-'), APP_URL: 'http://127.0.0.1:0',
  APP_ENV: 'development', NODE_ENV: 'test', SMTP_PASS: 'fake', ORBIT_DOT_USER: userId,
  DOT_OWNER_MAIL_HASH: hash(email).digest('hex'), ORBIT_DOT_DAILY: 'false',
});
const db = await import('./db.js');
const store = await import('./activity-store.js');
const oauth = await import('./daily-report-cloud-auth.js');
const { callTool, handleJsonRpc } = await import('./daily-report-cloud-mcp.js');
const { DOT_DAILY_SCOPE, DOT_DAILY_TOOL } = await import('./dot-daily.js');
const { localDate } = await import('./dot-once.js');
const { processNotificationQueue } = await import('./notification-service.js');
const { setEmailTransportForTests } = await import('./email-service.js');

test('Dot 交稿权限隔离、续期、撤权、两期独立消费与投递前复核', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T09:00:00+08:00') });
  await db.initDb();
  await store.initActivityDb();
  const now = new Date().toISOString();
  for (const id of [userId, 'other']) {
    db.createUser({ id, email: id === userId ? email : 'other@example.org', password_hash: bcrypt.hashSync('fixture', 4),
      role: 'user', disabled: 0, created_at: now, updated_at: now });
  }
  const settings = { id: 'dot-pref', user_id: userId, enabled: 0, hour: 8, minute: 0,
    daily_report_delivery_sources: '["cloud"]', created_at: now, updated_at: now };
  db.upsertReminder({ ...settings, report_email_enabled: 0 });
  const sent: string[] = [];
  setEmailTransportForTests({ async sendMail(mail) {
    assert.equal(mail.to, email);
    assert.match(String(mail.text), /合成样稿/);
    sent.push(String(mail.subject));
    return { accepted: [email], envelope: { to: [email] } };
  } });
  const redirect_uri = 'https://chatgpt.example/callback';
  const { client_id } = oauth.registerDailyReportCloudClient({ client_name: 'Dot fixture', redirect_uris: [redirect_uri] });
  const resource = oauth.dailyReportCloudResource();
  const code_verifier = 'x'.repeat(43);
  const authorize = (scope: string) => oauth.createDailyReportCloudAuthorizationRequest({
    client_id, redirect_uri, resource, scope, response_type: 'code',
    code_challenge: hash(code_verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  const scope = DOT_DAILY_SCOPE + ' offline_access';
  assert.throws(() => authorize(scope));
  process.env.ORBIT_DOT_DAILY = 'true';
  assert.throws(() => authorize(scope + ' daily_report:read_mail'));
  const { requestId, csrfToken } = authorize(scope);
  assert.equal(oauth.completeDailyReportCloudLogin(requestId, csrfToken, 'other@example.org', 'fixture'), false);
  assert.ok(oauth.completeDailyReportCloudLogin(requestId, csrfToken, email, 'fixture'));
  const code = new URL(oauth.approveDailyReportCloudAuthorization(requestId, csrfToken, true)).searchParams.get('code');
  const token = oauth.exchangeDailyReportCloudAuthorizationCode({ client_id, redirect_uri, resource, code_verifier, code, grant_type: 'authorization_code' });
  const refresh = { client_id, resource, grant_type: 'refresh_token', refresh_token: token.refresh_token };
  t.mock.timers.tick(16 * 60_000);
  assert.equal(oauth.authenticateDailyReportCloudAccessToken(token.access_token), null);
  assert.throws(() => oauth.refreshDailyReportCloudAccessToken({ ...refresh, scope: 'daily_report:publish' }));
  const fresh = oauth.refreshDailyReportCloudAccessToken(refresh);
  const auth = oauth.authenticateDailyReportCloudAccessToken(fresh.access_token)!;
  const list = await handleJsonRpc({ jsonrpc: '2.0', method: 'tools/list', id: 1 }, auth);
  assert.deepEqual((list!.result as {tools: {name: string}[]}).tools.map(t => t.name), [DOT_DAILY_TOOL]);
  await assert.rejects(callTool(auth, 'daily_report.read_mail', {}));
  await assert.rejects(callTool({ ...auth, scopes: ['daily_report:publish'] }, DOT_DAILY_TOOL, {}));
  const draft = () => ({ date: localDate(Date.now()), items: [{ title: '合成样稿', why: '验证', summary: '技术动态',
    publisher: '测试', url: 'https://news.synthetic.org/research', published_at: new Date().toISOString() }] });
  const submit = (input: unknown) => callTool(auth, DOT_DAILY_TOOL, input);
  await assert.rejects(submit({ ...draft(), to: 'other@example.org' }));
  await assert.rejects(submit({ ...draft(), date: '2026-12-25' }));
  assert.equal((await submit(draft())).status, 'SAVED');
  assert.equal(store.listNotifications(userId, {}).length, 0);
  db.upsertReminder({ ...settings, report_email_enabled: 1 });
  const first = draft();
  assert.equal((await submit(first)).status, 'QUEUED');
  assert.equal((await submit(first)).status, 'ALREADY_RESERVED');
  assert.equal((await submit({ ...first, items: [{ ...first.items[0], title: '合成样稿修订' }] })).status, 'ALREADY_RESERVED');
  assert.equal(store.listNotifications(userId, {}).length, 1);
  assert.equal(store.listNotifications('other', {}).length, 0);
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.equal((await processNotificationQueue()).sent, 0);
  t.mock.timers.tick(86_400_000);
  await assert.rejects(submit(first));
  const next = oauth.refreshDailyReportCloudAccessToken(refresh);
  const second = oauth.authenticateDailyReportCloudAccessToken(next.access_token)!;
  assert.equal((await callTool(second, DOT_DAILY_TOOL, draft())).status, 'QUEUED');
  oauth.revokeDailyReportCloudToken(next.access_token);
  oauth.revokeDailyReportCloudToken(next.refresh_token);
  assert.equal(oauth.authenticateDailyReportCloudAccessToken(next.access_token), null);
  assert.throws(() => oauth.refreshDailyReportCloudAccessToken(refresh));
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.deepEqual(sent, ['AI 与科技日报 · 2026-12-26', 'AI 与科技日报 · 2026-12-27']);
  t.mock.timers.tick(86_400_000);
  const { submitDot } = await import('./dot-submit.js');
  assert.equal(submitDot(userId, draft()).status, 'QUEUED');
  db.upsertReminder({ ...settings, report_email_enabled: 1, reminder_email: 'changed@example.org' });
  assert.equal((await processNotificationQueue()).sent, 0);
  assert.equal(sent.length, 2);
  assert.equal(store.listNotifications(userId, { status: 'suppressed' }).length, 1);
});
