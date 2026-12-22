import {EventEmitter} from 'node:events'
import {IncomingMessage,ServerResponse} from 'node:http'
import {Server} from 'node:http'
import {Socket} from 'node:net'
import {syncBuiltinESMExports} from 'node:module'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createAuth} from '../server/auth.ts'
import {bindDot} from '../server/dot-owner.ts'
const origin='https://example.org',browser=origin+':8443',userId='test',client_id='unit',redirect_uri='https://chatgpt.com/connector/oauth/mock',resource=origin+'/dot/mcp',scope='daily_report:dot_owner_once'
let version=1,actor='test',badMode=0
import {inspect,deliver} from '../server/dot-once.ts'
const to='owner@example.invalid',pin=createHash('sha256').update(to).digest('hex')
Object.assign(process.env,{ORBIT_DOT_USER:userId,ORBIT_DOT_CLIENT_ID:client_id,ORBIT_DOT_REDIRECT_URI:redirect_uri,ORBIT_DOT_OWNER_ONCE:'true',DOT_OWNER_MAIL_HASH:pin,DOT_DEADLINE_MS:String(Date.now()+120000)})
let reserved=false,attempts=0
const reserve=()=>{if(reserved)throw Error();reserved=true}
const mock=async(mail,date,body)=>{assert.equal(mail,to);attempts++;return {accepted:[to],rejected:[],pending:[],envelope:{to:[to]}}}
function fakeSend(user,report,allowed){assert.equal(user,userId);return deliver(report,pin,()=>to,allowed,reserve,mock)}
const stat=fs.lstatSync,real=fs.realpathSync
fs.lstatSync=(p,...args)=>String(p).startsWith('/run/orbit-dot-')?{isDirectory:()=>true,isSocket:()=>true,nlink:1,uid:process.getuid(),gid:p.includes('browser')?21:22,mode:p.endsWith('.sock')?0o660:(badMode||0o2710)}:stat(p,...args)
const rp=(p,...args)=>String(p).startsWith('/run/orbit-dot-')?p:real(p,...args)
rp.native=real.native;fs.realpathSync=rp;syncBuiltinESMExports()
const auth=createAuth({secret:'local-test-data-only',isProduction:true,getUserById:id=>({id,role:'user',email:'test@example.invalid',auth_version:version,disabled:actor==='disabled'})})
const cookie=(id)=>'aicalendar_page_session='+auth.signUserToken({id,email:'test@example.invalid',role:'user',auth_version:1})
const deps={send:fakeSend,page:(req)=>{if(actor==='throw')throw Error('private-canary');return auth.pageIdentity(req)},version:()=>version}
function pair(){
 assert.throws(()=>bindDot(origin,deps,{browserGid:21,tunnelGid:21}))
 const h=bindDot(origin,deps,{browserGid:21,tunnelGid:22})
 assert.notEqual(h.browser,h.tunnel)
 for (const side of ['browser','tunnel']) {
  const server=h[side]
  assert.ok(server instanceof Server && !server.listening && server.address()===null)
  assert.equal(server.listenerCount('request'),1)
  server.address=()=>'/run/orbit-dot-'+side+'/ingress.sock'
  server.listen=()=>{throw Error('no listen')}
 }
 return h
}
let suspend=false
let handlers=pair()
function call(side,url,body='',extra={},raw=[],from=side,serverName='example.org'){
 const headers={host:new URL(side==='browser'?browser:origin).host,...(side==='browser'?{cookie:cookie(actor)}:{}),...extra}
 if(body){headers['content-length']=String(Buffer.byteLength(body));headers['content-type']=body.startsWith('{')?'application/json':'application/x-www-form-urlencoded'}
 const socket=Object.setPrototypeOf(new EventEmitter(),Socket.prototype)
 Object.defineProperties(socket,{readableHighWaterMark:{value:16384},remoteAddress:{value:undefined},remotePort:{value:undefined},servername:{value:serverName},destroy:{value(){}}})
 if(serverName==='example.org')handlers[from].listeners('connection')[0](socket)
 const req=new IncomingMessage(socket)
 Object.assign(req,{url,method:body?'POST':'GET',rawHeaders:[...Object.entries(headers).flat(),...raw],headers,httpVersion:'1.1',httpVersionMajor:1,httpVersionMinor:1})
 const feed=()=>{if(body)req.push(Buffer.from(body));req.push(null)}
 if(!suspend)feed()
 else req._read=()=>{}
 return new Promise((resolve,reject)=>{
  const res=new ServerResponse(req)
  Object.defineProperty(res,'destroy',{value(){resolve({status:404})}})
  Object.defineProperty(res,'end',{value(data){
   const h=this.getHeaders();h.Location=h.location
   let b=data===undefined?undefined:data.toString()
   if(b&&h['content-type']?.includes('application/json'))b=JSON.parse(b)
   this.emit('finish')
   resolve({status:this.statusCode,h,b})
  }})
  handlers[side].emit('request',req,res)
  if(suspend){handlers.stop();suspend=false;feed()}
 })
}
const code_verifier='a'.repeat(50)
const params={response_type:'code',client_id,redirect_uri,resource,scope,state:'fake',code_challenge_method:'S256',code_challenge:createHash('sha256').update(code_verifier).digest('base64url')}
const start=(changes={},extra={},raw=[])=>call('browser','/dot/authorize?'+new URLSearchParams({...params,...changes}),'',extra,raw)
const expect=async(p,s)=>assert.equal((await p).status,s)
await expect(call('browser','/dot/authorize','',{},[],'tunnel'),404)
await expect(call('tunnel','/dot/mcp','',{},[],'browser'),404)
await expect(call('browser','/dot/authorize','',{},[],'browser','other.invalid'),404)
for(badMode of [0o777,0o710,0o2770])await expect(start(),404)
badMode=0
await expect(start({},{cookie:'aicalendar_page_session=x; extra=y'}),404)
await expect(start({},{cookie:undefined}),403);actor='disabled';await expect(start(),403);actor='test';await expect(start({},{cookie:'aicalendar_page_session=invalid'}),403);actor='throw';await expect(start(),403);actor='test'
const metadata=(await call('tunnel','/.well-known/oauth-authorization-server/dot')).b
assert.equal(metadata.authorization_endpoint,browser+'/dot/authorize')
assert.equal(metadata.token_endpoint,origin+'/dot/token')
assert.equal(metadata.issuer,origin+'/dot')
assert.deepEqual(metadata.scopes_supported,[scope])
assert.deepEqual(metadata.code_challenge_methods_supported,['S256'])
for(const path of ['/dot/token','/dot/mcp','/mcp','/oauth/authorize','/dot/authorize/','/dot/authorize%2f'])await expect(call('browser',path),404)
await expect(call('tunnel','/dot/authorize'),404)
await expect(call('tunnel','/dot/mcp','',{cookie:'synthetic'}),404)
for(const host of ['example.org','example.org:443','example.org:08443','other.invalid:8443'])await expect(start({},{host}),404)
await expect(start({}, {},['Host','example.org:8443']),404)
await expect(start({},{'x-forwarded-host':'example.org:8443'}),404)
for(const changes of [{scope:'old'},{client_id:'other'},{resource:browser+'/dot/mcp'},{redirect_uri:redirect_uri+'x'},{code_challenge_method:'plain'}])await expect(start(changes),400)
actor='wrong';await expect(start(),403);actor=userId
handlers=pair()
async function consent(){
 const page=await start()
 assert.equal(page.status,200)
 const csrf=page.b.match(/name="csrf" value="([^"]+)"/)[1]
 const post=o=>call('browser','/dot/authorize',new URLSearchParams({csrf,approve:'yes'}).toString(),o)
 await expect(post({origin}),400)
 await expect(post({}),403)
 const r=await post({origin:browser})
 assert.equal(r.status,303);assert.equal(r.b,undefined)
 const u=new URL(r.h.Location)
 assert.equal(u.origin+u.pathname,redirect_uri)
 assert.equal(u.searchParams.get('iss'),origin+'/dot')
 assert.equal(u.searchParams.get('state'),'fake')
 await expect(post({origin:browser}),403)
 return u.searchParams.get('code')
}
const exchange=(code,x={})=>call('tunnel','/dot/token',new URLSearchParams({code,client_id,redirect_uri,resource,grant_type:'authorization_code',code_verifier,...x}).toString())
for(const x of [{code_verifier:'z'.repeat(50)},{resource:browser+'/dot/mcp'}]){
 let code=await consent();await expect(exchange(code,x),400);await expect(exchange(code),400)
}
let code=await consent()
const token=await exchange(code)
assert.equal(token.status,200);assert.ok(token.b.expires_in>0 && token.b.expires_in<=120);assert.equal(token.b.refresh_token,undefined)
await expect(exchange(code),400)
const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10)
const story={title:'mock',publisher:'mock',why:'fixture',summary:'offline',url:'https://news.unit.org/article',published_at:new Date().toISOString()}
const good={date:day,items:[story]}
const rpc=(args,name='daily_report.dot_owner_once',method='tools/call')=>call('tunnel','/dot/mcp',JSON.stringify({jsonrpc:'2.0',id:1,method,params:{name,arguments:args}}),{authorization:'Bearer '+token.b.access_token})
await expect(start({scope:'daily_report:dot_validate'}),400)
const tools=(await rpc({},'', 'tools/list')).b.result.tools
assert.equal(tools.length,1)
assert.equal(tools[0].annotations.readOnlyHint,false)
assert.equal((await rpc(good,'daily_report.dot_validate_v2')).b.error.code,-32601)
for(const x of [{to},{dry_run:true},{date:'2020-01-01'},{items:[story,story]},{items:[{...story,url:'http://localhost/'}]},{items:[{...story,published_at:new Date(Date.now()-90000000).toISOString()}]}])await expect(rpc({...good,...x}),400)
const batch=Array.from({length:27},(_,i)=>({...story,title:'fixture '+i,url:story.url+'/'+i}))
assert.equal(inspect({date:day,items:batch}).count,27)
assert.throws(()=>inspect({date:day,items:[...batch,story]}))
const report=inspect(good)
for(const extra of [()=>to+',other@invalid.org',()=>null,()=>to+'x'])await assert.rejects(deliver(report,pin,extra,()=>true,reserve,mock))
await assert.rejects(deliver(report,pin,()=>to,()=>false,reserve,mock))
assert.equal(attempts,0);assert.equal(reserved,false)
const both=await Promise.all([rpc(good),rpc(good)])
assert.equal(attempts,1)
const ok=both.filter(x=>x.b?.result?.structuredContent?.status==='SMTP_ACCEPTED')
assert.equal(ok.length,1)
assert.equal(ok[0].b.result.structuredContent.inboxVerified,false)
assert.equal(handlers.receipt().receipt,ok[0].b.result.structuredContent.receipt)
await assert.rejects(deliver(report,pin,()=>to,()=>true,reserve,mock))
assert.equal(attempts,1)
let locked=false,uncertain=0
const fail=()=>deliver(report,pin,()=>to,()=>true,()=>{if(locked)throw Error();locked=true},async()=>{uncertain++;throw Error()})
await assert.rejects(fail());await assert.rejects(fail());assert.equal(uncertain,1)
handlers.stop()
console.log('OFFLINE synthetic mock only. Separate scope, consent, S256, wrong user/recipient, tool bounds, stale item, competing calls, replay, uncertain no retry, receipt OK. Network=0 mail=0.')
const transport=await import('../server/email-service.ts')
process.env.SMTP_PASS='offline-sentinel-only'
let seen=0
transport.setEmailTransportForTests({async sendMail(msg){
  assert.equal(msg.to,to);assert.ok(!msg.cc&&!msg.bcc&&!msg.attachments)
  assert.ok(msg.html.includes('https://news.unit.org/article'))
  assert.ok(!msg.html.includes('<img'))
  seen++
  return {accepted:[to],rejected:[],pending:[],envelope:{to:[to]},response:'250 offline'}
}})
const transportDigest=await deliver(report,pin,()=>to,()=>true,()=>{},transport.sendDotOwnerEmail)
assert.match(transportDigest,/^[a-f0-9]{64}$/)
const simulated=address=>deliver(report,pin,()=>to,()=>true,()=>{},async()=>({accepted:[address],rejected:[],pending:[],envelope:{to:[address]}}))
await simulated('owner@EXAMPLE.INVALID')
await assert.rejects(simulated('Owner@example.invalid'))
assert.equal(seen,1)
process.env.DIGEST_SHADOW_ONLY='true'
await assert.rejects(transport.sendDotOwnerEmail(to,day,report.body))
assert.equal(seen,1)
console.log('actual renderer + transport stub, shadow disabled send enforced')
