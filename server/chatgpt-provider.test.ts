import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
const root=createTemporaryFixture('orbit-chatgpt-');
Object.assign(process.env,{DATA_DIR:root,NODE_ENV:'test',APP_ENV:'development',BACKGROUND_JOBS_ENABLED:'false',ORBIT_PROACTIVE_ENABLED:'false',BACKUP_ENCRYPTION_KEY:'synthetic'});
const api=await import('./index.js');await api.initializeServer();
const oauth=await import('./chatgpt-oauth.js'),connection=await import('./chatgpt-connection.js'),vault=await import('./orbit-credential-vault.js'),provider=await import('./ai-provider-chatgpt.js'),db=await import('./db.js');
const stamp=new Date().toISOString();for(const [id,role] of [['chatgpt-owner','admin'],['chatgpt-other','user']] as const)db.createUser({id,email:id+'@example.invalid',password_hash:'synthetic',role,disabled:0,created_at:stamp,updated_at:stamp});
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});const jwk={...publicKey.export({format:'jwk'}),kid:'synthetic',use:'sig'};
const sign=(aud:string,extra:any={})=>jwt.sign({sub:'subject',...extra},privateKey,{algorithm:'RS256',keyid:'synthetic',issuer:oauth.CHATGPT_ISSUER,audience:aud,expiresIn:3600});
const jwks:typeof fetch=async()=>Response.json({keys:[jwk]});

