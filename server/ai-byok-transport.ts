import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { loadUndici } from './runtime/undici.js';
import { OptionalModuleError } from './runtime/optional-module.js';
import { defaultAiEndpoint } from './ai-provider-catalog.js';
import { createProviderProxy } from './provider-proxy.js';
import { AiExecutionError, providerHttpError } from './ai-execution.js';
import { DurabilityUnknown } from './persistence-files.js';

const geminiBaseUrl = defaultAiEndpoint('gemini');
const geminiProxyTargets = new Set([geminiBaseUrl + '/models', geminiBaseUrl + '/chat/completions']);
const getGeminiProxy = createProviderProxy('ORBIT_GEMINI_PROXY_URL');

const denied = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['168.63.129.16', 32], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) denied.addSubnet(net, bits);
for (const [net, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) denied.addSubnet(net, bits, 'ipv6');
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

function publicAddress(address: string, family = isIP(address)) {
  if (family === 4) return isIP(address) === 4 && !denied.check(address);
  return family === 6 && isIP(address) === 6 && globalIpv6.check(address, 'ipv6') && !denied.check(address, 'ipv6');
}

export function normalizeByokBaseUrl(value: unknown): string {
  let url: URL;
  try {
    if (typeof value !== 'string' || !value || value.length > 500 || /[\s\\\x00-\x1f]/.test(value)) throw new Error();
    url = new URL(value);
  } catch { throw new Error('Base URL 必须是 HTTPS 公网地址'); }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || /[?#]/.test(String(value))
    || !hostname.includes('.') && !isIP(hostname) || /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa|onion)$/.test(hostname)
    || (isIP(hostname) && !publicAddress(hostname))) throw new Error('Base URL 必须是 HTTPS 公网地址');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export async function resolveByokAddress(url: URL, resolve: (host: string) => Promise<LookupAddress[]> =
  host => lookup(host, { all: true, verbatim: true })): Promise<LookupAddress> {
  normalizeByokBaseUrl(url.origin);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host);
  const addresses = literal ? [{ address: host, family: literal }] : await resolve(host);
  if (!addresses.length || addresses.some(item => !publicAddress(item.address, item.family))) {
    throw new Error('模型服务地址未解析到允许的公网');
  }
  return addresses.find(item => item.family === 4) || addresses[0];
}

type AddressResolver = (host: string) => Promise<LookupAddress[]>;
let syntheticResolver: AddressResolver | undefined;
export function setByokAddressResolverForTests(resolve?: AddressResolver) {
  if (process.env.NODE_ENV !== 'test') throw new Error('合成 DNS 仅用于测试');
  syntheticResolver = resolve;
}

export async function validateByokEndpoint(baseUrl: string) {
  try { return await resolveByokAddress(new URL(baseUrl), syntheticResolver); }
  catch { throw new AiExecutionError('NETWORK', '无法解析允许的 HTTPS 公网模型服务地址', 'connection'); }
}

export type ByokTransport = (url: URL, key: string, signal: AbortSignal, body?: unknown, headers?: Record<string, string>,
  beforeSend?: () => void) => Promise<unknown>;
const httpsTransport: ByokTransport = async (url, key, signal, body, headers, beforeSend) => {
  const address = await validateByokEndpoint(url.origin);
  signal.throwIfAborted();
  beforeSend?.();
  const pinned: LookupFunction = (_host, options, callback) => {
    if (options.all) callback(null, [address]);
    else callback(null, address.address, address.family);
  };
  const json = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false, lookup: pinned, signal, method: json === undefined ? 'GET' : 'POST',
      headers: { ...(headers ?? { authorization: 'Bearer ' + key }), accept: 'application/json', ...(json === undefined ? {} :
        { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) }) },
    }, response => {
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
        response.destroy();
        reject(providerHttpError(response.statusCode || 502));
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on('error', reject);
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) response.destroy(new Error('模型服务响应过大'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new Error('模型服务没有返回可读取的 JSON')); }
      });
    });
    req.on('error', () => reject(signal.aborted ? signal.reason : new Error('无法安全连接模型服务，请核对地址与网络')));
    req.end(json);
  });
};

let syntheticTransport: ByokTransport | undefined;
export function setByokTransportForTests(transport?: ByokTransport) {
  if (process.env.NODE_ENV !== 'test') throw new Error('合成传输仅用于测试');
  syntheticTransport = transport;
}
export const requestByok: ByokTransport = async (url, key, signal, body, headers, beforeSend) => {
  normalizeByokBaseUrl(url.origin);
  try {
    signal.throwIfAborted();
    if (syntheticTransport) {
      beforeSend?.();
      return await syntheticTransport(url, key, signal, body, headers);
    }
    const dispatcher = geminiProxyTargets.has(url.href) ? getGeminiProxy() : undefined;
    if (!dispatcher) return await httpsTransport(url, key, signal, body, headers, beforeSend);

    const proxyRequest = loadUndici('request');
    signal.throwIfAborted();
    beforeSend?.();
    const json = body === undefined ? undefined : JSON.stringify(body);
    // Undici request does not follow redirects by default.
    const response = await proxyRequest(url, {
      dispatcher, signal, method: json === undefined ? 'GET' : 'POST', body: json,
      headers: { ...(headers ?? { authorization: 'Bearer ' + key }), accept: 'application/json', ...(json === undefined ? {} :
        { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(json)) }) },
    });
    if (response.statusCode < 200 || response.statusCode >= 300) {
      // A provider error still leaves an unread Undici response stream to close.
      response.body.once('error', () => {});
      response.body.destroy();
      throw providerHttpError(response.statusCode);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) throw new Error('模型服务响应过大');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (signal.aborted || error instanceof AiExecutionError || error instanceof DurabilityUnknown) throw error;
    if (error instanceof OptionalModuleError) throw new AiExecutionError('INTERNAL', error.message, 'provider-load');
    const status = (error as { status?: unknown })?.status;
    if (typeof status === 'number' && Number.isInteger(status)) throw providerHttpError(status);
    throw new AiExecutionError('NETWORK', '无法安全连接模型服务，请核对地址与网络', 'connection');
  }
};
