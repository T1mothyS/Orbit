import { createHash, randomBytes } from 'node:crypto'
import express, { type Request, type RequestHandler } from 'express'
import { uniqueKeys } from './dot-json.js'
import { DOT_SCHEMA, inspect } from './dot-once.js'
import { discovery, dotDiscovery } from './dot-discovery.js'

const equal=(x:string,y:unknown)=>typeof y==='string' && timingSafeEqual(createHash('sha256').update(x).digest(),createHash('sha256').update(y).digest())
const scope = 'daily_report:dot_owner_once'
const name = 'daily_report.dot_owner_once'
const random = () => randomBytes(32).toString('base64url')
const hash = (s: string) => createHash('sha256').update(s).digest('base64url')
type Identity = { userId: string, authVersion: number }
type Dependencies = {
  page: (r: Request) => Identity | undefined
  version: (id: string) => number | undefined
  send: (owner:string,report:ReturnType<typeof inspect>,allowed:()=>boolean,receipt:string,editionReceipt:string)=>Promise<void>
  audit: (event: object) => void
}

function dotLive(origin: string, deps: Dependencies, env = process.env): RequestHandler {
  const off: RequestHandler = (_, __, next) => next()
  if (env.ORBIT_DOT_OWNER_ONCE !== 'true' || env.ORBIT_DOT_VALIDATE === 'true' || env.ORBIT_DOT_LOCAL === 'true') return off
  const mailboxPin=env.DOT_OWNER_MAIL_HASH
  if (!mailboxPin || !/^[a-f0-9]{64}$/.test(mailboxPin)) return off
  const client = env.ORBIT_DOT_CLIENT_ID, redirect = env.ORBIT_DOT_REDIRECT_URI, user = env.ORBIT_DOT_USER
  if (!client || !/^[\w.-]{1,128}$/.test(client) || !user || !redirect ||
      !/^https:\/\/chatgpt\.com\/[a-zA-Z0-9_/-]+$/.test(redirect)) return off
  try { discovery(origin,'owner-once') } catch { return off }
  const deadline = Number(env.DOT_DEADLINE_MS)
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now() || deadline > Date.now()+180000) return off
  const browser = origin + ':8443'
  const issuer = origin + '/dot', resource = issuer + '/mcp'
  const router = express.Router({ strict: true, caseSensitive: true })
  const form = express.urlencoded({ extended:false, limit:8192, inflate:false, parameterLimit:12 })
  let pending: { csrf:string, state:string, challenge:string, version:number, until:number } | undefined
  let code: { digest:string, challenge:string, version:number, until:number } | undefined
  let grant: { digest:string, version:number, until:number } | undefined
  let since = Date.now(), reading = 0, done=false
  const count=[0,0]

  router.use((req,res,next) => {
    if (!['/dot/mcp','/dot/token','/dot/authorize'].includes(req.path)) return next('router')
    res.set({'Cache-Control':'no-store','Referrer-Policy':'strict-origin',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com"})
    const expected = req.path==='/dot/authorize' ? browser : origin
    if (Date.now()>=deadline || !admitted.has(req.socket) || req.get('host') !== new URL(expected).host ||
        (req.originalUrl !== req.path && !(req.method==='GET' && req.path==='/dot/authorize')) ||
        req.headers['content-encoding'] || (req.headers.origin !== undefined && req.headers.origin !== expected))
      return res.status(400).json({error:'invalid_request'})
    if (Date.now()-since >= 60000) { since=Date.now(); count.fill(0) }
    if (++count[expected===browser?0:1]>30) return res.sendStatus(429)
    next()
  })
  router.get('/dot/authorize',(req,res) => {
    const q = new URL(req.originalUrl,browser).searchParams
    const state=q.get('state'), challenge=q.get('code_challenge')
    if (req.method!=='GET' || q.size!==8 || q.get('response_type')!=='code' || q.get('client_id')!==client ||
        q.get('redirect_uri')!==redirect || q.get('resource')!==resource || q.get('scope')!==scope ||
        q.get('code_challenge_method')!=='S256' || !challenge || !/^[\w-]{43}$/.test(challenge) ||
        !state || state.length>1024) return res.status(400).json({error:'invalid_request'})
    const identity=deps.page(req)
    if (identity?.userId!==user || deps.version(user)!==identity.authVersion) return res.status(403).send('请先在同一浏览器登录指定 Orbit 账号，再重新连接。')
    const csrf=random()
    pending={csrf,state,challenge,version:identity.authVersion,until:Date.now()+120000}
    res.type('html').send(`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Dot 本人日报授权</title>
      <h1>允许 Dot 向本人的日报邮箱发送一期 AI 科技日报？</h1><p>客户端 ${client} 只可发送一封到预先绑定的本人邮箱。不能更改收件人、公开发布或创建定时任务。</p>
      <form method="post" action="/dot/authorize"><input type="hidden" name="csrf" value="${csrf}">
      <button name="approve" value="no">拒绝</button> <button name="approve" value="yes">允许一次发送</button></form></html>`)
  })
  router.post('/dot/authorize',form,(req,res) => {
    const p=pending, identity=deps.page(req)
    if (!p || p.until<=Date.now() || req.headers.origin!==browser || identity?.userId!==user ||
        identity.authVersion!==p.version || deps.version(user)!==p.version || !equal(p.csrf,req.body?.csrf) || !['yes','no'].includes(req.body?.approve) || Object.keys(req.body).length!==2) return res.sendStatus(403)
    pending=undefined
    const url=new URL(redirect)
    url.searchParams.set('iss',issuer)
    url.searchParams.set('state',p.state)
    if (req.body.approve==='yes') {
      const value=random()
      code={digest:hash(value),challenge:p.challenge,version:p.version,until:Date.now()+60000}
      url.searchParams.set('code',value)
    } else url.searchParams.set('error','access_denied')
    res.set('Referrer-Policy','no-referrer').status(303).set('Location',url.href).end()
  })
  router.post('/dot/token',form,(req,res) => {
    const b=req.body, c=code
    if (!c || typeof b?.code!=='string' || !equal(hash(b.code),c.digest))
      return res.status(400).json({error:'invalid_grant'})
    code=undefined
    if (c.until<=Date.now() || req.headers.authorization || b.client_id!==client || b.redirect_uri!==redirect ||
        b.resource!==resource || b.grant_type!=='authorization_code' || (b.scope??scope)!==scope ||
        Object.keys(b).some(k=>!['grant_type','code','redirect_uri','client_id','resource','code_verifier','scope'].includes(k)) ||
        typeof b.code_verifier!=='string' || !/^[\w.~-]{43,128}$/.test(b.code_verifier) ||
        !equal(hash(b.code_verifier),c.challenge) || deps.version(user)!==c.version)
      return res.status(400).json({error:'invalid_grant'})
    const now=Date.now()
    const lifetime=Math.floor((deadline-now)/1000)
    if(lifetime<1)return res.status(400).json({error:'invalid_grant'})
    const token=random()
    grant={digest:hash(token),version:c.version,until:now+lifetime*1000}
    res.json({access_token:token,token_type:'Bearer',expires_in:lifetime,scope})
  })
  const authorized = (req: Request) => {
    const token=/^Bearer ([\w-]{43})$/.exec(req.headers.authorization??'')?.[1]
    return token && grant && grant.until>Date.now() && equal(grant.digest,hash(token)) && deps.version(user)===grant.version
  }
  router.get('/dot/mcp',(req,res,next)=>authorized(req)?res.set('Allow','POST').sendStatus(405):next())
  router.post('/dot/mcp',(req,res,next)=>{
    if (!authorized(req)) return next('router')
    if (reading>=2) return res.sendStatus(429)
    reading++
    const timer=setTimeout(()=>req.destroy(),3000)
    express.raw({type:'application/json',limit:192000,inflate:false})(req,res,error=>{
      clearTimeout(timer)
      reading--
      next(error)
    })
  },async(req,res,next)=>{
    if (!authorized(req)) return next()
    try {
      const raw=new TextDecoder('utf-8',{fatal:true}).decode(req.body)
      const m=JSON.parse(raw)
      uniqueKeys(raw)
      if (m?.jsonrpc!=='2.0' || Object.keys(m).some(k=>!['jsonrpc','id','method','params'].includes(k))) throw Error()
      if (m.method==='notifications/initialized' && !('id' in m)) return res.status(202).end()
      if (!Number.isSafeInteger(m.id) && typeof m.id!=='string') throw Error()
      const ok=(result:unknown)=>res.json({jsonrpc:'2.0',id:m.id,result})
      if (m.method==='initialize') return ok({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'orbit-dot',version:'1'}})
      if (m.method==='ping') return ok({})
      if (m.method==='tools/list') return ok({tools:[{name,description:'发送一期真实AI科技日报至本人预绑定邮箱，仅一次。仅提交近24小时、有原始来源和精确发布时间的新闻，无可核实稿件时停止。',inputSchema:DOT_SCHEMA,
        annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true},securitySchemes:[{type:'oauth2',scopes:[scope]}]}]})
      if (m.method!=='tools/call' || m.params?.name!==name || Object.keys(m.params).some(k=>!['name','arguments','_meta'].includes(k)))
        return res.json({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Method not found'}})
      const report=inspect(m.params.arguments)
      const {editionHash,date,count,contentHash}=report
      if(done)throw Error('CONSUMED')
      done=true
      const bound=grant
      const digest=(parts:string[])=>createHash('sha256').update(JSON.stringify([name,user,client,...parts])).digest('hex')
      const result={status:'SMTP_ACCEPTED',count,receipt:digest([date,contentHash]),editionReceipt:digest([editionHash]),published:false,inboxVerified:false}
      try{await deps.send(user,report,()=>grant===bound && authorized(req)===true && !req.aborted && !res.destroyed && Date.now()<deadline,result.receipt,result.editionReceipt)}
      catch{return ok({isError:true,content:[{type:'text',text:'DELIVERY_UNCONFIRMED_DO_NOT_RETRY'}]})}
      deps.audit({at:new Date().toISOString(),name,requestHash:hash(raw),...result})
      return ok({structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]})
    } catch { return res.status(400).json({error:'INVALID_REQUEST'}) }
  })
  router.use(((err,_req,res,_next)=>res.status(err.status===413?413:400).json({error:'invalid_request'})) as express.ErrorRequestHandler)
  return router
}

