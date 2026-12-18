// Synthetic, single-browser preview. No publisher, database, proxy or production identity.
import { build } from 'esbuild'
import express from 'express'
import { randomUUID } from 'node:crypto'
import { sample } from './sample.js'
import { reader } from '../dot-validation/reader.js'

const port=process.argv.includes('--check-ui')?4191:4189, host='127.0.0.1:'+port
const app=express(), profiles=reader(sample.articles)
const sessions=new Set<string>()
const bundle=await build({entryPoints:['integration/morning/page.tsx'],bundle:true,
  write:false,jsx:'automatic',outdir:'memory',define:{'process.env.NODE_ENV':'"production"'}})
app.disable('x-powered-by')
app.use((req,res,next)=>{
  res.set({'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
  if(req.headers.host!==host || (req.method!=='GET' && req.headers.origin!=='http://'+host))
    return res.sendStatus(403)
  const cookie=req.headers.cookie?.match(/(?:^|; )orbitDemoMorning=([a-f0-9-]{36})(?:;|$)/)?.[1]
  if(cookie&&sessions.has(cookie)) res.locals.subject=cookie
  next()
})
for(const file of bundle.outputFiles){
  const ext=file.path.endsWith('.js')?'js':'css'
  app.get('/page.'+ext,(_,res)=>res.type(ext).send(Buffer.from(file.contents)))
}
app.get('/',(_,res)=>{
  if(!res.locals.subject){
    if(sessions.size>=64)return res.sendStatus(429)
    const id=randomUUID()
    sessions.add(id)
    res.cookie('orbitDemoMorning',id,{httpOnly:true,sameSite:'strict'})
  }
  res.send('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>个人早报 · Orbit</title><link rel="stylesheet" href="/page.css"><main id="root"></main><script src="/page.js"></script></html>')
})
app.use('/reader',(_,res,next)=>res.locals.subject?next():res.sendStatus(401))
app.get('/reader',(_,res)=>res.json({sample,profile:profiles.read(res.locals.subject)}))
app.post('/reader',express.json({limit:'2kb'}),(req,res)=>{
  try{res.json(profiles.write(res.locals.subject,req.body))}
  catch(e){res.status(e instanceof Error&&e.message==='STALE'?409:400).end()}
})
app.listen(port,'127.0.0.1',()=>console.log('http://'+host))
