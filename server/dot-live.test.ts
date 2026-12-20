import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import express from 'express'
import { dotLive } from './dot-live.js'
import { dotDiscovery } from './dot-discovery.js'
import { edition } from '../integration/dot-validation/fixture.js'

test('Dot HTTP consent, code binding, dry run, redaction and revocation',async t=>{
  const origin='https://example.org', client_id='test-public', redirect_uri='https://chatgpt.com/synthetic'
  const resource=origin+'/dot/mcp', scope='daily_report:dot_validate'
  const code_verifier='v'.repeat(44)
  const code_challenge=createHash('sha256').update(code_verifier).digest('base64url')
  const app=express()
  let version=1, userId='test-user'
  const events:object[]=[]
  app.set('trust proxy',1)
  app.use((req,_res,next)=>{req.headers.host='example.org';next()})
  app.use(dotLive(origin,{page:()=>({userId,authVersion:version}),version:()=>version,audit:e=>events.push(e)},
    {ORBIT_DOT_VALIDATE:'true',ORBIT_DOT_USER:userId,ORBIT_DOT_CLIENT_ID:client_id,ORBIT_DOT_REDIRECT_URI:redirect_uri}))
  app.use(dotDiscovery(()=>origin))
  const server=app.listen(0,'127.0.0.1')
  t.after(()=>server.close())
  await once(server,'listening')
  const addr=server.address()
  assert.ok(addr && typeof addr==='object')
  const request=(path:string,body?:string|URLSearchParams,headers={})=>fetch('http://127.0.0.1:'+addr.port+'/dot/'+path,{
    method:body?'POST':'GET',body,redirect:'manual',headers:{'x-forwarded-proto':'https',...headers}})
  const params={client_id,redirect_uri,resource,scope,state:'example',response_type:'code',code_challenge,code_challenge_method:'S256'}
  const start=(extra={})=>request('authorize?'+new URLSearchParams({...params,...extra}))
  assert.equal((await start({redirect_uri:redirect_uri+'x'})).status,400)
  assert.equal((await start({scope:'daily_report:publish'})).status,400)
  userId='other'
  assert.equal((await start()).status,403)
  userId='test-user'
  async function consent(approve:string){
    const page=await start()
    assert.equal(page.headers.get('referrer-policy'),'strict-origin')
    assert.equal(page.status,200)
    const csrf=(await page.text()).match(/name="csrf" value="([^"]+)"/)![1]
    const form=new URLSearchParams({csrf,approve})
    assert.equal((await request('authorize',form)).status,403)
    const response=await request('authorize',form,{origin})
    assert.equal(response.status,303)
    const url=new URL(response.headers.get('location')!)
    assert.equal(url.searchParams.get('iss'),origin+'/dot')
    assert.equal(url.searchParams.get('state'),'example')
    return url.searchParams
  }
  assert.equal((await consent('no')).get('error'),'access_denied')
  const exchange=(code:string,extra={})=>request('token',new URLSearchParams({
    code,client_id,redirect_uri,resource,grant_type:'authorization_code',code_verifier,...extra}))
  const wrong=(await consent('yes')).get('code')!
  assert.equal((await exchange(wrong,{code_verifier:'x'.repeat(44)})).status,400)
  assert.equal((await exchange(wrong)).status,400)
  const code=(await consent('yes')).get('code')!
  const token=await (await exchange(code)).json()
  assert.equal(token.expires_in,300)
  assert.equal(token.refresh_token,undefined)
  assert.equal((await exchange(code)).status,400)
  const rpc=(method:string,params={},key=token.access_token)=>request('mcp',JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
    {'content-type':'application/json',authorization:'Bearer '+key})
  assert.equal((await rpc('tools/list',{},'wrong')).status,401)
  assert.equal((await rpc('initialize')).status,200)
  const name='daily_report.dot_validate_v2'
  assert.deepEqual((await (await rpc('tools/list')).json()).result.tools.map((x:{name:string})=>x.name),[name])
  const call=(dry_run:boolean)=>rpc('tools/call',{name,arguments:{edition,dry_run}})
  assert.equal((await call(false)).status,400)
  assert.equal(events.length,0)
  const result=(await (await call(true)).json()).result.structuredContent
  assert.equal(result.status,'VALIDATED')
  assert.deepEqual([result.stored,result.sent,result.published],[false,false,false])
  assert.equal(events.length,1)
  for(const value of [token.access_token,code,userId,edition.summary[0]]) assert.ok(!JSON.stringify(events).includes(value))
  version++
  assert.equal((await call(true)).status,401)
})
