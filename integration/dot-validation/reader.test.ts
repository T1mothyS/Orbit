import assert from 'node:assert/strict'
import test from 'node:test'
import {bindPictures,edition,reader,rank} from './reader.js'
import {sample} from '../morning/sample.js'

const [a,b]=sample.articles
test('27 unique items, summary references, date precision, archive and canonical links',()=>{
  assert.equal(sample.articles.length,27)
  assert.equal(sample.articles.filter(x=>x.slot==='lead').length,3)
  assert.equal(sample.articles.filter(x=>x.slot==='deep').length,2)
  const parse=(patch:object)=>edition.parse({...sample,articles:[{...a,...patch},...sample.articles.slice(1)]})
  parse({date:'2026-12-15T06:30:00+08:00'})
  for(const patch of [{event:b.event},{id:'constructor'},{date:'2026-12-15T06:29:59+08:00'},
    {date:'2026-12-19'},{archive:true},{title:'<svg/>'},{tasks:['private']},
    {sources:[...a.sources,{...a.sources[0],url:a.sources[0].url+'?utm_medium=social'}]}])
    assert.throws(()=>parse(patch))
  assert.throws(()=>edition.parse({...sample,overview:['absent']}))
})
test('per account absolute assignment, stale edits and concurrent readers',()=>{
  const r=reader(sample.articles)
  const first={kind:'vote',revision:0,key:a.id,value:1}
  const saved=r.write('one',first)
  assert.deepEqual(r.write('one',first),saved)
  assert.throws(()=>r.write('one',{...first,value:-1}),/STALE/)
  assert.throws(()=>r.write('two',{...first,account:'one'}))
  assert.deepEqual(r.read('two').votes,{})
  saved.votes[a.id]=0
  assert.equal(r.read('one').votes[a.id],1)
  r.write('one',{...first,value:-1,revision:1})
  assert.equal(r.read('one').votes[a.id],-1)
  r.write('one',{...first,value:0,revision:2})
  assert.deepEqual(r.read('one').votes,{})
})
test('issue freeze, new candidates, mild negative vote, manual override, reset and undo',()=>{
  const r=reader(sample.articles)
  const future={...a,id:'other',event:'later'}
  const pick=(issue:string)=>rank([future,b],r.begin('one',issue)).map(a=>a.id)
  assert.deepEqual(pick('today'),['other',b.id])
  const key='主题 · 端侧模型'
  r.write('one',{revision:0,kind:'vote',key:a.id,value:-1})
  assert.deepEqual(pick('today'),['other',b.id])
  assert.deepEqual(pick('next'),[b.id,'other'])
  const view=r.begin('one','next')
  assert.equal(view[key],-0.1)
  assert.ok(!JSON.stringify(view).includes(a.title))
  assert.deepEqual(r.begin('two','next'),{})
  r.write('one',{revision:1,kind:'rule',key,value:1})
  assert.equal(pick('manual')[0],'other')
  assert.throws(()=>r.write('one',{revision:2,kind:'rule',key,value:-2}))
  r.write('one',{revision:2,kind:'rule',key,value:0})
  assert.equal(r.begin('one','reset')[key],-0.1)
  assert.equal(Object.hasOwn(r.read('one').removed,key),false)
  const source='来源 · lab.example.org'
  r.write('one',{revision:3,kind:'rule',key:source,value:1})
  r.write('one',{revision:4,kind:'remove',key,value:0})
  const p=r.read('one')
  assert.equal(p.removed[key],0)
  assert.equal(p.votes[a.id],-1)
  assert.equal(p.rules[source],1)
  assert.equal(pick('remove').length,2)
  assert.throws(()=>r.write('one',{revision:4,kind:'rule',key,value:1}))
  r.write('one',{revision:5,kind:'restore',key,value:0})
  assert.equal(r.begin('one','restore')[key],-0.1)
  r.write('one',{revision:6,kind:'remove',key:source,value:0})
  assert.equal(r.begin('one','unpin')[source],-0.1)
  r.write('one',{revision:7,kind:'restore',key:source,value:0})
  assert.equal(r.begin('one','reinstate')[source],1)
})
test('media references require approved digest and matching attribution, no duplicate picture',()=>{
  const picture={digest:'a'.repeat(64),credit:'Demo',license:'CC0' as const,alt:'图',source:a.sources[0].url}
  const issue=edition.parse({...sample,articles:sample.articles.map(a=>({...a,picture}))})
  const media={...picture,bytes:Buffer.alloc(0),url:picture.source}
  const batch={assets:new Map([[picture.digest,media]]),total:0,rejected:[]}
  assert.equal(bindPictures(issue,batch).filter(x=>'picture' in x).length,1)
  media.credit='other'
  assert.equal(bindPictures(issue,batch).filter(x=>'picture' in x).length,0)
})