test('credential lock excludes a live process and reclaims its lock after an unclean exit', async () => {
  const scope = 'synthetic-lock';
  const owner = 'crash-fixture';
  const vaultModule = new URL('./orbit-credential-vault.ts', import.meta.url).href;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    `const { withSecretLock } = await import(process.argv[1]);
    await withSecretLock(process.argv[2], process.argv[3], () => {
      process.stdout.write('LOCKED\\n');
      return new Promise(() => setInterval(() => {}, 1000));
    });`, vaultModule, scope, owner], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  try {
    const line = await Promise.race([
      once(child.stdout, 'data').then(([bytes]) => String(bytes)),
      exited.then(([code]) => { throw new Error(`Lock fixture exited with code ${code}`); }),
    ]);
    assert.match(line, /^LOCKED/);
    await assert.rejects(vault.withSecretLock(scope, owner, async () => assert.fail('live owner was displaced')), /正在更新/);
    child.kill('SIGKILL');
    await exited;
    assert.equal(await vault.withSecretLock(scope, owner, async () => 'recovered'), 'recovered');
    const id = createHash('sha256').update(scope + '\0' + owner).digest('hex');
    const file = path.join(root, '.orbit-secrets', id + '.enc.lock');
    fs.writeFileSync(file, '', { flag: 'wx' });
    await assert.rejects(vault.withSecretLock(scope, owner, async () => assert.fail('unknown owner was displaced')), /无法确认/);
    assert.equal(fs.statSync(file).size, 0);
    fs.unlinkSync(file);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }
});
function credential(){return {client_id:'oaiapp_synthetic',issuer:oauth.CHATGPT_ISSUER,subject:'subject',email:'synthetic@example.invalid',id_token:sign('oaiapp_synthetic',{nonce:'n'}),access_token:sign(oauth.CHATGPT_RESOURCE,{client_id:'oaiapp_synthetic',scope:oauth.CHATGPT_SCOPES}),refresh_token:'synthetic-refresh',scopes:oauth.CHATGPT_SCOPES.split(' '),expires_at:Date.now()+3600000,ext_agent_host_id:'urn:uuid:local-test',nonce:'n'};}
test('ID token signature, audience, nonce and scopes are enforced before import; server keeps its host',async()=>{
  const c=credential();await assert.rejects(oauth.verifyOpenAIToken(c.id_token,'other','n',jwks),/audience/);await assert.rejects(oauth.verifyOpenAIToken(c.id_token,c.client_id,'wrong',jwks),/nonce/);
  await assert.rejects(connection.importChatGPTCredential('chatgpt-other',c,jwks),/主账号/);
  const local=connection.hostId();await connection.importChatGPTCredential('chatgpt-owner',c,jwks);assert.equal(vault.loadSecret<any>('chatgpt','chatgpt-owner').ext_agent_host_id,local);assert.notEqual(local,c.ext_agent_host_id);assert.equal(connection.chatGPTStatus('chatgpt-owner').connected,true);assert.ok(!JSON.stringify(connection.chatGPTStatus('chatgpt-owner')).includes('synthetic-refresh'));
  await assert.rejects(connection.importChatGPTCredential('chatgpt-owner',{...c,access_token:sign(oauth.CHATGPT_RESOURCE,{client_id:c.client_id,scope:'openid profile email'})},jwks),/仅登录/);
});
test('loopback callback checks state, saves issued ID, uses PKCE and exact redirect before validating token',async()=>{
  let parameters:URLSearchParams;
  let nonce='';const fake:typeof fetch=async(url,options)=>{if(String(url).endsWith('/jwks.json'))return Response.json({keys:[jwk]});parameters=new URLSearchParams(String(options?.body));return Response.json({token_type:'Bearer',access_token:'synthetic-access',refresh_token:'synthetic-refresh',expires_in:3600,scope:oauth.CHATGPT_SCOPES,id_token:sign('oaiapp_loopback',{nonce})});};
  const auth=await oauth.beginLocalChatGPTAuth('urn:uuid:loopback',undefined,fake),url=new URL(auth.url);nonce=url.searchParams.get('nonce')!;const callback=url.searchParams.get('redirect_uri')!;
  assert.equal(url.searchParams.get('client_id'),'dynamic_agent_client');assert.equal(url.searchParams.get('code_challenge_method'),'S256');assert.equal(new URL(callback).hostname,'127.0.0.1');
  assert.equal((await fetch(callback+'?state=wrong&code=bad&client_id=oaiapp_loopback')).status,400);
  const request=fetch(callback+'?'+new URLSearchParams({state:url.searchParams.get('state')!,code:'synthetic',client_id:'oaiapp_loopback'}));const c=await auth.result;assert.equal((await request).status,200);assert.equal(c.client_id,'oaiapp_loopback');assert.equal(parameters!.get('redirect_uri'),callback);assert.equal(parameters!.get('client_id'),'oaiapp_loopback');assert.ok(parameters!.get('code_verifier'));
});
test('parallel refresh is serialized; replacement saved; temporary failures preserve credentials',async()=>{
  const c=credential();c.expires_at=Date.now()-1;vault.saveSecret('chatgpt','chatgpt-owner',c);let calls=0;
  const fake:typeof fetch=async(_url,options)=>{calls++;const body=new URLSearchParams(String(options?.body));assert.equal(body.get('client_id'),c.client_id);assert.equal(body.has('scope'),false);await new Promise(r=>setTimeout(r,10));return Response.json({token_type:'Bearer',access_token:'rotated-access',refresh_token:'rotated-refresh',expires_in:3600,scope:oauth.CHATGPT_SCOPES,earliest_refresh_at:Date.now()/1000+300});};
  assert.deepEqual(await Promise.all([connection.chatGPTAccessToken('chatgpt-owner',fake),connection.chatGPTAccessToken('chatgpt-owner',fake)]),['rotated-access','rotated-access']);assert.equal(calls,1);assert.equal(vault.loadSecret<any>('chatgpt','chatgpt-owner').refresh_token,'rotated-refresh');
  vault.saveSecret('chatgpt','chatgpt-owner',c);await assert.rejects(connection.chatGPTAccessToken('chatgpt-owner',async()=>Response.json({error:'temporary'},{status:503})),/保留/);assert.equal(vault.loadSecret<any>('chatgpt','chatgpt-owner').refresh_token,c.refresh_token);
  await assert.rejects(connection.chatGPTAccessToken('chatgpt-owner',async()=>Response.json({error:'invalid_grant'},{status:400})),/刷新失败/);assert.equal(connection.chatGPTStatus('chatgpt-owner').connected,false);
});
const sse=(output:any[])=>new Response(`data: ${JSON.stringify({type:'response.completed',response:{status:'completed',output}})}\n\n`,{headers:{'Content-Type':'text/event-stream'}});
test('Responses uses public streaming stateless contract, namespaced tools and sends tool outputs with history',async()=>{
  const reasoning={id:'reasoning-test',type:'reasoning',summary:[],encrypted_content:'opaque-synthetic-content'};
  let n=0;const bodies:any[]=[];const fake:typeof fetch=async(url,options)=>{assert.equal(String(url),'https://api.openai.com/v1/responses');const b=JSON.parse(String(options?.body));bodies.push(b);assert.equal(b.store,false);assert.equal(b.stream,true);for(const key of ['background','temperature','previous_response_id','max_output_tokens'])assert.equal(key in b,false);assert.equal(b.tools[0].type,'namespace');return ++n===1?sse([reasoning,{type:'function_call',namespace:'orbit',name:'calendar',arguments:'{"date":"2026-10-04"}',call_id:'call'}]):sse([{type:'message',content:[{type:'output_text',text:'{"reply":"done","operations":[]}'}]}]);};
  const text=await provider.generateChatGPT({userId:'x',model:'account-model',instructions:'test',input:[{type:'text',text:'query'}],tools:[{name:'calendar',description:'query',schema:{type:'object'},execute:async()=>({owned:true})}]},'synthetic',fake);assert.equal(JSON.parse(text).reply,'done');assert.equal(n,2);assert.ok(bodies[1].input.some((i:any)=>i.type==='function_call_output'));assert.deepEqual(bodies[1].input.find((i:any)=>i.type==='reasoning'),reasoning);assert.ok(!text.includes(reasoning.encrypted_content));
  await assert.rejects(provider.completedResponse(new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n')),/未收到完成/);
  await assert.rejects(provider.completedResponse(new Response('data: {"type":"error"}\n\n')),/失败/);
});
test('disconnect retains registration, clears all tokens, and reports unconfirmed remote revocation',async()=>{
  vault.saveSecret('chatgpt','chatgpt-owner',credential());const result=await connection.disconnectChatGPT('chatgpt-owner',async()=>{throw new Error('synthetic network failure');});assert.equal(result.revoked,false);const saved=vault.loadSecret<any>('chatgpt','chatgpt-owner');assert.equal(saved.client_id,'oaiapp_synthetic');assert.equal(saved.access_token,undefined);assert.equal(saved.refresh_token,undefined);assert.equal(saved.id_token,undefined);
});

test('plan-usage SSE retains done output items when the terminal envelope omits them',async()=>{
  const reasoning={id:'reasoning-done',type:'reasoning',summary:[],encrypted_content:'opaque-synthetic-only'};
  const call={type:'function_call',namespace:'orbit',name:'echo',arguments:'{}',call_id:'done-call'};
  const message={type:'message',content:[{type:'output_text',text:'ORBIT_CHATGPT_TEST_OK'}]};
  const stream=(items:any[])=>new Response(items.map(item=>'data: '+JSON.stringify(item)+'\r\n\r\n').join(''));
  const result=await provider.completedResponse(stream([
    {type:'response.output_item.done',output_index:2,item:message},
    {type:'response.output_item.done',output_index:0,item:reasoning},
    {type:'response.output_item.done',output_index:1,item:call},
    {type:'response.completed',response:{status:'completed',output:[]}},
  ]));
  assert.deepEqual(result.output,[reasoning,call,message]);
  let n=0,calls=0;
  const fake:typeof fetch=async(_url,options)=>{const body=JSON.parse(String(options?.body));if(++n===2)assert.deepEqual(body.input.find((item:any)=>item.type==='reasoning'),reasoning);return stream([
    ...(++calls===1?[{type:'response.output_item.done',output_index:0,item:reasoning},{type:'response.output_item.done',output_index:1,item:call}]:[{type:'response.output_item.done',output_index:0,item:message}]),
    {type:'response.completed',response:{status:'completed',output:[]}},
  ]);};
  let executions=0;const text=await provider.generateChatGPT({userId:'x',model:'test',instructions:'test',input:[{type:'text',text:'test'}],tools:[{name:'echo',description:'echo',schema:{type:'object'},execute:async()=>{executions++;return 'synthetic';}}]},'synthetic',fake);
  assert.equal(text,'ORBIT_CHATGPT_TEST_OK');assert.equal(executions,1);assert.equal(n,2);
});

test('done output alone cannot turn interrupted, failed or incomplete streams into success',async()=>{
  const done='data: '+JSON.stringify({type:'response.output_item.done',output_index:0,item:{type:'message',content:[{type:'output_text',text:'partial'}]}})+'\n\n';
  await assert.rejects(provider.completedResponse(new Response(done)),/未收到完成/);
  for(const type of ['response.failed','response.incomplete','error'])await assert.rejects(provider.completedResponse(new Response(done+'data: '+JSON.stringify({type})+'\n\n')),/失败|未完成/);
});

test('native web search is explicit, replaces Tavily and persists streamed steps and safe citations',async()=>{
  const steps:any[]=[],sources:any[]=[],citations:any[]=[];
  const marker='\uE200cite\uE202turn0search0\uE201',text='😀已核对。'+marker;
  const web={type:'web_search_call',id:'ws',status:'completed',action:{type:'search',queries:['public example'],sources:[{url:'https://example.com',title:'Example'},{url:'javascript:alert(1)'}]}};
  const message={type:'message',content:[{type:'output_text',text,annotations:[{type:'url_citation',url:'https://example.com',title:'Example',start_index:Array.from(text).length-Array.from(marker).length,end_index:Array.from(text).length},{type:'url_citation',url:'https://name:secret@example.com',title:'Unsafe'}]}]};
  const fake:typeof fetch=async(_url,options)=>{
    const body=JSON.parse(String(options?.body));assert.deepEqual(body.include,['web_search_call.action.sources']);assert.equal(body.tools.find((t:any)=>t.type==='web_search').search_context_size,'low');assert.deepEqual(body.tools[0].tools.map((t:any)=>t.name),['calendar']);
    return new Response([
      {type:'response.output_item.added',output_index:0,item:{type:'web_search_call',id:'ws',status:'in_progress'}},
      {type:'response.output_item.done',output_index:0,item:web},
      {type:'response.output_item.done',output_index:1,item:message},
      {type:'response.completed',response:{status:'completed',output:[]}},
    ].map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));
  };
  let tavily=0;
  const reply=await provider.generateChatGPT({userId:'x',model:'test',instructions:'test',input:[{type:'text',text:'search'}],webSearch:true,onStep:s=>steps.push(s),onWebSource:s=>sources.push(s),onWebCitation:c=>citations.push(c),tools:[{name:'search',description:'old',schema:{},execute:async()=>{tavily++;}},{name:'calendar',description:'read',schema:{},execute:async()=>{}}]},'synthetic',fake);
  assert.equal(reply,text);assert.equal(tavily,0);assert.equal(steps[0].state,'running');assert.equal(steps.at(-1).state,'completed');assert.equal(steps.at(-1).query,'public example');assert.equal(new Set(steps.map(s=>s.id)).size,1);
  assert.ok(sources.every(s=>s.url==='https://example.com/'&&s.publishedAt===null));assert.equal(citations.length,1);assert.equal(citations[0].marker,marker);
  const {withWebCitations}=await import('./chatgpt-web-search.js');assert.equal(withWebCitations(reply,citations),'😀已核对。[Example](https://example.com/)');
});

test('native search failure and interruption mark active steps failed without provider fallback',async()=>{
  for(const ending of ['', 'data: '+JSON.stringify({type:'response.failed',response:{error:{message:'web_search not allowed'}}})+'\n\n']) {
    const steps:any[]=[];let n=0;
    await assert.rejects(provider.generateChatGPT({userId:'x',model:'test',instructions:'test',input:[],webSearch:true,onStep:s=>steps.push(s)},'synthetic',async()=>{n++;return new Response('data: '+JSON.stringify({type:'response.output_item.added',output_index:0,item:{type:'web_search_call',status:'in_progress'}})+'\n\n'+ending);}),/未收到完成|不允许联网/);
    assert.equal(n,1);assert.equal(steps.at(-1).state,'failed');
  }
  await assert.rejects(provider.completedResponse(Response.json({error:{message:'Unsupported tool: web_search'}},{status:400})),/不允许联网/);
});

test('manual capability probes and ordinary requests do not gain hosted search implicitly',async()=>{
  await provider.generateChatGPT({userId:'x',model:'test',instructions:'test',input:[]},'synthetic',async(_url,options)=>{
    const body=JSON.parse(String(options?.body));assert.equal(body.tools,undefined);assert.equal(body.include,undefined);return sse([{type:'message',content:[{type:'output_text',text:'plain'}]}]);
  });
});

test('citation normalization preserves operation JSON and makes unmatched references clickable',async()=>{
  const {withWebCitations,webSource}=await import('./chatgpt-web-search.js');
  const citation={marker:'',url:'https://example.com/a(b)',title:'[Example] `page`'};
  const raw='{"reply":"事实","operations":[{"type":"create"}]}';
  const parsed=JSON.parse(raw);parsed.reply=withWebCitations(parsed.reply,[citation,citation]);assert.deepEqual(parsed.operations,[{type:'create'}]);assert.match(parsed.reply,/\[Example page\]\(https:\/\/example.com\/a%28b%29\)/);assert.equal(parsed.reply.split('参考来源：').length,2);
  for(const url of ['javascript:alert(1)','file:///private','https://name:secret@example.com','invalid'])assert.equal(webSource({url}),undefined);
});

test('observable hosted tool calls share the existing per-request cap',async()=>{
  await assert.rejects(provider.generateChatGPT({userId:'x',model:'test',instructions:'test',input:[],webSearch:true},'synthetic',async()=>new Response(Array.from({length:7},(_,i)=>'data: '+JSON.stringify({type:'response.output_item.added',output_index:i,item:{type:'web_search_call',status:'in_progress'}})+'\n\n').join(''))),/调用上限/);
});

test('verified imports bind each login separately and refresh preserves the admitted session', async () => {
  const uid = 'chatgpt-owner';
  const { connectionVersion } = await import('./ai-service.js');
  const version = () => connectionVersion(uid, 'chatgpt');
  const value = { ...credential(), generation: 'caller-must-not-choose' };
  await connection.importChatGPTCredential(uid, value, jwks);
  const initial = version();
  assert.ok(initial);
  const previous = vault.loadSecret<any>('chatgpt', uid);
  assert.notEqual(previous.generation, value.generation);
  previous.expires_at = 0;
  vault.saveSecret('chatgpt', uid, previous);
  const refresh: typeof fetch = async () => Response.json({
    access_token: 'new-access', refresh_token: 'new-refresh', token_type: 'Bearer', expires_in: 3600,
  });
  await connection.chatGPTAccessToken(uid, refresh);
  assert.equal(version(), initial);
  await connection.importChatGPTCredential(uid, value, jwks);
  const next = version();
  assert.notEqual(next, initial);
  await connection.disconnectChatGPT(uid, async () => { throw new Error('synthetic offline'); });
  assert.equal(version(), undefined);
  await connection.importChatGPTCredential(uid, value, jwks);
  assert.notEqual(version(), next);
  assert.ok(!JSON.stringify(connection.chatGPTStatus(uid)).includes('generation'));
});

test('a login verified across an account revocation cannot publish or replace the old session', async () => {
  const uid = 'chatgpt-owner';
  const saved = vault.loadSecret<any>('chatgpt', uid);
  let changed = false;
  const change: typeof fetch = async (...args) => {
    if (!changed) {
      changed = true;
      db.updateUserDisabled(uid, 1);
      db.updateUserDisabled(uid, 0);
    }
    return jwks(...args);
  };
  await assert.rejects(connection.importChatGPTCredential(uid, credential(), change), /变更|变化|失效/);
  assert.ok(changed);
  assert.ok(JSON.stringify(vault.loadSecret('chatgpt', uid)) === JSON.stringify(saved));
});

test('a catalogue response cannot be attributed to a second ChatGPT login', async () => {
  const uid = 'chatgpt-owner';
  const value = credential();
  await connection.importChatGPTCredential(uid, value, jwks);
  await assert.rejects(provider.chatGPTModels(uid, async () => {
    await connection.importChatGPTCredential(uid, value, jwks);
    return Response.json({ models: [{ visibility: 'list', slug: 'late', display_name: 'late' }] });
  }), { code: 'AUTH', stage: 'connection' });
});

for (const initial of ['empty', 'disconnected', 'connected']) {
  test(`disconnect also retires a pending import from ${initial} state`, async () => {
    const uid = 'chatgpt-' + initial;
    db.createUser({ id: uid, email: uid + '@example.invalid', password_hash: 'synthetic', role: 'user',
      disabled: 0, created_at: stamp, updated_at: stamp });
    const override = process.env.ORBIT_CHATGPT_OWNER_ID;
    process.env.ORBIT_CHATGPT_OWNER_ID = uid;
    try {
      const offline = async () => { throw new Error('offline'); };
      if (initial !== 'empty') await connection.importChatGPTCredential(uid, credential(), jwks);
      if (initial === 'disconnected') await connection.disconnectChatGPT(uid, offline);
      let disconnected = false;
      const transition: typeof fetch = async (...args) => {
        if (!disconnected) {
          const result = await connection.disconnectChatGPT(uid, offline);
          assert.equal(result.success, true);
          assert.equal(result.revoked, false);
          disconnected = true;
        }
        return jwks(...args);
      };
      await assert.rejects(connection.importChatGPTCredential(uid, credential(), transition), { code: 'AUTH' });
      assert.ok(disconnected);
      assert.equal(connection.chatGPTStatus(uid).connected, false);
      await connection.importChatGPTCredential(uid, credential(), jwks);
      assert.equal(connection.chatGPTStatus(uid).connected, true);
    } finally {
      if (override === undefined) delete process.env.ORBIT_CHATGPT_OWNER_ID;
      else process.env.ORBIT_CHATGPT_OWNER_ID = override;
    }
  });
}

test('a temporary change of the effective ChatGPT owner retires old imports and dispatches only for that provider', async t => {
  const { invokeAi, resolveAiTarget, assertTargetAuthorized } = await import('./ai-service.js');
  const uid = 'chatgpt-owner', prior = 'chatgpt-earlier';
  db.createUser({ id: prior, email: prior + '@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: '2020-01-02T00:00:00.000Z', updated_at: stamp });
  db.upsertUserApiKey({ id: 'personal-work', user_id: uid, api_key: 'fixture-personal', base_url: null,
    created_at: stamp, updated_at: stamp });
  const work = resolveAiTarget(uid, 'chat', { connectionId: 'workbuddy', modelId: 'work' });
  await connection.importChatGPTCredential(uid, credential(), jwks);
  const target = { connectionId: 'chatgpt', modelId: 'synthetic' };
  const before = resolveAiTarget(uid, 'chat', target);
  function swap() {
    assert.ok(connection.chatGPTOwner(uid));
    db.updateUserRole(prior, 'admin');
    assert.ok(!connection.chatGPTOwner(uid));
    db.updateUserRole(prior, 'user');
    assert.ok(connection.chatGPTOwner(uid));
  }
  let changed = false;
  const transition: typeof fetch = async (...args) => {
    if (!changed) { changed = true; swap(); }
    return jwks(...args);
  };
  await assert.rejects(connection.importChatGPTCredential(uid, credential(), transition), { code: 'AUTH' });
  assert.throws(() => assertTargetAuthorized(uid, before), { code: 'AUTH' });
  t.mock.method(provider.chatGPTProvider, 'generate', async () => { swap(); return 'obsolete'; });
  await assert.rejects(invokeAi({ userId: uid, target, feature: 'chat', instructions: 'test',
    input: [{ type: 'text', text: 'test' }] }), { code: 'AUTH' });
  assertTargetAuthorized(uid, work);
  assertTargetAuthorized(uid, resolveAiTarget(uid, 'chat', target));
});

test('an earlier administrator created during a call also retires the old dynamic principal', async () => {
  const { resolveAiTarget, assertTargetAuthorized } = await import('./ai-service.js');
  const uid = 'chatgpt-owner', prior = 'chatgpt-earliest';
  await connection.importChatGPTCredential(uid, credential(), jwks);
  const target = resolveAiTarget(uid, 'chat', { connectionId: 'chatgpt', modelId: 'test' });
  db.createUser({ id: prior, email: prior + '@example.invalid', password_hash: 'synthetic', role: 'admin',
    disabled: 0, created_at: '2018-01-02T00:00:00.000Z', updated_at: stamp });
  assert.ok(!connection.chatGPTOwner(uid));
  db.updateUserDisabled(prior, 1);
  assert.ok(connection.chatGPTOwner(uid));
  assert.throws(() => assertTargetAuthorized(uid, target), { code: 'AUTH' });
});

test('changing the configured owner for one restart retires only that login’s replayable work', async t => {
  const { invokeAi, resolveAiTarget, assertTargetAuthorized } = await import('./ai-service.js');
  const { createConversation, getRequest, requestExecution } = await import('./orbit-store.js');
  const { setOrbitWorker, recoverOrbitQueue, submitOrbitRequest, hasOrbitWorker } = await import('./orbit-queue.js');
  const { queryOne } = await import('./database/connection.js');
  const { randomUUID } = await import('node:crypto');
  const { setTimeout: wait } = await import('node:timers/promises');
  const uid = 'chatgpt-owner', old = process.env.ORBIT_CHATGPT_OWNER_ID;
  const previous = setOrbitWorker(async () => { throw new Error('synthetic failure'); });
  try {
    process.env.ORBIT_CHATGPT_OWNER_ID = uid;
    await connection.importChatGPTCredential(uid, credential(), jwks);
    const target = { connectionId: 'chatgpt', modelId: 'synthetic' };
    const frozen = resolveAiTarget(uid, 'chat', target);
    const body = { conversationId: createConversation(uid).id, requestId: randomUUID(), text: 'test',
      model: target.modelId, connectionId: target.connectionId };
    submitOrbitRequest(uid, body);
    for (let i = 0; i < 300 && (getRequest(uid, body.requestId)?.state !== 'failed' || hasOrbitWorker(uid)); i++) await wait(10);
    const row = getRequest(uid, body.requestId)!;
    assert.equal(row.state, 'failed');
    const version = () => queryOne<{n:number}>('SELECT chatgpt_generation AS n FROM users WHERE id=?', [uid])!.n;
    const initial = version();
    recoverOrbitQueue();
    assert.equal(version(), initial);
    assertTargetAuthorized(uid, frozen);
    process.env.ORBIT_CHATGPT_OWNER_ID = 'chatgpt-other';
    recoverOrbitQueue();
    recoverOrbitQueue();
    process.env.ORBIT_CHATGPT_OWNER_ID = uid;
    recoverOrbitQueue();
    t.mock.method(provider.chatGPTProvider, 'generate', async () => 'fixture response');
    const invoke = (selected: typeof frozen) => invokeAi({ userId: uid, feature: 'chat', target: selected,
      instructions: 'test', input: [{ type: 'text', text: 'test' }] });
    await assert.rejects(invoke(frozen), { code: 'AUTH' });
    assert.equal(version(), initial + 1);
    assert.deepEqual(getRequest(uid, row.id), row);
    assert.ok(requestExecution(row).providerCredentialVersion);
    assert.equal(await invoke(resolveAiTarget(uid, 'chat', target)), 'fixture response');
    const current = resolveAiTarget(uid, 'chat', target);
    db.updateUserDisabled(uid, 1);
    db.updateUserDisabled(uid, 0);
    await assert.rejects(invoke(current), { code: 'AUTH' });
  } finally {
    setOrbitWorker(previous);
    if (old === undefined) delete process.env.ORBIT_CHATGPT_OWNER_ID;
    else process.env.ORBIT_CHATGPT_OWNER_ID = old;
  }
});