// Only bind these handlers at separate trusted ingress points. Never route by a client header.
function isolatedDot(origin: string, deps: Dependencies, env = process.env) {
  discovery(origin,'owner-once')
  const live=dotLive(origin,{
    ...deps,
    page(req){try{return deps.page(req)}catch{return undefined}},
    version(id){try{return deps.version(id)}catch{return undefined}}
  },env)
  const metadata=dotDiscovery(()=>origin,'owner-once')
  const gate=(browser:boolean):RequestHandler=>(req,res)=>{
    const reject=()=>res.status(404).end()
    const path=req.originalUrl.split('?',1)[0]
    if (req.url!==req.originalUrl || !admitted.has(req.socket) ||
        req.headers.host!==new URL(origin).host+(browser?':8443':'') ||
        req.rawHeaders.filter((h,i)=>i%2===0 && h.toLowerCase()==='host').length!==1 ||
        req.rawHeaders.filter((h,i)=>i%2===0 && h.toLowerCase()==='origin').length>1 ||
        req.headers['x-forwarded-host']!==undefined || req.headers.forwarded!==undefined) return reject()
    if (browser) {
      if (path!=='/dot/authorize' || !['GET','POST'].includes(req.method) ||
          req.headers.authorization!==undefined) return reject()
    } else {
      if (req.headers.cookie!==undefined || req.headers.origin!==undefined || req.originalUrl!==path ||
          !['/dot/token','/dot/mcp','/.well-known/oauth-protected-resource/dot/mcp',
            '/.well-known/oauth-authorization-server/dot'].includes(path)) return reject()
    }
    live(req,res,(error?:unknown)=>{
      if (error || browser) return reject()
      metadata(req,res,reject)
    })
  }
  return {browser:gate(true), tunnel:gate(false)}
}

