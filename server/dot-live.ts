import { createHash, randomBytes } from 'node:crypto'
import express, { type Request, type RequestHandler } from 'express'
import { uniqueKeys } from './dot-json.js'
import { DOT_SCHEMA, inspect } from './dot-validation-schema.js'
import { discovery } from './dot-discovery.js'

const scope = 'daily_report:dot_validate'
const name = 'daily_report.dot_validate_v2'
const random = () => randomBytes(32).toString('base64url')
const hash = (s: string) => createHash('sha256').update(s).digest('base64url')
type Identity = { userId: string, authVersion: number }
type Dependencies = {
  page: (r: Request) => Identity | undefined
  version: (id: string) => number | undefined
  audit: (event: object) => void
}

export function dotLive(origin: string, deps: Dependencies, env = process.env): RequestHandler {
  const off: RequestHandler = (_, __, next) => next()
  if (env.ORBIT_DOT_OWNER_ONCE === 'true' || env.ORBIT_DOT_VALIDATE !== 'true' || env.ORBIT_DOT_LOCAL === 'true') return off
  const client = env.ORBIT_DOT_CLIENT_ID, redirect = env.ORBIT_DOT_REDIRECT_URI, user = env.ORBIT_DOT_USER
  if (!client || !/^[\w.-]{1,128}$/.test(client) || !user || !redirect ||
      !/^https:\/\/chatgpt\.com\/[a-zA-Z0-9_/-]+$/.test(redirect)) return off
  try { discovery(origin) } catch { return off }
  const issuer = origin + '/dot', resource = issuer + '/mcp'
  const router = express.Router({ strict: true, caseSensitive: true })
  const form = express.urlencoded({ extended:false, limit:8192, inflate:false, parameterLimit:12 })
  let pending: { csrf:string, state:string, challenge:string, version:number, until:number } | undefined
  let code: { digest:string, challenge:string, version:number, until:number } | undefined
  let grant: { digest:string, version:number, until:number } | undefined
  let since = Date.now(), count = 0, reading = 0

  router.use((req,res,next) => {
    if (!['/dot/mcp','/dot/token','/dot/authorize'].includes(req.path)) return next('router')
    res.set({'Cache-Control':'no-store','Referrer-Policy':'strict-origin',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com"})
    if (!req.secure || req.get('host') !== new URL(origin).host ||
        (req.originalUrl !== req.path && !(req.method==='GET' && req.path==='/dot/authorize')) ||
        req.headers['content-encoding'] || (req.headers.origin && req.headers.origin !== origin))
      return res.status(400).json({error:'invalid_request'})
    if (Date.now()-since >= 60000) { since=Date.now(); count=0 }
    if (++count>30) return res.sendStatus(429)
    next()
  })
  router.get('/dot/authorize',(req,res) => {
    const q = new URL(req.originalUrl,origin).searchParams
    const state=q.get('state'), challenge=q.get('code_challenge')
    if (req.method!=='GET' || q.size!==8 || q.get('response_type')!=='code' || q.get('client_id')!==client ||
        q.get('redirect_uri')!==redirect || q.get('resource')!==resource || q.get('scope')!==scope ||
        q.get('code_challenge_method')!=='S256' || !challenge || !/^[\w-]{43}$/.test(challenge) ||
        !state || state.length>1024) return res.status(400).json({error:'invalid_request'})
    const identity=deps.page(req)
    if (identity?.userId!==user) return res.status(403).send('请先在同一浏览器登录指定 Orbit 账号，再重新连接。')
    const csrf=random()
    pending={csrf,state,challenge,version:identity.authVersion,until:Date.now()+120000}
    res.type('html').send(`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Dot 校验授权</title>
      <h1>允许 ChatGPT 校验测试稿？</h1><p>客户端 ${client} 只能在 5 分钟内校验合成稿。无法读取个人数据、保存日报、发布或发信。</p>
      <form method="post" action="/dot/authorize"><input type="hidden" name="csrf" value="${csrf}">
      <button name="approve" value="no">拒绝</button> <button name="approve" value="yes">允许校验</button></form></html>`)
  })
  router.post('/dot/authorize',form,(req,res) => {
    const p=pending, identity=deps.page(req)
    if (!p || p.until<=Date.now() || req.headers.origin!==origin || identity?.userId!==user ||
        identity.authVersion!==p.version || req.body?.csrf!==p.csrf) return res.sendStatus(403)
    pending=undefined
    const url=new URL(redirect)
    url.searchParams.set('iss',issuer)
    url.searchParams.set('state',p.state)
    if (req.body.approve==='yes') {
      const value=random()
      code={digest:hash(value),challenge:p.challenge,version:p.version,until:Date.now()+60000}
      url.searchParams.set('code',value)
    } else url.searchParams.set('error','access_denied')
    res.set('Referrer-Policy','no-referrer').redirect(303,url.href)
  })
  router.post('/dot/token',form,(req,res) => {
    const b=req.body, c=code
    if (!c || typeof b?.code!=='string' || hash(b.code)!==c.digest)
      return res.status(400).json({error:'invalid_grant'})
    code=undefined
    if (c.until<=Date.now() || req.headers.authorization || b.client_id!==client || b.redirect_uri!==redirect ||
        b.resource!==resource || b.grant_type!=='authorization_code' || (b.scope??scope)!==scope ||
        Object.keys(b).some(k=>!['grant_type','code','redirect_uri','client_id','resource','code_verifier','scope'].includes(k)) ||
        typeof b.code_verifier!=='string' || !/^[\w.~-]{43,128}$/.test(b.code_verifier) ||
        hash(b.code_verifier)!==c.challenge || deps.version(user)!==c.version)
      return res.status(400).json({error:'invalid_grant'})
    const token=random()
    grant={digest:hash(token),version:c.version,until:Date.now()+300000}
    res.json({access_token:token,token_type:'Bearer',expires_in:300,scope})
  })
  const authorized = (req: Request) => {
    const token=/^Bearer ([\w-]{43})$/.exec(req.headers.authorization??'')?.[1]
    return token && grant && grant.until>Date.now() && grant.digest===hash(token) && deps.version(user)===grant.version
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
  },(req,res,next)=>{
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
      if (m.method==='tools/list') return ok({tools:[{name,description:'仅校验合成日报，不保存、不发布、不发信。',inputSchema:DOT_SCHEMA,
        annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},securitySchemes:[{type:'oauth2',scopes:[scope]}]}]})
      if (m.method!=='tools/call' || m.params?.name!==name || Object.keys(m.params).some(k=>!['name','arguments','_meta'].includes(k)))
        return res.json({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Method not found'}})
      const {editionHash,date,count,contentHash}=inspect(m.params.arguments)
      const digest=(parts:string[])=>createHash('sha256').update(JSON.stringify([name,user,client,...parts])).digest('hex')
      const result={status:'VALIDATED',count,receipt:digest([date,contentHash]),editionReceipt:digest([editionHash]),stored:false,published:false,sent:false}
      deps.audit({at:new Date().toISOString(),name,requestHash:hash(raw),...result})
      return ok({structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]})
    } catch { return res.status(400).json({error:'INVALID_REQUEST'}) }
  })
  router.use(((err,_req,res,_next)=>res.status(err.status===413?413:400).json({error:'invalid_request'})) as express.ErrorRequestHandler)
  return router
}
