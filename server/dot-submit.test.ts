import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';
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
const { callTool, handleJsonRpc, createDailyReportCloudMcpRouter } = await import('./daily-report-cloud-mcp.js');
const { DOT_DAILY_SCOPE, DOT_DAILY_TOOL, DOT_PREFLIGHT_TOOL } = await import('./dot-daily.js');
const { localDate } = await import('./dot-once.js');
const { processNotificationQueue } = await import('./notification-service.js');
const { setEmailTransportForTests } = await import('./email-service.js');

await db.initDb();
await store.initActivityDb();
const now = new Date().toISOString();
for (const id of [userId, 'other']) {
  db.createUser({ id, email: id === userId ? email : 'other@example.org', password_hash: bcrypt.hashSync('fixture', 4),
    role: 'user', disabled: 0, created_at: now, updated_at: now });
}

test('Dot 交稿权限隔离、续期、撤权、两期独立消费与投递前复核', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T09:00:00+08:00') });
  const now = new Date().toISOString();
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
  const resource = oauth.dotDailyResource();
  const authenticate = (token: string) => oauth.authenticateDailyReportCloudAccessToken(token, [], resource);
  const app = express();
  app.use(oauth.createDailyReportCloudOAuthRouter());
  app.use('/mcp', createDailyReportCloudMcpRouter());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port;
  const listTools = (path: string, token: string) => fetch(base + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const code_verifier = 'x'.repeat(43);
  const authorize = (scope: string) => oauth.createDailyReportCloudAuthorizationRequest({
    client_id, redirect_uri, resource, scope, response_type: 'code',
    code_challenge: hash(code_verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  const scope = DOT_DAILY_SCOPE + ' offline_access';
  assert.throws(() => authorize(scope));
  process.env.ORBIT_DOT_DAILY = 'true';
  const challenge = await listTools('/mcp/dot', 'invalid');
  assert.equal(challenge.status, 401);
  assert.match(challenge.headers.get('WWW-Authenticate')!, /protected-resource\/mcp\/dot/);
  const metadata = await (await fetch(base + '/.well-known/oauth-protected-resource/mcp/dot')).json();
  assert.equal(metadata.resource, resource);
  assert.equal(metadata.scopes_supported.join(' '), scope);
  assert.throws(() => authorize('daily_report:publish'));
  assert.throws(() => authorize(scope + ' daily_report:read_mail'));
  const { requestId, csrfToken } = authorize(scope);
  assert.equal(oauth.completeDailyReportCloudLogin(requestId, csrfToken, 'other@example.org', 'fixture'), false);
  assert.ok(oauth.completeDailyReportCloudLogin(requestId, csrfToken, email, 'fixture'));
  const code = new URL(oauth.approveDailyReportCloudAuthorization(requestId, csrfToken, true)).searchParams.get('code');
  const token = oauth.exchangeDailyReportCloudAuthorizationCode({ client_id, redirect_uri, code_verifier, code, grant_type: 'authorization_code' });
  const refresh = { client_id, resource, grant_type: 'refresh_token', refresh_token: token.refresh_token };
  t.mock.timers.tick(16 * 60_000);
  assert.equal(authenticate(token.access_token), null);
  assert.throws(() => oauth.refreshDailyReportCloudAccessToken({ ...refresh, scope: 'daily_report:publish' }));
  assert.throws(() => oauth.refreshDailyReportCloudAccessToken({ ...refresh, resource: oauth.dailyReportCloudResource() }));
  const fresh = oauth.refreshDailyReportCloudAccessToken({ ...refresh, resource: undefined });
  const auth = authenticate(fresh.access_token)!;
  assert.equal((await listTools('/mcp', fresh.access_token)).status, 401);
  assert.equal((await listTools('/mcp/dot', fresh.access_token)).status, 200);
  const list = await handleJsonRpc({ jsonrpc: '2.0', method: 'tools/list', id: 1 }, auth);
  assert.deepEqual((list!.result as {tools: {name: string}[]}).tools.map(t => t.name), [DOT_PREFLIGHT_TOOL, DOT_DAILY_TOOL]);
  type LinkSchema = { pattern?: string; maxLength: number };
  type ToolSchema = {inputSchema: {properties: {items: {items: {properties: {
    sources: {items: {properties: {url: LinkSchema}}}
  }}}}}};
  const [diagnostic, formal] = (list!.result as {tools: ToolSchema[]}).tools
    .map(tool => tool.inputSchema.properties.items.items.properties.sources.items.properties.url);
  assert.equal(diagnostic.maxLength, 2048);
  assert.equal(diagnostic.pattern, undefined);
  assert.ok(formal.pattern);
  assert.equal(new RegExp(formal.pattern).test('https://news.synthetic.org/file.pdf#page=2'), false);
  await assert.rejects(callTool(auth, 'daily_report.read_mail', {}));
  await assert.rejects(callTool({ ...auth, scopes: ['daily_report:publish'] }, DOT_DAILY_TOOL, {}));
  const draft = () => ({ date: localDate(Date.now()), items: [{ title: '合成样稿', why: '验证', summary: '技术动态',
    publisher: '测试', url: 'https://news.synthetic.org/research', published_at: new Date().toISOString() }] });
  const submit = (input: unknown) => callTool(auth, DOT_DAILY_TOOL, input);
  const check = (input: unknown) => callTool(auth, DOT_PREFLIGHT_TOOL, input);
  await assert.rejects(callTool({ ...auth, userId: 'other' }, DOT_PREFLIGHT_TOOL, draft()), /DOT_DISABLED/);
  await assert.rejects(callTool({ ...auth, scopes: ['daily_report:publish'] }, DOT_PREFLIGHT_TOOL, draft()));
  const pdf = 'https://www.govinfo.gov/content/pkg/synthetic.pdf?part=2';
  const edition = (url: string) => ({ date: draft().date, items: Array.from({ length: 25 }, (_, i) => ({
    ...draft().items[0], title: '稿件' + i, url: 'https://news.synthetic.org/' + i,
    ...(i === 16 ? { sources: [{ publisher: '公报', url }] } : {}),
  })) });
  const path = 'items[16].sources[0].url';
  for (const fragment of ['#page=12', '#section', '#:~:text=private', '#']) {
    const bad = edition(pdf + fragment);
    assert.deepEqual(await check(bad), { status: 'INVALID', issues: [{ path, code: 'PUBLIC_HTTPS_WITHOUT_FRAGMENT' }] });
    await assert.rejects(submit(bad), /DOT_INVALID_EDITION/);
  }
  assert.deepEqual(await check(edition('https://news.synthetic.org/16')),
    { status: 'INVALID', issues: [{ path, code: 'DUPLICATE_SOURCE' }] });
  const extra = { ...draft().items[0], url: pdf + '#title', imageHints: { query: 'paper', page: pdf + '#picture' } };
  const invalid = await check({ ...draft(), items: [extra],
    closes: [{ symbol: 'HSI', date: draft().date, close: 123, url: pdf + '#close' }],
    marketNote: { text: '行情', publisher: '报社', url: pdf + '#market', published_at: now } });
  assert.deepEqual((invalid.issues as {path: string}[]).map(x => x.path).sort(),
    ['closes[0].url', 'items[0].imageHints.page', 'items[0].url', 'marketNote.url']);
  const duplicate = edition(pdf);
  duplicate.items[2].url = duplicate.items[0].url;
  assert.deepEqual(await check(duplicate), { status: 'INVALID', issues: [{ path: 'items[2].url', code: 'DUPLICATE_SOURCE' }] });
  const stale = edition(pdf);
  stale.items[4].published_at = new Date(Date.now() - 86400001).toISOString();
  assert.deepEqual(await check(stale), { status: 'INVALID', issues: [{ path: 'items[4].published_at', code: 'WINDOW' }] });
  const clean = edition(pdf);
  const rpc = await handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: DOT_PREFLIGHT_TOOL, arguments: clean } }, auth);
  assert.deepEqual((rpc!.result as {structuredContent: unknown}).structuredContent,
    { status: 'VALID', date: clean.date, count: 25 });
  assert.equal((await check(clean)).status, 'VALID');
  const unexpected = await check({ ...clean, privateUnknownField: 'not-allowed' });
  assert.deepEqual(unexpected, { status: 'INVALID', issues: [{ path: '$', code: 'unrecognized_keys' }] });
  const many = await check({ ...clean, items: clean.items.map(item => ({
    ...item, url: item.url + '#section', sources: [{ publisher: '公报', url: pdf + '#page=1' }],
  })) });
  assert.equal((many.issues as unknown[]).length, 32);
  assert.ok(!store.getDailyReportBySourceAndStatus(userId, clean.date, 'cloud', 'candidate'));
  assert.ok(!store.getDailyReport(userId, clean.date, 'cloud'));
  assert.equal(store.listNotifications(userId, {}).length, 0);
  assert.equal(sent.length, 0);
  await assert.rejects(submit({ ...draft(), to: 'other@example.org' }));
  await assert.rejects(submit({ ...draft(), date: '2026-12-25' }));
  assert.equal((await submit(draft())).status, 'SAVED');
  assert.equal(store.listNotifications(userId, {}).length, 0);
  db.upsertReminder({ ...settings, report_email_enabled: 1 });
  const first = draft();
  assert.equal((await submit(first)).status, 'QUEUED');
  assert.equal((await submit(first)).status, 'ALREADY_RESERVED');
  assert.equal((await submit({ ...first, items: [{ ...first.items[0], title: '合成样稿修订' }] })).status, 'ALREADY_RESERVED');
  const published = store.getDailyReport(userId, first.date, 'cloud');
  assert.ok(published?.emailNotificationId);
  assert.equal(published.markdown, store.getNotification(published.emailNotificationId, userId)?.body);
  assert.match(store.getDailyReportBySourceAndStatus(userId, first.date, 'cloud', 'candidate')!.markdown, /合成样稿修订/);
  const { publishDailyReport } = await import('./daily-report-service.js');
  await publishDailyReport(userId, first.date, '旧版合成测试', { source: 'cloud' });
  assert.equal(store.listNotifications(userId, {}).length, 1);
  assert.equal(store.listNotifications('other', {}).length, 0);
  assert.equal((await processNotificationQueue()).sent, 1);
  assert.equal((await processNotificationQueue()).sent, 0);
  t.mock.timers.tick(86_400_000);
  await assert.rejects(submit(first));
  const next = oauth.refreshDailyReportCloudAccessToken(refresh);
  const second = authenticate(next.access_token)!;
  assert.equal((await callTool(second, DOT_DAILY_TOOL, draft())).status, 'QUEUED');
  const overlap = oauth.refreshDailyReportCloudAccessToken(refresh);
  assert.ok(authenticate(next.access_token));
  oauth.revokeDailyReportCloudToken(overlap.access_token);
  oauth.revokeDailyReportCloudToken(next.refresh_token);
  assert.equal(authenticate(next.access_token), null);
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

test('同日正刊与显式加更可独立投递，重复请求不重发，邮件固定到对应版本', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T09:00:00+08:00') });
  const schedules = await import('./schedule-store.js');
  const reminders = await import('./reminder-store.js');
  const { createReportsReadRouter } = await import('./routes/reports-read.js');
  const { submitDot } = await import('./dot-submit.js');
  const { queueDailyReportEmail } = await import('./daily-report-service.js');
  await schedules.initScheduleDb();
  await reminders.initReminderDb();
  const date = '2026-12-30';
  const now = new Date().toISOString();
  process.env.ORBIT_DOT_DAILY = 'true';
  db.upsertReminder({id:'dot-pref',user_id:userId, enabled:0,hour:8,minute:0, reminder_email:email,
    report_email_enabled:1,daily_report_delivery_sources:'["cloud"]', created_at:now,updated_at:now});
  for (const owner of [userId,'other']) schedules.createSchedule({id:'todo-'+owner,user_id:owner,calendar_id:'personal',type:'todo',
    title:owner==='other'?'其他账号事项':'整理<样稿>',start_time:date+'T18:00:00',all_day:false,category:'work',
    priority:'medium',is_completed:false,is_repeated:false,reminders:[],is_high_risk:false});
  const draft = { date, items:[{title:'模型开放权重',summary:'新功能',why:'今天可以体验',publisher:'实验室',
    url:'https://news.synthetic.org/release',published_at:now}] };
  const update = {...draft,update:1};
  assert.throws(()=>submitDot('other',update),/DISABLED/);
  for (const n of [0,-1,1.2,100,'1']) assert.throws(()=>submitDot(userId,{...draft,update:n}),/INVALID/);
  const sent: Record<string,unknown>[] = [];
  setEmailTransportForTests({async sendMail(options){
    sent.push(options);
    return {accepted:[email],envelope:{to:[email]}};
  }});
  const first=submitDot(userId,update);
  assert.equal(first.status,'QUEUED');
  assert.equal(submitDot(userId,update).status,'ALREADY_RESERVED');
  assert.throws(()=>submitDot(userId,{...update,items:[{...draft.items[0],title:'冲突'}]}),/CONFLICT/);
  t.mock.timers.tick(1000);
  assert.equal(submitDot(userId,draft).status,'QUEUED');
  const latest=submitDot(userId,{...draft,update:2});
  assert.equal(latest.status,'QUEUED');
  assert.equal(store.getDailyReport(userId,date,'cloud')?.contentHash,latest.contentHash);
  assert.equal(submitDot(userId,draft).status,'ALREADY_RESERVED');
  assert.equal(store.receivedCloudEditions(userId,date).length,3);
  assert.throws(()=>queueDailyReportEmail(userId,date,{manual:true,source:'cloud'}),/RESEND_DISABLED/);
  assert.equal((await processNotificationQueue()).sent,3);
  assert.equal((await processNotificationQueue()).sent,0);
  assert.equal(sent.length,3);
  assert.equal(new Set(sent.map(m => m.messageId)).size, 3);
  for (const message of sent) assert.match(String(message.messageId), /^<[0-9a-f]{64}@notify\.orbit\.invalid>$/);
  for (const edition of store.receivedCloudEditions(userId,date)) {
    const receipt = store.notificationReceipt(edition.emailNotificationId!,userId)!;
    assert.equal(receipt.acceptedBy, 'smtp');
    assert.equal(receipt.attempts.length, 1);
    assert.ok(receipt.attempts[0].submittedAt);
    assert.equal(receipt.attempts[0].outcome, 'accepted');
    assert.equal(store.notificationReceipt(edition.emailNotificationId!, 'other'), null);
  }
  const letter=sent.find(m=>String(m.subject).endsWith('加更 1'))!;
  assert.match(String(letter.html),/整理&lt;样稿&gt;/);
  assert.match(String(letter.html),/未开启未读摘要/);
  assert.doesNotMatch(String(letter.html),/其他账号事项/);
  assert.match(String(letter.html),new RegExp('edition='+first.contentHash));
  assert.match(String(letter.html),/cid:hours@orbit/);
  assert.equal((letter.attachments as {content:Buffer}[])[0].content.readUInt32BE(0),0x89504e47);
  assert.ok(store.listNotifications(userId,{sourceId:date}).every(n=>!n.body.includes('整理')));
  const app=express();
  app.use(createReportsReadRouter({authenticate:(req,_res,next)=>{(req as any).user={userId:req.headers.other?'other':userId};next();}}));
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>{server.close()});
  await once(server,'listening');
  const addr=server.address();
  assert.ok(addr && typeof addr!=='string');
  const url='http://127.0.0.1:'+addr.port+'/api/daily-reports/'+date;
  const latestView=await (await fetch(url)).json();
  assert.equal(latestView.report.contentHash,latest.contentHash);
  assert.equal(latestView.reports.length,3);
  const link=url+'?edition='+first.contentHash;
  assert.equal((await (await fetch(link)).json()).report.dotUpdate,1);
  assert.equal((await fetch(link,{headers:{other:'true'}})).status,404);

  const next = submitDot(userId,{...draft,update:3});
  const id = store.getDailyReportCandidate(userId,date,'cloud',next.contentHash)!.emailNotificationId!;
  assert.equal(store.claimNotification(id),true);
  await store.initActivityDb();
  assert.equal(store.getNotification(id,userId)?.lastError,'process_interrupted');
  assert.equal(store.retryNotification(id,userId),null);
  assert.equal(store.retryNotification(id,userId,true),null);
  assert.equal(submitDot(userId,{...draft,update:3}).status,'ALREADY_RESERVED');
  assert.equal((await processNotificationQueue()).sent,0);

  // An SMTP response with a different envelope cannot confirm this issue.
  const log: unknown[] = [];
  setEmailTransportForTests({async sendMail(options) {
    sent.push(options);
    return { accepted: [email], envelope: { to: ['wrong@example.invalid'] } };
  }});
  const uncertain = submitDot(userId, { ...draft, update: 4 });
  const held = store.getDailyReportCandidate(userId, date, 'cloud', uncertain.contentHash)!.emailNotificationId!;
  assert.equal((await processNotificationQueue((...args) => log.push(args))).failed, 1);
  const proof = store.notificationReceipt(held, userId)!;
  assert.equal(proof.acceptedAt, null);
  assert.deepEqual(proof.attempts.map(a => a.outcome), ['unknown']);
  assert.deepEqual(proof.actions, ['review']);
  assert.ok(proof.attempts[0].submittedAt);
  assert.equal(proof.nextRetryAt, null);
  assert.equal(store.retryNotification(held, userId, true), null);
  assert.equal(submitDot(userId, { ...draft, update: 4 }).status, 'ALREADY_RESERVED');
  await store.initActivityDb();
  assert.equal((await processNotificationQueue()).claimed, 0);
  assert.equal(sent.length, 4);
  for (const value of [email, 'wrong@example.invalid', String(sent[3].messageId), draft.items[0].summary]) {
    assert.ok(!JSON.stringify(log).includes(value));
  }
});
