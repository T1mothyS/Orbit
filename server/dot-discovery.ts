// No credentials, listener, login, token issuance or proxy. Paths are dedicated
// even when the TLS origin also serves Orbit's existing /mcp.
import { publicDigestUrl } from './digest-v2-contract.js'
import type { RequestHandler } from 'express'
type Mode = 'validate' | 'owner-once'

const reply = (status: number, body: unknown, extra = {}) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options':'nosniff', ...extra }
})
export function discovery(origin: string, mode: Mode = 'validate') {
  const owner = mode === 'owner-once'
  const scope = owner ? 'daily_report:dot_owner_once' : 'daily_report:dot_validate'
  if (!publicDigestUrl(origin) || new URL(origin).origin !== origin ||
      !/^https:\/\/[a-z0-9.-]+[a-z0-9]$/.test(origin)) throw Error('ORIGIN')
  const issuer = origin + '/dot'
  const resource = issuer + '/mcp'
  const metadata = origin + '/.well-known/oauth-protected-resource/dot/mcp'
  const server = origin + '/.well-known/oauth-authorization-server/dot'
  const challenge = 'Bearer resource_metadata="' + metadata + '", scope="' + scope + '"'
  return (req: Request) => {
    if (req.url === resource) {
      if (!['POST','GET'].includes(req.method)) return reply(405,{ error:'METHOD' })
      return reply(401,{error:'AUTH_REQUIRED'}, {'WWW-Authenticate':challenge})
    }
    if (req.method==='GET' && req.url===metadata) return reply(200,{
      resource, authorization_servers:[issuer], scopes_supported:[scope], bearer_methods_supported:['header']
    })
    if (req.method==='GET' && req.url===server) return reply(200,{
      issuer, authorization_endpoint:owner ? origin+':8443/dot/authorize' : issuer+'/authorize', token_endpoint:issuer+'/token',
      authorization_response_iss_parameter_supported:true, response_types_supported:['code'], grant_types_supported:['authorization_code'],
      scopes_supported:[scope], code_challenge_methods_supported:['S256'], token_endpoint_auth_methods_supported:['none']
    })
    if ([issuer+'/authorize',issuer+'/token'].includes(new URL(req.url).origin+new URL(req.url).pathname))
      return reply(503,{error:'temporarily_unavailable'})
    return reply(404,{error:'NOT_FOUND'})
  }
}

// Match the raw, exact path before OAuth and the SPA. Never interpret request
// headers, submitted credentials, query values or bodies as an authority.
const routes = new Set([
  '/.well-known/oauth-protected-resource/dot/mcp',
  '/.well-known/oauth-authorization-server/dot',
  '/dot/mcp','/dot/authorize','/dot/token'
])
export function dotDiscovery(configuredOrigin: () => string, mode: Mode = 'validate'): RequestHandler {
  return (req, res, next) => {
    const path = req.originalUrl.split('?',1)[0]
    if (!routes.has(path)) return next()
    res.set('Cache-Control','no-store')
    if (req.originalUrl !== path && path !== '/dot/authorize') {
      res.status(400).json({error:'QUERY'})
      return
    }
    if (!['GET','HEAD','POST'].includes(req.method)) {
      res.status(405).json({error:'METHOD'})
      return
    }
    try {
      const origin = configuredOrigin()
      const out = discovery(origin, mode)(new Request(origin+path,{ method:req.method==='HEAD'?'GET':req.method }))
      const challenge = out.headers.get('WWW-Authenticate')
      if (challenge) res.set('WWW-Authenticate',challenge)
      void out.json().then(body => res.status(out.status).json(body)).catch(next)
    } catch {
      res.status(503).json({error:'temporarily_unavailable'})
    }
  }
}
