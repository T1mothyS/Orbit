// In-process protocol fixture only. No listener, production identity, database or callbacks.
import { createHash, randomBytes } from 'node:crypto'
import { handler } from './validate.js'

export const binding = {
  issuer: 'https://issuer.invalid', audience: 'https://validator.invalid/mcp',
  client: 'dot-fixture', subject: 'synthetic'
}
Object.freeze(binding)
export const redirect = 'https://client.invalid/callback'
export const scope = 'daily_report:dot_validate'
export const protocol = '2025-06-18'
const digest = (s: string) => createHash('sha256').update(s).digest('base64url')
const opaque = () => randomBytes(32).toString('base64url')
const result = (status: number, body?: unknown) => new Response(
  body === undefined ? null : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
)

// JSON.parse validates syntax. Check each decoded object key before using the parsed value.
function uniqueKeys(raw: string) {
  const stack: Set<string>[] = []
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '{' || c === '[') {
      if (stack.length >= 20) throw Error()
      stack.push(new Set())
    } else if (c === '}' || c === ']') stack.pop()
    else if (c === '"') {
      const start = i
      while (raw[++i] !== '"') if (raw[i] === '\\') i++
      let next = i + 1
      while (/\s/.test(raw[next])) next++
      if (raw[next] === ':') {
        const key = JSON.parse(raw.slice(start, i + 1))
        const seen = stack.at(-1)!
        if (seen.has(key)) throw Error()
        seen.add(key)
      }
    }
  }
}

async function read(req: Request) {
  const reader = req.body?.getReader()
  if (!reader) throw Error()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    void reader.cancel().catch(() => {})
  }, 3000)
  let raw = '', size = 0, chunks = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (expired) throw Error()
      if (done) break
      size += value.byteLength
      if (size > 192000 || ++chunks > 1024) throw new RangeError()
      raw += decoder.decode(value, { stream: true })
    }
    raw += decoder.decode()
    const msg = JSON.parse(raw)
    uniqueKeys(raw)
    return { msg, raw }
  } finally {
    clearTimeout(timer)
    void reader.cancel().catch(() => {})
  }
}

type Grant = typeof binding & { active: boolean; scope: string; issued: number; expires: number }
type Session = { grant: Grant; state: 'new' | 'hello' | 'ready' }
const exact = (x: unknown, names: string[]) =>
  !!x && typeof x === 'object' && !Array.isArray(x) &&
  Object.keys(x).length === names.length && names.every(n => Object.hasOwn(x, n))

// One synthetic client per fixture. Approval is injected by the test, never by an HTTP request.
export function fixtureService() {
  let pending: { hash: string; challenge: string; until: number } | undefined
  let current: { hash: string; session: Session } | undefined
  const now = () => Math.floor(Date.now() / 1000)
  const lookup = (key: string) =>
    current && current.hash === digest(key) && current.session.grant.expires > now()
      ? current.session : null
  const validate = handler(binding, key => lookup(key)?.grant ?? null)
  let start = performance.now(), count = 0
  const requests = new Set<Request>()

  function approve(challenge: string) {
    if (!/^[\w-]{43}$/.test(challenge)) throw Error('PKCE')
    const code = opaque()
    pending = { hash: digest(code), challenge, until: now() + 60 }
    return code
  }

  function exchange(code: string, verifier: string, client: string, uri: string, resource: string, requested: string) {
    if (!pending || pending.hash !== digest(code)) return null
    const authorization = pending
    pending = undefined
    if (authorization.until <= now() || client !== binding.client || uri !== redirect ||
        resource !== binding.audience || requested !== scope ||
        !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || digest(verifier) !== authorization.challenge) return null
    const issued = now(), token = opaque()
    current = { hash: digest(token), session: {
      state: 'new', grant: { ...binding, scope, active: true, issued, expires: issued + 300 }
    } }
    return token
  }

  async function post(req: Request) {
    if (req.method === 'GET' && req.url === binding.audience) return new Response(null,{status:405,headers:{Allow:'POST'}})
    if (req.method !== 'POST' || req.url !== binding.audience) return result(404)
    if (performance.now() - start >= 60000) { start = performance.now(); count = 0 }
    if (++count > 30 || requests.size >= 2 || requests.has(req)) return result(429)
    const h = req.headers
    if (h.has('origin') || h.has('content-encoding') || h.has('mcp-session-id') ||
        h.get('content-type') !== 'application/json') return result(400)
    const auth = h.get('authorization') ?? ''
    const key = /^Bearer ([\w-]{43})$/.exec(auth)?.[1]
    const session = key && lookup(key)
    if (!session) return result(401)
    requests.add(req)
    try {
      const { msg, raw } = await read(req)
      if (lookup(key) !== session) return result(401)
      if (msg?.jsonrpc !== '2.0') return result(400)
      if (session.state === 'new') {
        const p = msg.params
        if (!exact(msg, ['jsonrpc','method','id','params']) || msg.method !== 'initialize' ||
            !Number.isSafeInteger(msg.id) || !exact(p, ['protocolVersion','clientInfo','capabilities']) ||
            (p.protocolVersion !== protocol && p.protocolVersion !== '2025-11-25') || !exact(p.capabilities, []) ||
            !exact(p.clientInfo, ['name','version']) || typeof p.clientInfo.name !== 'string' ||
            typeof p.clientInfo.version !== 'string') return result(400)
        session.state = 'hello'
        return result(200, { jsonrpc:'2.0', id:msg.id, result:{ protocolVersion:protocol,
          capabilities:{ tools:{} }, serverInfo:{name:'dot-validation-lab',version:'1'} } })
      }
      if (h.get('mcp-protocol-version') !== protocol) return result(400)
      if (session.state === 'hello') {
        if (!exact(msg,['jsonrpc','method']) || msg.method !== 'notifications/initialized') return result(400)
        session.state = 'ready'
        return result(202)
      }
      const omitted = msg?.method === 'tools/list' && exact(msg, ['id','jsonrpc','method'])
      const reply = validate(auth, omitted ? JSON.stringify({...msg,params:{}}) : raw)
      return result(reply.status, reply.body)
    } catch (error) {
      return result(error instanceof RangeError ? 413 : 400)
    } finally { requests.delete(req) }
  }
  return { approve, exchange, post, revoke(token: string) { if (lookup(token)) current = undefined } }
}
