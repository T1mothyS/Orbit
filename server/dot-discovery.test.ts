import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { createApp } from './app.js'
import { dotDiscovery } from './dot-discovery.js'

test('dedicated discovery precedes SPA, ignores bearer and preserves old paths',async t=>{
  const oauth=express.Router()
  let origin='https://example.org'
  oauth.use(dotDiscovery(()=>origin))
  oauth.get('/.well-known/oauth-authorization-server',(_,res)=>res.json({legacy:true}))
  const app=createApp({isProduction:true,isReady:()=>true,oauthRouter:oauth,
    mcpRouter:(_,res)=>res.json({legacy:true})})
  app.get('*',(_,res)=>res.type('html').send('spa'))
  const server=app.listen(0,'127.0.0.1')
  t.after(()=>server.close())
  await once(server,'listening')
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const get=(path:string,method='GET')=>fetch('http://127.0.0.1:'+address.port+path,{method,
    headers:{'x-forwarded-host':'example.net',authorization:'Bearer synthetic','content-type':'application/json'},
    body:method==='POST'?'{"name":"publish"}':undefined,redirect:'manual'})
  const denied=await get('/dot/mcp','POST')
  assert.equal(denied.status,401)
  assert.equal(denied.headers.get('cache-control'),'no-store')
  assert.match(denied.headers.get('www-authenticate')!,/^Bearer resource_metadata="https:\/\/example\.org\/.+\/dot\/mcp", scope="daily_report:dot_validate"$/)
  for(const path of ['/.well-known/oauth-protected-resource/dot/mcp','/.well-known/oauth-authorization-server/dot']){
    const result=await get(path)
    assert.equal(result.status,200)
    assert.match(result.headers.get('content-type')!,/application\/json/)
    assert.deepEqual((await result.json()).scopes_supported,['daily_report:dot_validate'])
  }
  assert.equal((await get('/dot/mcp?access_token=synthetic')).status,400)
  assert.equal((await get('/dot/token','POST')).status,503)
  assert.equal((await get('/dot/authorize?redirect_uri=bad')).status,503)
  for(const path of ['/mcp','/.well-known/oauth-authorization-server'])assert.deepEqual(await (await get(path)).json(),{legacy:true})
  assert.equal(await (await get('/')).text(),'spa')
  origin='http://localhost'
  assert.equal((await get('/dot/mcp')).status,503)
})
