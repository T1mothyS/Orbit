import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import os from 'node:os';
import bcrypt from 'bcryptjs';
import { acceptDot, dotList, dotView, DOT_SCOPE, DOT_TOOL } from './dot-draft.js';

const root = createTemporaryFixture('orbit-dot-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV:'test', APP_ENV:'development', APP_URL:'http://127.0.0.1:0',
  BACKGROUND_JOBS_ENABLED:'false', DIGEST_V2_ENABLED:'true', DIGEST_SHADOW_ONLY:'true',
  ORBIT_DOT_LOCAL:'true', ORBIT_DOT_USERS:'alice,bob' });

const edition = {
  schema_version:'experiment/v1', mode:'local_validation_only', edition_id:'synthetic', edition_date:'2026-06-01',
  timezone:'Asia/Shanghai', window:{ start:'2026-05-30T08:00:00+08:00', end:'2026-06-01T08:00:00+08:00', date_only_policy:'标明日期' },
  summary:['合成摘要'], personal:{fictional:true,tasks:[]},
  items:Array.from({length:10},(_,i)=>({
    id:'story-'+i, category:'科技与互联网', title:'实验新闻 '+i, published_at:'2026-05-31', published_precision:'source_date',
    sources:[{name:'公开来源',url:'https://example.com/article/'+i,role:'primary'}],fact:'合成事实',abstract_zh:'摘要',
    analysis:'<img src=x onerror=alert(1)>',relevance:'帮助理解本地流程',priority:'中',keywords:['示例'],
    confidence:{level:'中',basis:'模拟'},image_url:null
  }))
};
test('strict format, smoke exception, validation without draft or fetch', () => {
  const dry = (e:unknown) => acceptDot('alice',{edition:e,dry_run:true});
  for (const [key, bad] of Object.entries({ DATA_DIR: os.tmpdir(), BACKGROUND_JOBS_ENABLED:'true', ANDROID_PUSH_ENABLED:'true',
    ORBIT_PROACTIVE_ENABLED:'true', TRUST_PROXY_HOPS:'1', APP_URL:'https://example.com' })) {
    const saved = process.env[key];
    process.env[key] = bad;
    assert.throws(()=>dry(edition),/DOT_DISABLED/);
    if (saved === undefined) delete process.env[key]; else process.env[key] = saved;
  }
  delete process.env.DATA_DIR;
  assert.throws(()=>dry(edition),/DOT_DISABLED/);
  process.env.DATA_DIR = root;
  delete process.env.ORBIT_DOT_LOCAL;
  assert.throws(()=>dry(edition),/DOT_DISABLED/);
  process.env.ORBIT_DOT_LOCAL='true';
  assert.equal(dry(edition).count,10);
  const smoke={...edition,items:edition.items.slice(0,3)};
  assert.equal(dry({...smoke,profile:'scheduled_smoke_test_3_items'}).count,3);
  for(const bad of [smoke,{...edition,profile:'scheduled_smoke_test_3_items'},{...edition,mode:'production'},
    {...edition,personal:{fictional:false,tasks:[]}}, {...edition,userId:'bob'}, {...edition,summary:['Bearer fake']},
    {...edition,items:[...edition.items,edition.items[0]]}]) assert.throws(()=>dry(bad));
  const source=edition.items[0].sources[0];
  for(const patch of [{published_at:'2026-01-01'}, {published_precision:'timestamp'}, {keywords:['a','a']},
    ...['http://example.com','https://127.0.0.1','https://example.com/?token=bad','https://example.com/article/1?utm_source=test']
      .map(url=>({sources:[{...source,url}]}))]){
    assert.throws(()=>dry({...edition,items:[{...edition.items[0],...patch},...edition.items.slice(1)]}));
  }
  assert.throws(()=>acceptDot('alice',{edition}));
  assert.throws(()=>acceptDot('unknown',{edition,dry_run:false}));
  assert.equal(dotList('alice').length,0);
});
test('V2 MCP OAuth, private shadow, no publish, no retried write', async t=>{
  const {checkDotStartup}=await import('./runtime/dot-local.js');
  checkDotStartup();
  const api=await import('./index.js');
  const db=await import('./db.js');
  const auth=await import('./daily-report-cloud-auth.js');
  await api.initializeServer();
  const email='alice@example.com', password='test-only-synthetic';
  const now=new Date().toISOString();
  db.createUser({id:'alice',email,password_hash:bcrypt.hashSync(password,4),role:'user',disabled:0,created_at:now,updated_at:now});
  assert.throws(checkDotStartup,/DOT_FRESH_DIRECTORY_REQUIRED/);
  const {createRuntime}=await import('./runtime/bootstrap.js');
  const runtime=createRuntime({app:api.app,initializeServer:async()=>{},runtimeConfig:{PORT:0,backgroundJobsEnabled:false},
    backgroundJobs:{start(){assert.fail()},async stop(){}},logServiceStarted(){}});
  const server=await runtime.start();
  assert.equal((server.address() as {address:string}).address,'127.0.0.1');
  t.after(async()=>{server.closeAllConnections();await runtime.stop()});
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  for(const headers of [{'X-Forwarded-For':'127.0.0.1'},{Forwarded:'for=127.0.0.1'},{Origin:'https://example.com'}] as Record<string,string>[]) {
    assert.equal((await fetch(origin+'/mcp',{method:'POST',headers})).status,403);
  }
  const redirect_uri='https://chatgpt.example/callback';
  const {client_id}=auth.registerDailyReportCloudClient({client_name:'Dot local',redirect_uris:[redirect_uri]});
  const code_verifier='a'.repeat(43);
  const params={client_id,redirect_uri,resource:'http://127.0.0.1:0/mcp',scope:DOT_SCOPE,response_type:'code',
    code_challenge:crypto.createHash('sha256').update(code_verifier).digest('base64url'),code_challenge_method:'S256'};
  assert.throws(()=>auth.createDailyReportCloudAuthorizationRequest({...params,scope:DOT_SCOPE+' offline_access'}));
  const {requestId,csrfToken}=auth.createDailyReportCloudAuthorizationRequest(params);
  assert.equal(auth.completeDailyReportCloudLogin(requestId,csrfToken,email,password),true);
  const code=new URL(auth.approveDailyReportCloudAuthorization(requestId,csrfToken,true)).searchParams.get('code');
  const token=auth.exchangeDailyReportCloudAuthorizationCode({client_id,code,redirect_uri,grant_type:'authorization_code',code_verifier,resource:params.resource});
  assert.equal(token.scope,DOT_SCOPE);assert.ok(!token.refresh_token);
  const rpc=async(name?:string,args?:unknown)=>{
    const r=await fetch(origin+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+token.access_token,'Content-Type':'application/json'},
      body:JSON.stringify({id:1,jsonrpc:'2.0',method:name?'tools/call':'tools/list',params:{name,arguments:args}})});
    assert.equal(r.status,200);
    return (await r.json() as any).result;
  };
  assert.deepEqual((await rpc()).tools.map((x:any)=>x.name),[DOT_TOOL]);
  for(const name of ['daily_report.publish_v2','daily_report.read_inputs_v2','daily_report.read_mail','daily_report.publish'])
    assert.equal((await rpc(name,{})).isError,true);
  const draft={edition,dry_run:false};
  const dry=(await rpc(DOT_TOOL,{...draft,dry_run:true})).structuredContent;
  assert.equal(dry.status,'VALIDATED');assert.equal(dotList('alice').length,0);
  const r=(await rpc(DOT_TOOL,draft)).structuredContent;
  assert.equal(r.status,'DRAFT_SAVED');assert.equal(r.contentHash,dry.contentHash);
  assert.equal((await rpc(DOT_TOOL,draft)).structuredContent.status,'ALREADY_SAVED');
  assert.equal((await rpc(DOT_TOOL,{...draft,edition:{...edition,summary:['changed']}})).isError,true);
  const repeated=(await rpc(DOT_TOOL,{...draft,edition:{...edition,edition_id:'new-id'}})).structuredContent;
  assert.equal(repeated.status,'ALREADY_SAVED');assert.equal(repeated.previewUrl,r.previewUrl);
  const alias={...edition,edition_id:'new-id'};
  assert.equal((await rpc(DOT_TOOL,{edition:{...alias,summary:['different']},dry_run:false})).isError,true);
  const tracked=structuredClone(alias);
  tracked.items[0].sources[0].url+='?utm_source=demo#hash';
  assert.equal((await rpc(DOT_TOOL,{edition:tracked,dry_run:false})).structuredContent.contentHash,r.contentHash);
  assert.equal((await rpc(DOT_TOOL,{...draft,userId:'bob'})).isError,true);
  assert.equal((await rpc(DOT_TOOL,{...draft,publish:true})).isError,true);
  const id=new URL(r.previewUrl,origin).searchParams.get('shadow')!;
  assert.equal(dotView('bob',edition.edition_date,id),null);
  assert.equal(dotView('alice','2026-06-02',id),null);
  const login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
  const bearer=(await login.json() as any).token;
  assert.ok(bearer);
  const apiRead=(url:string)=>fetch(origin+url,{headers:{Authorization:'Bearer '+bearer}});
  const detail='/api/daily-reports/'+edition.edition_date+'?shadow='+id;
  assert.equal((await fetch(origin+detail)).status,401);
  const other='bob@example.com';
  db.createUser({id:'bob',email:other,password_hash:bcrypt.hashSync(password,4),role:'user',disabled:0,created_at:now,updated_at:now});
  const second=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:other,password})});
  const btoken=(await second.json() as any).token;
  assert.ok(btoken);
  assert.equal((await fetch(origin+detail,{headers:{Authorization:'Bearer '+btoken}})).status,404);
  assert.equal((await fetch(origin+detail,{headers:{Authorization:'Bearer '+token.access_token}})).status,401);
  const view=(await (await apiRead(detail)).json() as any).report;
  assert.equal(view.emailStatus,'DISABLED');assert.equal(view.deliveryStatus,'CANDIDATE');
  assert.match(view.html,/&lt;img/);assert.doesNotMatch(view.html,/<img/);
  assert.equal((await (await apiRead('/api/daily-reports?view=shadow')).json() as any).total,1);
  assert.equal((await (await apiRead('/api/daily-reports')).json() as any).total,0);
  for(let i=1;i<128;i++){
    assert.equal(acceptDot('alice',{edition:{...edition,edition_id:'alias-'+i},dry_run:false}).status,'ALREADY_SAVED');
  }
  assert.throws(()=>acceptDot('alice',{edition:{...edition,edition_id:'overflow'},dry_run:false}),/DOT_CAPACITY/);
  assert.equal(acceptDot('alice',{edition:alias,dry_run:false}).status,'ALREADY_SAVED');
  const clock=t.mock.method(Date,'now',()=>new Date().getTime()+86401000);
  assert.equal(dotList('alice').length,0);
  assert.equal(acceptDot('alice',{edition:{...alias,summary:['changed after expiry']},dry_run:false}).status,'DRAFT_SAVED');
  clock.mock.restore();
  process.env.APP_ENV='production';
  assert.equal(auth.authenticateDailyReportCloudAccessToken(token.access_token),null);
  assert.throws(()=>acceptDot('alice',draft),/DOT_DISABLED/);
  assert.equal(dotList('alice').length,0);
});
