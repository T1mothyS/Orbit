import assert from 'node:assert/strict'
import test from 'node:test'
import {randomBytes} from 'node:crypto'
import {handler} from './validate.js'
import {edition} from './fixture.js'
const pinned={issuer:'https://issuer.invalid',audience:'https://validator.invalid/mcp',subject:'synthetic',client:'isolated'}
const issued=Math.floor(Date.now()/1000)-2
const grant={...pinned,issued,expires:issued+180,active:true,scope:'daily_report:dot_validate'}
const secret=randomBytes(24).toString('hex')
const header='Bearer '+secret
const call={jsonrpc:'2.0',method:'tools/call',id:1,params:{name:'daily_report.dot_validate_v2',arguments:{edition,dry_run:true}}}
const encode=JSON.stringify(call)
const run=handler(pinned,t=>t===secret?grant:null)
test('scope, identity, expiry, revocation, verifier failure',()=>{
 for(const change of [{issuer:''},{audience:'other'},{client:'other'},{subject:'other'},{scope:'daily_report:dot_draft'},{scope:grant.scope+' offline_access'},{expires:issued},{issued:issued+10},{active:false},{expires:issued+301}])assert.notEqual(handler(pinned,()=>({...grant,...change}))(header,encode).status,200)
 for(const h of ['',header+'x','Basic '+secret])assert.equal(run(h,encode).status,401)
 assert.equal(handler(pinned,()=>{throw Error(secret)})(header,encode).status,503)
})
test('list only validator; malformed, drafts and publishing denied',()=>{
 const list=run(header,JSON.stringify({...call,method:'tools/list',params:{}}))
 assert.equal(list.status,200);assert(!JSON.stringify(list).includes('dot_draft'))
 for(const text of ['[{}]','{',encode.replace('dot_validate_v2','publish'),encode.replace('dot_validate_v2','dot_draft_v2'),encode.replace('validation_only','local_validation_only'),'x'.repeat(192001)])assert.notEqual(run(header,text).status,200)
})
test('dry run mandatory; content limits; no private echo',()=>{
 for(const args of [{edition},{edition,dry_run:false},{edition,dry_run:true,save:true},{edition:{...edition,personal:{fictional:true,tasks:[secret]}},dry_run:true},{edition:{...edition,items:[edition.items[0],...edition.items.slice(0,9)]},dry_run:true}]){
  const res=run(header,JSON.stringify({...call,params:{...call.params,arguments:args}}))
  assert.equal(res.status,400);assert(!JSON.stringify(res).includes(secret))
 }
})
test('stable receipt not stored, no content returned',()=>{
 const a=run(header,encode);assert.equal(a.status,200)
 const raw=JSON.stringify(a);assert(!raw.includes('合成')&&!raw.includes(secret));assert(raw.includes('VALIDATED')&&raw.includes('"stored":false'))
 const variant=run(header,encode.replace('"synthetic"','"alternate"'))
 const get=(r:unknown)=>JSON.parse(JSON.stringify(r)).body.result.structuredContent
 assert.equal(get(a).receipt,get(variant).receipt)
 assert.notEqual(get(a).editionReceipt,get(variant).editionReceipt)
 assert.equal(run(header,encode.replace('"image_url":null','"image_url":"https://example.com/x"')).status,400)
 assert.deepEqual(a,run(header,encode))
 assert.notDeepEqual(a,run(header,encode.replace('合成摘要','changed')))
})
test('explicit parsing errors, invalid clocks, private references and controls',()=>{
 for(const raw of ['{',JSON.stringify({...call,method:'tools/list',params:null}),JSON.stringify({...call,method:'tools/list',params:{extra:1}})]){
  assert.deepEqual(run(header,raw),{status:400,body:{error:'REQUEST'}})
 }
 const invalid=encode.replace('2026-05-31','2026-05-31T05:00:00+99:00').replace('source_date','timestamp')
 assert.equal(run(header,invalid).status,400)
 for(const bad of ['https://user:pass@example.com/','https://example.com/a%0A','https://example.com/x?token=bad','https://127.0.0.1/','https://example.com/abc\\n']){
  assert.equal(run(header,encode.replace('https://example.com/article/0',bad)).status,400)
 }
})
test('reject trailing dot and malformed identity bindings',()=>{
 for(const host of ['localhost.','x.local.','x.home.arpa.','intranet.','mail.google.com.','localhost%2e','mail.google.com。'])
  assert.equal(run(header,encode.replace('https://example.com/article/0','https://'+host+'/a')).status,400)
 for(const key of ['issuer','audience','client','subject'])
  for(const value of ['bad\n','bad\0','bad%0d','bad\t']) assert.throws(()=>handler({...pinned,[key]:value},()=>grant),/missing binding/)
 for(const key of ['issuer','audience'])
  for(const value of ['https://','https://user:pass@example.com','https://@example.com','http://localhost','https://x./','https://a:99999'])
   assert.throws(()=>handler({...pinned,[key]:value},()=>grant),/missing binding/)
})
