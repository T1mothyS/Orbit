import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes, createHash } from 'node:crypto'
import { fixtureService, binding, redirect, protocol, scope } from './transport.js'
import { edition } from './fixture.js'

const init = {jsonrpc:'2.0',id:0,method:'initialize',params:{
  protocolVersion:protocol,capabilities:{},clientInfo:{name:'fake',version:'1'}
}}
const ready = {jsonrpc:'2.0',method:'notifications/initialized'}
const list = {jsonrpc:'2.0',id:1,method:'tools/list',params:{}}
const call = {jsonrpc:'2.0',id:2,method:'tools/call',params:{
  name:'daily_report.dot_validate_v2',arguments:{dry_run:true,edition}
}}

function setup() {
  const api = fixtureService()
  const verifier = randomBytes(32).toString('base64url')
  const issue = () => api.approve(createHash('sha256').update(verifier).digest('base64url'))
  const redeem = (code:string,v=verifier,client=binding.client,uri=redirect,aud=binding.audience,s=scope) =>
    api.exchange(code,v,client,uri,aud,s)
  const token = redeem(issue())!
  assert.ok(token)
  const send = (msg:unknown, headers:Record<string,string>={}, body?:ReadableStream) =>
    api.post(new Request(binding.audience,{
      method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',
        'mcp-protocol-version':protocol,...headers},
      body:body ?? (typeof msg==='string'?msg:JSON.stringify(msg)),duplex:'half'
    } as RequestInit))
  return {api,token,issue,redeem,send}
}

test('single-use PKCE, binding, no extra scope or token reuse', async()=>{
  const {api,issue,redeem,send} = setup()
  for(const i of [0,1,2,3,4]){
    const code=issue()
    const values=Array(5).fill(undefined)
    values[i]=i===4?scope+' offline_access':'wrong'
    assert.equal(redeem(code,...values),null)
    assert.equal(redeem(code),null)
  }
  assert.throws(()=>api.approve('plain'))
  const code=issue()
  assert.ok(redeem(code))
  assert.equal(redeem(code),null)
  assert.equal((await send(init)).status,401)
})

test('initialize, list one tool, validate only, stable receipt, revoke',async()=>{
  const {api,token,send}=setup()
  assert.equal((await send(list)).status,400)
  assert.equal((await send(init)).status,200)
  assert.equal((await send(ready,{'mcp-protocol-version':'other'})).status,400)
  assert.equal((await send(ready)).status,202)
  const tools=(await (await send(list)).json()).result.tools
  assert.deepEqual(tools.map((t:{name:string})=>t.name),[call.params.name])
  const a=(await (await send(call)).json()).result.structuredContent
  assert.equal(a.status,'VALIDATED')
  assert.deepEqual([a.sent,a.stored,a.published],[false,false,false])
  assert.deepEqual((await (await send({...call,id:3})).json()).result.structuredContent,a)
  assert.equal((await send(JSON.stringify(call).replace('true','false'))).status,400)
  assert.equal((await send(JSON.stringify(call).replace('dot_validate_v2','publish'))).status,403)
  api.revoke(token)
  assert.equal((await send(call)).status,401)
})

test('duplicate escaped key, depth, wrong origin, oversized streams, malformed UTF8 and rate limit',async()=>{
  const {send}=setup()
  for(const data of ['{"id":1,"\\u0069d":0,'+JSON.stringify(init).slice(1),'['.repeat(22)+']'.repeat(22),'{'])
    assert.equal((await send(data)).status,400)
  assert.equal((await send(init,{origin:'https://other.invalid'})).status,400)
  const stream=(sizes:number[])=>new ReadableStream({start(c){for(const n of sizes)c.enqueue(new Uint8Array(n).fill(255));c.close()}})
  assert.equal((await send(null,{},stream([192001]))).status,413)
  assert.equal((await send(null,{},stream([1]))).status,400)
  assert.equal((await send(init)).status,200)
  let status=0
  for(let i=0;i<24;i++)status=(await send(list)).status
  assert.equal(status,429)
})

test('revocation during body read denies handshake',async()=>{
  const {api,token,send}=setup()
  let release!:()=>void
  const body=new ReadableStream({start(c){release=()=>{c.enqueue(new TextEncoder().encode(JSON.stringify(init)));c.close()}}})
  const reply=send(null,{},body)
  api.revoke(token);release()
  assert.equal((await reply).status,401)
})

test('chunked oversize, concurrent limit, timeout release and protocol mismatch',async()=>{
  const {send}=setup()
  const chunked=new ReadableStream({start(c){
    c.enqueue(new Uint8Array(120000).fill(32));c.enqueue(new Uint8Array(80000).fill(32));c.close()
  }})
  assert.equal((await send(null,{},chunked)).status,413)
  const stalled=()=>send(null,{},new ReadableStream({start(){}}))
  const one=stalled(), two=stalled()
  assert.equal((await send(init)).status,429)
  assert.deepEqual((await Promise.all([one,two])).map(r=>r.status),[400,400])
  assert.equal((await send({...init,params:{...init.params,protocolVersion:'unknown'}})).status,400)
  assert.equal((await send(init)).status,200)
})
test('negotiate down without changing scope or permitting nonempty tool arguments',async()=>{
 const {api,send,token}=setup()
 const get=await api.post(new Request(binding.audience))
 assert.equal(get.status,405)
 assert.equal(get.headers.get('allow'),'POST')
 assert.equal((await api.post(new Request(binding.audience+'/other'))).status,404)
 const hello=await send({...init,params:{...init.params,protocolVersion:'2025-11-25'}})
 assert.equal(hello.status,200)
 assert.equal((await hello.json()).result.protocolVersion,protocol)
 assert.equal((await send(ready)).status,202)
 const plain={jsonrpc:'2.0',id:1,method:'tools/list'}
 assert.equal((await send(plain)).status,200)
 assert.equal((await send({...plain,params:null})).status,400)
 assert.equal((await send({...plain,params:{cursor:'ignored'}})).status,400)
 assert.equal((await send({...plain,extra:1})).status,400)
 assert.equal((await send({...plain,method:'tools/call'})).status,400)
 assert.equal((await send(plain,{'mcp-protocol-version':'2025-11-25'})).status,400)
 api.revoke(token)
 assert.equal((await send(plain)).status,401)
})
