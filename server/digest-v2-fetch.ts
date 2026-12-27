import dns from 'node:dns/promises';
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import { Readable } from 'node:stream';
import { pinnedUpstreamLookup, resolvePublicUpstream } from './daily-report-media-service.js';
import { lookupDigestProxyDns } from './digest-v2-dns.js';

/** Pin the validated address to the connection, preventing a second DNS lookup/rebinding. */
export function digestProxyUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('MEDIA_PROXY_CONFIGURATION');
  return url;
}

/** CONNECT the validated numeric IP; TLS still authenticates the original hostname. */
export function proxiedDigestFetcher(endpoint: string, beforeConnect?: () => void): typeof fetch {
  const proxy = digestProxyUrl(endpoint);
  const mode = process.env.DIGEST_MEDIA_DNS_MODE || 'system';
  if (!['system', 'doh'].includes(mode)) throw Error('MEDIA_DNS_CONFIGURATION');
  return async (input, options) => {
    const lookup = mode === 'doh' ? (hostname: string) => lookupDigestProxyDns(hostname,
      (url, init) => fetchPinned(url, init, { proxy, beforeConnect, lookup: async () => [{ address: '1.1.1.1', family: 4 }] }), options?.signal) : undefined;
    try { return await fetchPinned(input, options, { proxy, lookup, beforeConnect }); }
    catch (error: any) {
      if (options?.signal?.aborted || !['ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(error?.code)) throw error;
      // One transient connection retry; every attempt independently validates/pins DNS.
      return fetchPinned(input, options, { proxy, lookup, beforeConnect });
    }
  };
}
export function directDigestFetcher(beforeConnect?: () => void): typeof fetch {
  return (input, options) => fetchPinned(input, options, { beforeConnect });
}
export const fetchDigestImage = directDigestFetcher();

type ConnectionOptions = {
  proxy?: URL;
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;
  beforeConnect?: () => void;
};
async function fetchPinned(input: Parameters<typeof fetch>[0], options: Parameters<typeof fetch>[1],
  { proxy, lookup, beforeConnect }: ConnectionOptions): Promise<Response> {
  const check = () => { options?.signal?.throwIfAborted(); beforeConnect?.(); };
  check();
  const { url, addresses } = await resolvePublicUpstream(String(input), async hostname =>
    lookup ? lookup(hostname) : dns.lookup(hostname, { all: true, verbatim: true }) as Promise<Array<{ address: string; family: 4 | 6 }>>,
    undefined, options?.signal || undefined);
  check();
  if (url.protocol !== 'https:') throw new Error('HTTPS_REQUIRED');
  const requestHeaders: Record<string, string> = {};
  new Headers(options?.headers).forEach((value, key) => { if (['accept', 'user-agent', 'if-none-match', 'if-modified-since'].includes(key)) requestHeaders[key] = value; });
  let agent: https.Agent | undefined;
  let tunnelSocket: tls.TLSSocket | undefined;
  if (proxy) {
    const address = addresses.find(a => a.family === 4) || addresses[0];
    const target = `${address.family === 6 ? `[${address.address}]` : address.address}:${url.port || '443'}`;
    const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const connect = http.request({ hostname: proxy.hostname, port: proxy.port, method: 'CONNECT', path: target, headers: { host: target }, signal: options?.signal || undefined });
      connect.setTimeout(12_000, () => connect.destroy(new Error('MEDIA_PROXY_TIMEOUT')));
      let handedOff = false;
      connect.once('error', reject);
      connect.once('close', () => { if (!handedOff) reject(new Error('MEDIA_PROXY_CONNECT_FAILED')); });
      connect.once('connect', (response, tunnel, head) => {
        handedOff = true;
        if (response.statusCode !== 200 || head.length) { tunnel.destroy(); reject(new Error('MEDIA_PROXY_CONNECT_FAILED')); return; }
        let secure: tls.TLSSocket;
        try {
          check();
          secure = tls.connect({ socket: tunnel, servername: url.hostname, rejectUnauthorized: true });
        } catch (error) { tunnel.destroy(); reject(error); return; }
        const abort = () => secure.destroy(new Error('MEDIA_PROXY_ABORTED'));
        options?.signal?.addEventListener('abort', abort, { once: true });
        let connected = false;
        secure.once('close', () => {
          options?.signal?.removeEventListener('abort', abort);
          if (!connected) reject(new Error('MEDIA_PROXY_CONNECT_FAILED'));
        });
        secure.setTimeout(12_000, () => secure.destroy(new Error('MEDIA_PROXY_TIMEOUT')));
        secure.once('error', reject);
        secure.once('secureConnect', () => { connected = true; resolve(secure); });
        if (options?.signal?.aborted) abort();
      });
      connect.end();
    });
    try { check(); } catch (error) { socket.destroy(); throw error; }
    if (socket.destroyed) throw new Error('MEDIA_PROXY_CONNECT_FAILED');
    tunnelSocket = socket;
    agent = new https.Agent({ keepAlive: false });
    agent.createConnection = () => socket;
  }
  return new Promise<Response>((resolve, reject) => {
    let received = false;
    const request = https.request(url, {
      method: 'GET', signal: options?.signal || undefined,
      headers: requestHeaders, agent,
      lookup: pinnedUpstreamLookup(addresses),
    }, response => {
      received = true;
      // This callback runs after the Promise executor returns. Invalid upstream
      // response fields must reject only this request.
      try {
        const headers = new Headers();
        for (const [k, v] of Object.entries(response.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        const status = response.statusCode || 502;
        if (status < 200 || status > 599) throw new Error('MEDIA_RESPONSE_INVALID');
        if ([204, 205, 304].includes(status)) { response.resume(); resolve(new Response(null, { status, headers })); }
        else resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, { status, headers }));
      } catch {
        response.destroy();
        reject(new Error('MEDIA_RESPONSE_INVALID'));
      }
    });
    // A protocol switch without an upgrade handler closes the socket without
    // emitting a normal response or an error. Do not leave the writer waiting.
    request.once('close', () => { if (!received) reject(new Error('MEDIA_RESPONSE_INVALID')); });
    request.on('error', reject);
    request.end();
  }).catch(error => {
    if (tunnelSocket && !tunnelSocket.destroyed) tunnelSocket.destroy();
    throw error;
  });
}
