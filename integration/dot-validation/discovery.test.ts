import assert from 'node:assert/strict'
import { test } from 'node:test'
import { discovery, matchesRegistration } from './discovery.js'
import { scope } from './transport.js'

const origin='https://example.org'
const serve=discovery(origin)
test('only scoped discovery, no token, no redirect, no legacy API',async()=>{
  const resource=origin+'/dot/mcp'
  const denied=serve(new Request(resource,{method:'POST',headers:{authorization:'Bearer synthetic'}}))
  assert.equal(denied.status,401)
  const meta=denied.headers.get('www-authenticate')!.match(/resource_metadata="([^"]+)"/)![1]
  assert.deepEqual(await serve(new Request(meta)).json(),{
    resource,authorization_servers:[origin+'/dot'],scopes_supported:[scope],bearer_methods_supported:['header']
  })
  const server=await serve(new Request(origin+'/.well-known/oauth-authorization-server/dot')).json()
  assert.equal(server.issuer,origin+'/dot')
  assert.deepEqual(server.code_challenge_methods_supported,['S256'])
  assert.deepEqual(server.scopes_supported,[scope])
  assert.deepEqual(server.grant_types_supported,['authorization_code'])
  for(const url of [server.authorization_endpoint+'?redirect_uri=untrusted',server.token_endpoint]) {
    const result=serve(new Request(url))
    assert.equal(result.status,503)
    assert.equal(result.headers.get('Location'),null)
  }
  for(const path of ['/mcp','/.well-known/oauth-authorization-server','/dot/mcp?access_token=fake','/api/auth/me'])
    assert.equal(serve(new Request(origin+path)).status,404)
  for(const host of ['http://example.org','https://localhost',origin+'/','https://user@example.org'])
    assert.throws(()=>discovery(host))
})
test('unknown registration fails closed, exact pair and pinned document required',()=>{
  const pin={client:'https://chatgpt.com/synthetic/client.json',redirect:'https://chatgpt.com/synthetic/return'}
  const doc={client_id:pin.client,redirect_uris:[pin.redirect],token_endpoint_auth_method:'none'}
  assert.ok(!matchesRegistration(null,doc,pin))
  assert.ok(matchesRegistration(pin,doc,pin))
  assert.ok(!matchesRegistration(pin,{...doc,redirect_uris:[]},pin))
  assert.ok(!matchesRegistration(pin,{...doc,client_id:'different'},pin))
  for(const suffix of ['/','?new','#other','%2f','/..']) assert.ok(!matchesRegistration(pin,doc,{...pin,redirect:pin.redirect+suffix}))
})
