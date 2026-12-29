import {z} from 'zod'
import {createHash} from 'node:crypto'
import {closeSync,openSync,fsyncSync,writeFileSync,constants,lstatSync,realpathSync} from 'node:fs'
import {canonicalSourceUrl} from './digest-v2-contract.js'
import {sourceAddress} from './dot-validation-schema.js'
const field=z.string().trim().min(1).max(2000).refine(x=>!/[\u0000-\u001f\u007f<>\[\]\\\u202a-\u202e\u2066-\u2069]|https?:|\bBearer\b|\bsk-|@/i.test(x))
export const news=z.strictObject({title:field,summary:field,why:field,published_at:z.iso.datetime({offset:true}),publisher:field,url:sourceAddress})
const schema=z.strictObject({date:z.iso.date(),items:z.array(news).min(1).max(27)})
export const DOT_SCHEMA=z.toJSONSchema(schema,{target:'draft-7',io:'input'})
const sha=(s:string)=>createHash('sha256').update(s).digest('hex')
export function localDate(now:number){return new Date(now+8*3600000).toISOString().slice(0,10)}
export class SourceFieldError extends Error {
  constructor(readonly index: number, readonly reason: 'WINDOW' | 'DUPLICATE_SOURCE' | 'INVALID_SOURCE') {
    super('SOURCE');
  }
}
export function inspect(input:unknown,now=Date.now()){
  const {date,items}=schema.parse(input)
  if(date!==localDate(now))throw Error('DATE')
  const seen=new Set<string>()
  const lines=items.map((x,i)=>{
    const when=Date.parse(x.published_at),u=new URL(x.url),id=canonicalSourceUrl(x.url)
    if (!Number.isFinite(when) || when > now || now - when > 86400000) throw new SourceFieldError(i, 'WINDOW');
    if (seen.has(id)) throw new SourceFieldError(i, 'DUPLICATE_SOURCE');
    if(!id||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname)||u.port||u.username||u.password||
      /[()\[\]<>\x22\x27]/.test(x.url)||/(^|\.)(localhost|local|internal|invalid|test|example|example\.(com|net|org))$/.test(u.hostname))throw new SourceFieldError(i, 'INVALID_SOURCE')
    seen.add(id)
    return '## '+(i+1)+'. '+x.title+'\n\n'+x.summary+'\n\n为什么值得看 · '+x.why+'\n\n['+x.publisher+']('+x.url+') · '+x.published_at
  })
  const body='# AI 与科技日报 · '+date+'\n\n'+lines.join('\n\n')
  return {body,date,count:items.length,contentHash:sha(body),editionHash:sha(JSON.stringify([date,items]))}
}
// A claim without a matching acceptance record is terminal and must never be retried.
function record(name:'owner-mail-once'|'smtp-accepted',body:string){
  const dir='/var/lib/orbit-dot-once'
  const s=lstatSync(dir)
  if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o7777)!==0o700||realpathSync(dir)!==dir)throw Error('LOCK')
  const parent=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW)
  try{
    const fd=openSync(dir+'/'+name,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600)
    try{writeFileSync(fd,body);fsyncSync(fd);fsyncSync(parent)}finally{closeSync(fd)}
  }finally{closeSync(parent)}
}
export function claim(){record('owner-mail-once','claimed\n')}
export function confirmDelivery(count:number,receipt:string,editionReceipt:string,transport:string){
  if(!Number.isInteger(count)||count<1||count>27||
    ![receipt,editionReceipt,transport].every(s=>/^[a-f0-9]{64}$/.test(s)))throw Error('UNKNOWN')
  record('smtp-accepted',JSON.stringify({status:'SMTP_ACCEPTED',count,receipt,editionReceipt,transport})+'\n')
}
function recipient(s:string){
  const at=s.lastIndexOf('@')
  return s.slice(0,at+1)+s.slice(at+1).toLowerCase()
}
type Result={messageId?:string|null,accepted:string[],rejected:string[],pending:string[],envelope:{to:string[]}|null}
export async function deliver(report:ReturnType<typeof inspect>,pin:string,get:()=>string|null|undefined,allowed:()=>boolean,reserve:()=>void,send:(to:string,date:string,body:string)=>Promise<Result>){
  const to=get()
  if(!to||to.length>254||!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(to)||sha(to)!==pin||!allowed()||report.date!==localDate(Date.now()))throw Error('DENIED')
  reserve()
  if(!allowed()||get()!==to)throw Error('CLOSED')
  const r=await send(to,report.date,report.body)
  if(r.accepted.length!==1||recipient(r.accepted[0])!==recipient(to)||r.rejected.length||r.pending.length||r.envelope?.to.length!==1||recipient(r.envelope.to[0])!==recipient(to))throw Error('UNKNOWN')
  return sha(JSON.stringify([report.editionHash,r.messageId??null]))
}
