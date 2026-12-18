export { discovery } from '../../server/dot-discovery.js'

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
