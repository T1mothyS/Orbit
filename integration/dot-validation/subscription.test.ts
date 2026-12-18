import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaults, subscription } from './subscription.js'
import { pictures } from './pictures.js'
import sharp from 'sharp'

const story = { title:'云计算', channel:'科技', summary:'实验摘要', source:'https://example.org/story' }
const draft = ({ date, revision }: { date: string; revision: number }) => ({ date, revision, edition:'morning', stories:[story] })
function account(clock?:()=>number) {
  const x = subscription(clock)
  assert.throws(() => x.editor.begin(), /INACTIVE/)
  x.orbit.authorize(true)
  return x
}
test('next local morning gets changed preferences, delivery remains local', () => {
  let now = Date.parse('2026-12-18T15:59Z')
  const { editor, orbit } = account(() => now)
  const first = editor.begin()
  assert.equal(first.date,'2026-12-18')
  first.channels.length=0
  const p = { ...defaults(), companies:['Orbit','不要'], exclude:['不要'], email:true, android:true, deliverAt:'07:30' }
  p.channels[1].enabled=false
  assert.deepEqual(orbit.configure(p),{revision:2,scheduleChanged:true,dotScheduleUpdated:false,deliveryEnabled:false})
  assert.equal(editor.begin().channels.length,2)
  editor.submit(first.id,draft(first),false)
  now += 60000
  const second = editor.begin()
  assert.equal(second.date,'2026-12-19')
  assert.equal(second.revision,2)
  assert.deepEqual(second.recentTitles,['云计算'])
  assert.deepEqual(second.companies,['Orbit'])
  assert.deepEqual(second.channels.map(c=>c.name),['AI'])
  for (const key of ['deliverAt','android','email','account','personal']) assert.ok(!(key in second))
  assert.throws(()=>editor.submit(second.id,draft(second),false),/EXCLUDED/)
  const next={...draft(second),stories:[{...story,channel:'AI',title:'不要'}]}
  assert.throws(()=>editor.submit(second.id,next,false),/EXCLUDED/)
  next.stories[0].title='新选题'
  assert.equal(editor.submit(second.id,next,false).state,'DRAFT')
})
test('independent subjects, time zones, pause and revoke invalidate outstanding handles',()=>{
  const time=()=>Date.parse('2026-06-01T17:00Z')
  const a=account(time), b=account(time)
  b.orbit.configure({...defaults(),timezone:'America/New_York'})
  const x=a.editor.begin(), y=b.editor.begin()
  assert.equal(x.date,'2026-06-02')
  assert.equal(y.date,'2026-06-01')
  assert.throws(()=>b.editor.submit(x.id,draft(x),false),/UNKNOWN/)
  assert.throws(()=>b.editor.lookup(x.id),/UNKNOWN/)
  a.orbit.configure({...defaults(),paused:true})
  assert.throws(()=>a.editor.submit(x.id,draft(x),false),/INACTIVE/)
  a.orbit.configure(defaults())
  assert.throws(()=>a.editor.submit(x.id,draft(x),false),/UNKNOWN/)
  b.orbit.authorize(false)
  assert.throws(()=>b.editor.submit(y.id,draft(y),false),/INACTIVE/)
  b.orbit.authorize(true)
  assert.throws(()=>b.editor.lookup(y.id),/UNKNOWN/)
  assert.throws(()=>a.orbit.configure({...defaults(),deliverAt:'25:00'}))
  assert.throws(()=>b.orbit.configure({...defaults(),timezone:'bad/zone'}))
})
test('strict local preview, retry after lost response and conflict',()=>{
  const { editor,orbit }=account()
  const x=editor.begin(), d=draft(x)
  assert.equal(editor.submit(x.id,d,true).state,'VALIDATED')
  assert.equal(editor.lookup(x.id),null)
  for(const invalid of [{...d,revision:33},{...d,edition:'extra'},{...d,stories:[story,story]},
    {...d,stories:[{...story,title:'<script>hi</script>'}]},{...d,mediaBatchId:'strict'},{...d,publish:true}])
    assert.throws(()=>editor.submit(x.id,invalid,false))
  const r=editor.submit(x.id,d,false)
  assert.equal(r.sent,false)
  assert.deepEqual(editor.lookup(x.id),r)
  assert.deepEqual(editor.submit(x.id,{...d,stories:[{...story,source:story.source+'?utm_medium=test'}]},false),r)
  assert.throws(()=>editor.submit(x.id,{...d,stories:[{...story,title:'不同稿'}]},false),/CONFLICT/)
  assert.deepEqual(orbit.read(x.id),d)
})
test('synthetic cloud media adapter checks licenses, degrades missing images, deduplicates compressed bytes',async()=>{
  const data=await sharp({create:{width:1500,height:300,channels:3,background:'red'}}).png().toBuffer()
  const image={url:'https://example.org/public.png',source:story.source,credit:'Example',license:'CC0'}
  let calls=0
  const io:Parameters<typeof pictures>[1]={lookup:async()=>[{address:'93.184.216.34',family:4}],
    fetcher:async()=>++calls===3?new Response(null,{status:404}):new Response(new Uint8Array(data),{headers:{'Content-Type':'image/png'}})}
  const result=await pictures([image,{...image,url:image.url+'?size=2'},{...image,credit:'blocked'},
    {...image,url:'https://example.org/missing.png'}],io,i=>i.credit==='Example')
  assert.equal(calls,3)
  assert.equal(result.assets.size,1)
  assert.deepEqual(result.rejected,[2,3])
  const [asset]=result.assets.values()
  const info=await sharp(asset.bytes).metadata()
  assert.equal(info.width,1280)
  assert.equal(info.format,'webp')
  await assert.rejects(pictures(Array(13).fill(image),io,()=>true))
  await assert.rejects(pictures([{...image,license:'unknown'}],io,()=>true))
  assert.equal(calls,3)
})
test('expired editions are readback or exact replay only',()=>{
  let t=Date.parse('2026-06-02T15:59Z')
  const a=account(()=>t), b=account(()=>t)
  const x=a.editor.begin(), y=b.editor.begin()
  const r=a.editor.submit(x.id,draft(x),false)
  t+=60000
  assert.deepEqual(a.editor.lookup(x.id),r)
  assert.deepEqual(a.editor.submit(x.id,draft(x),false),r)
  assert.throws(()=>b.editor.submit(y.id,draft(y),false),/EXPIRED/)
})
test('invalid news and picture addresses fail before transport',async()=>{
  const {editor}=account(), x=editor.begin()
  const io:Parameters<typeof pictures>[1]={fetcher:async()=>{throw Error('unexpected')},lookup:async()=>[]}
  for(const url of ['https://localhost./a','https://example.org./a','https://example.org/a%0A']) {
    assert.throws(()=>editor.submit(x.id,{...draft(x),stories:[{...story,source:url}]},false))
    await assert.rejects(pictures([{url,source:story.source,credit:'example',license:'CC0'}],io,()=>true))
  }
})
