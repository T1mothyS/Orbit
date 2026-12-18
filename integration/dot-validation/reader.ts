import { tags } from './tags.js'
import { z } from 'zod'
import { canonicalSourceUrl } from '../../server/digest-v2-contract.js'
import { sourceAddress } from './schema.js'

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/).refine(v=>!Object.hasOwn(Object.prototype,v))
const label = z.string().trim().min(1).max(100).regex(/^[^<>\p{Cc}]+$/u)
const body = z.string().trim().min(1).max(6000).regex(/^[^<>]+$/)
const instant = z.iso.datetime({ offset:true })
const address = sourceAddress.transform(canonicalSourceUrl)
const media = z.strictObject({
  digest:z.string().regex(/^[a-f0-9]{64}$/), alt:label, source:address, credit:label,
  license:z.enum(['CC0','CC-BY-4.0'])
})
const article = z.strictObject({
  id, event:id, section:label, slot:z.enum(['lead','news','deep']), title:body.max(260),
  date:z.union([instant,z.iso.date()]), archive:z.boolean(), summary:body, analysis:body,
  topics:z.array(label).min(1).max(10), products:z.array(label).max(10),
  sources:z.array(z.strictObject({ name:label,url:address })).min(1).max(12),
  picture:media.optional()
})
export const edition = z.strictObject({
  format:z.literal('morning/v2'), issue:id, day:z.iso.date(), zone:label, cutoff:instant,
  overview:z.array(id).max(5), articles:z.array(article).min(1).max(30)
}).superRefine((e,ctx)=>{
  const bad = (message:string)=>ctx.addIssue({code:'custom',message})
  const end=Date.parse(e.cutoff), start=end-72*3600000
  let local: Intl.DateTimeFormat
  try { local=new Intl.DateTimeFormat('sv-SE',{timeZone:e.zone,dateStyle:'short'}) }
  catch { return bad('ZONE') }
  const unique = (values:string[])=>new Set(values).size===values.length
  if(local.format(end)>e.day) bad('CUTOFF')
  const ids=e.articles.map(a=>a.id)
  if(!unique(ids)||!unique(e.articles.map(a=>a.event))||!unique(e.overview)||e.overview.some(i=>!ids.includes(i))) bad('IDENTITY')
  for(const a of e.articles){
    const day=a.date.length===10
    const past=day?a.date<local.format(start):Date.parse(a.date)<start
    if(day?a.date>local.format(end):Date.parse(a.date)>end) bad('FUTURE')
    if(past!==a.archive || (past&&a.slot!=='deep')) bad('WINDOW')
    if(!unique(a.sources.map(s=>s.url))) bad('SOURCE')
  }
})
export type Story=z.infer<typeof article>
export type Issue=z.infer<typeof edition>
export type Profile={ revision:number; votes:Record<string,number>; rules:Record<string,number>; removed:Record<string,number> }
const mutation=z.strictObject({
  revision:z.number().int().nonnegative(), kind:z.enum(['vote','rule','remove','restore']),
  key:z.string().max(400), value:z.union([z.literal(-1),z.literal(0),z.literal(1)])
})
export type Change=Omit<z.infer<typeof mutation>,'revision'>

export function reader(articles:Story[]){
  const known=new Set(articles.flatMap(tags))
  const ids=new Set(articles.map(a=>a.id))
  const profiles=new Map<string,Profile>()
  const snapshots=new Map<string,Map<string,Record<string,number>>>()
  function read(account:string):Profile {
    if(!account) throw Error('ACCOUNT')
    return structuredClone(profiles.get(account)??{revision:0,votes:{},rules:{},removed:{}})
  }
  function write(account:string, input:unknown){
    const m=mutation.parse(input), p=read(account)
    const {key,kind,value}=m
    const vote=kind==='vote'
    if((vote?!ids.has(key):!known.has(key)) ||
      ((kind==='remove'||kind==='restore')&&value!==0)) throw Error('UNKNOWN')
    const table=vote?p.votes:p.rules
    const before=Object.hasOwn(table,key)?table[key]:0
    const removed=Object.hasOwn(p.removed,key)
    if(kind==='rule'&&removed) throw Error('REMOVED')
    if(kind==='remove'?removed:kind!=='restore'&&before===value) return p
    if(p.revision!==m.revision) throw Error('STALE')
    if(kind==='remove'){
      p.removed[key]=before
      delete table[key]
    }else if(kind==='restore'){
      if(!Object.hasOwn(p.removed,key)) throw Error('UNKNOWN')
      if(p.removed[key]) table[key]=p.removed[key]
      delete p.removed[key]
    }else if(value){
      table[key]=value
      if(!vote) delete p.removed[key]
    }else{
      delete table[key]
    }
    p.revision++
    profiles.set(account,structuredClone(p))
    return p
  }
  function begin(account:string,issue:string){
    const p=read(account)
    const history=snapshots.get(account)??new Map<string,Record<string,number>>()
    snapshots.set(account,history)
    if(!history.has(issue)){
      const weights:Record<string,number>={}
      for(const a of articles){
        if(!Object.hasOwn(p.votes,a.id)) continue
        for(const t of tags(a)) weights[t]=(weights[t]??0)+p.votes[a.id]*0.1
      }
      for(const t in weights) weights[t]=Math.min(0.4,Math.max(-0.4,Number(weights[t].toFixed(2))))
      history.set(issue,{...weights,...p.rules})
    }
    return structuredClone(history.get(issue)!)
  }
  return {read,write,begin}
}
export function rank(items:Story[],weights:Record<string,number>){
  const score=(a:Story)=>{
    const w=tags(a).map(t=>weights[t]??0)
    const manual=w.filter(v=>Math.abs(v)===1)
    return manual.length?Math.sign(manual.reduce((a,b)=>a+b,0)):Math.max(-0.4,Math.min(0.4,w.reduce((a,b)=>a+b,0)))
  }
  return [...items].sort((a,b)=>score(b)-score(a))
}

// Only consume assets returned for this issue by the controlled media intake.
// Missing images fall back to text, unrelated metadata never borrows a credit.
export function bindPictures(issue:Issue, batch:Awaited<ReturnType<typeof import('./pictures.js').pictures>>){
  const used=new Set<string>()
  return issue.articles.map(({picture,...a})=>{
    if(!picture||used.has(picture.digest)) return a
    const media=batch.assets.get(picture.digest)
    if(!media||media.credit!==picture.credit||media.license!==picture.license||
      canonicalSourceUrl(media.source)!==picture.source) return a
    used.add(picture.digest)
    return {...a,picture}
  })
}
