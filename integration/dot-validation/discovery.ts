// No credentials, listener, login, token issuance or proxy. Paths are dedicated
// even when the TLS origin also serves Orbit's existing /mcp.
import { publicDigestUrl } from '../../server/digest-v2-contract.js'
import { scope } from './transport.js'

const reply = (status: number, body: unknown, extra = {}) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options':'nosniff', ...extra }
})
export function discovery(origin: string) {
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
      issuer, authorization_endpoint:issuer+'/authorize', token_endpoint:issuer+'/token',
      response_types_supported:['code'], grant_types_supported:['authorization_code'],
      scopes_supported:[scope], code_challenge_methods_supported:['S256'], token_endpoint_auth_methods_supported:['none']
    })
    if ([issuer+'/authorize',issuer+'/token'].includes(new URL(req.url).origin+new URL(req.url).pathname))
      return reply(503,{error:'temporarily_unavailable'})
    return reply(404,{error:'NOT_FOUND'})
  }
}

// Only an operator-reviewed connection-management record can supply this pair.
// Metadata is supplied offline. No fetch of arbitrary client-provided URLs.
export function matchesRegistration(pin: {client:string; redirect:string} | null, metadata: unknown,
  requested: {client:string; redirect:string}) {
  if (!pin || pin.client !== requested.client || pin.redirect !== requested.redirect) return false
  const doc = metadata as {client_id?:unknown; redirect_uris?:unknown; token_endpoint_auth_method?:unknown}
  return [pin.client,pin.redirect].every(s => {
    try {
      const u=new URL(s)
      return u.origin==='https://chatgpt.com' && u.href===s && !u.search && !u.hash && !u.username && !u.password
    } catch { return false }
  }) && doc?.client_id===pin.client && doc.token_endpoint_auth_method==='none' &&
    Array.isArray(doc.redirect_uris) && doc.redirect_uris.includes(pin.redirect)
}
