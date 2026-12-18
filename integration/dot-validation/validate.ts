import { createHash } from 'node:crypto'
import { inspect, DOT_SCHEMA } from './schema.js'
const scope='daily_report:dot_validate'
const name='daily_report.dot_validate_v2'
type Grant={active:boolean;issuer:string;audience:string;subject:string;client:string;scope:string;expires:number;issued:number}
type Verified=(opaque:string)=>Grant|null
const fail=(status:number,error:string)=>({status,body:{error}})
export function handler(binding:{issuer:string;audience:string;subject:string;client:string},verify:Verified){
  const pinned={...binding}
  const address=(value:string)=>{
    if(!/^https:\/\/[^/@?#\\]+(?:\/[^?#\\]*)?$/.test(value)) return false
    try {
      const u=new URL(value)
      return u.protocol==='https:' && !!u.hostname && !u.hostname.endsWith('.') && !u.username && !u.password
    } catch {return false}
  }
  if(Object.values(pinned).some(x=>typeof x!=='string'||!x.trim()||/[\s\p{Cc}]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/iu.test(x))||
    !address(pinned.issuer)||!address(pinned.audience)||!pinned.subject||!pinned.client) throw Error('missing binding')
  return (authorization:string,raw:string)=>{
    if(typeof raw!=='string'||Buffer.byteLength(raw)>192000)return fail(413,'LIMIT')
    const token=typeof authorization==='string' && /^Bearer ([a-zA-Z0-9._~-]{20,512})$/.exec(authorization)
    if(!token)return fail(401,'AUTH')
    let g:Grant|null
    try{g=verify(token[1])}catch{return fail(503,'AUTH_UNAVAILABLE')}
    const now=Math.floor(Date.now()/1000)
    if(!g||g.active!==true||!Number.isSafeInteger(g.expires)||!Number.isSafeInteger(g.issued)||g.issued>now||g.expires<=now||g.expires-g.issued>300)return fail(401,'AUTH')
    if(g.scope!==scope||g.issuer!==pinned.issuer||g.audience!==pinned.audience||g.subject!==pinned.subject||g.client!==pinned.client)return fail(403,'SCOPE')
    let m
    try{m=JSON.parse(raw)}catch{return fail(400,'REQUEST')}
    try{
      if(m?.jsonrpc!=='2.0'||!Number.isSafeInteger(m.id)||Object.keys(m).sort().join(',')!=='id,jsonrpc,method,params')return fail(400,'REQUEST')
      const ok=(result:unknown)=>({status:200,body:{jsonrpc:'2.0',id:m.id,result}})
      if(m.method==='tools/list'&&m.params&&m.params.constructor===Object&&!Object.keys(m.params).length)return ok({tools:[{name,inputSchema:DOT_SCHEMA,securitySchemes:[{type:'oauth2',scopes:[scope]}]}]})
      if(m.method==='tools/list')return fail(400,'REQUEST')
      if(m.method!=='tools/call'||m.params?.name!==name||Object.keys(m.params).sort().join(',')!=='arguments,name')return fail(403,'TOOL')
      const {editionHash,date,count,contentHash}=inspect(m.params.arguments)
      const receipt=createHash('sha256').update(JSON.stringify([name,g.subject,g.client,date,contentHash])).digest('hex')
      const editionReceipt=createHash('sha256').update(JSON.stringify([name,g.subject,g.client,editionHash])).digest('hex')
      const result={status:'VALIDATED',count,receipt,editionReceipt,stored:false,sent:false,published:false}
      return ok({structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]})
    }catch{return fail(400,'INVALID_EDITION')}
  }
}