import {Server} from 'node:http'
import {Socket} from 'node:net'
// The private socket set is populated only by the two isolated listeners.
// No HTTP headers can select transport or set the secure flag.
const admitted=new WeakSet<Socket>()
import {lstatSync,realpathSync} from 'node:fs'
import {dirname} from 'node:path'
import {timingSafeEqual} from 'node:crypto'
import {PAGE_SESSION_COOKIE} from './auth.js'

export type DotPorts = {
  browserGid: number, tunnelGid: number
}
const channels=['browser','tunnel'] as const
type Channel=typeof channels[number]
function isolatedFile(side:Channel,gid:number) {
  const path='/run/orbit-dot-'+side+'/ingress.sock'
  const parent=dirname(path)
  const dir=lstatSync(parent),file=lstatSync(path)
  return realpathSync(path)===path && dir.isDirectory() && file.isSocket() &&
    dir.uid===process.getuid?.() && file.uid===dir.uid && dir.gid===gid && file.gid===gid &&
    (dir.mode&0o7777)===0o2710 && (file.mode&0o7777)===0o660 && file.nlink===1
}
export function bindDot(origin:string, deps:Omit<Dependencies,'audit'>, ports:DotPorts) {
  const {browserGid,tunnelGid}=ports
  if (browserGid===tunnelGid || ![browserGid,tunnelGid].every(v=>Number.isSafeInteger(v)&&v>0))
    throw Error('DOT_BIND')
  const fresh=()=>new Server({maxHeaderSize:12288})
  const listeners={browser:fresh(),tunnel:fresh()}
  const counts={browser:{deny:0,fault:0,ok:0},tunnel:{deny:0,fault:0,ok:0}}
  let receipt:Readonly<{count:number,receipt:string,editionReceipt:string}>|undefined
  let active=true
  const failures=()=>{active=false}
  const service=isolatedDot(origin,{
    page:r=>active?deps.page(r):undefined,
    version:id=>active?deps.version(id):undefined,
    send:deps.send,
    audit:e=>{
      const r=e as {count:number,receipt:string,editionReceipt:string}
      if(!active || receipt || !Number.isInteger(r.count)||r.count<1||r.count>27 || ![r.receipt,r.editionReceipt].every(s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s)))throw Error('STOPPED')
      receipt=Object.freeze({count:r.count,receipt:r.receipt,editionReceipt:r.editionReceipt})
    }
  })
  for(const side of channels) {
    const server=listeners[side],gid=side==='browser'?browserGid:tunnelGid
    const accepted=new WeakSet<Socket>()
    const counter=counts[side]
    const fault=()=>{counter.fault++}
    const trusted=(s:Socket)=>active && s instanceof Socket &&
      !s.remoteAddress && !s.remotePort && server.address()==='/run/orbit-dot-'+side+'/ingress.sock' &&
      isolatedFile(side,gid)
    server.prependListener('connection',s=>{
      try {
        if (trusted(s)) { accepted.add(s);admitted.add(s);return }
      } catch { failures() }
      counter.deny++;s.destroy()
    })
    server.on('error',()=>{fault();failures()})
    server.on('close',failures)
    server.on('clientError',(_e,s)=>{fault();s.destroy()})
    for (const event of ['upgrade','connect'] as const) server.on(event,(_r,s)=>{counter.deny++;s.destroy()})
    for (const event of ['checkContinue','checkExpectation'] as const) server.on(event,(_r,res)=>{counter.deny++;res.destroy()})
    server.headersTimeout=8000
    server.requestTimeout=12000
    server.maxRequestsPerSocket=1
    const app=express()
    app.disable('x-powered-by')
    app.disable('trust proxy')
    app.disable('etag')
    app.use(service[side])
    const errors:express.ErrorRequestHandler=(_e,_r,res,_next)=>{
      fault()
      if(res.headersSent)res.destroy()
      else res.status(400).end()
    }
    app.use(errors)
    server.on('request',(req,res)=>{
      req.on('error',fault);res.on('error',fault)
      try {
        const s=req.socket as Socket
        const keys=req.rawHeaders.filter((_,i)=>i%2===0).map(k=>k.toLowerCase())
        if(!accepted.has(s) || !trusted(s) || new Set(keys).size!==keys.length ||
           keys.some(k=>k.startsWith('x-forwarded-')||['forwarded','transfer-encoding','upgrade','expect','trailer'].includes(k)) ||
           (req.method==='GET' && req.headers['content-length']!==undefined) ||
           (side==='browser' && (req.headers.cookie!==undefined && !new RegExp('^'+PAGE_SESSION_COOKIE+'=[A-Za-z0-9._-]+$').test(req.headers.cookie)))) {
          counter.deny++;res.destroy();return
        }
        accepted.delete(s)
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Connection','close')
        res.once('finish',()=>{if(res.statusCode>=400) counter.deny++;else counter.ok++})
        app(req,res)
      } catch {fault();failures();res.destroy()}
    })
  }
  return {...listeners,receipt:()=>receipt,stop:failures,stats:()=>({browser:{...counts.browser},tunnel:{...counts.tunnel}})}
}
