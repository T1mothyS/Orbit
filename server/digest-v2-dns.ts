import net from 'node:net';
import { fetchDigestMetadata } from './digest-metadata.js';

/** Fixed HTTPS resolver; callers still validate every returned address and pin CONNECT. */
export async function lookupDigestProxyDns(hostname: string, fetcher: typeof fetch, signal?: AbortSignal | null): Promise<Array<{ address: string; family: 4 | 6 }>> {
  const family = net.isIP(hostname);
  if (family === 4 || family === 6) return [{ address: hostname, family }];
  const { text } = await fetchDigestMetadata(requestSignal => fetcher(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`, {
    signal: requestSignal, redirect: 'error', headers: { accept: 'application/dns-json' },
  }), {
    signal, timeoutMs: 5000, timeout: () => new Error('MEDIA_DNS_TIMEOUT'),
    maxBytes: 65_536, tooLarge: 'MEDIA_DNS_RESPONSE_TOO_LARGE', missing: 'MEDIA_DNS_RESPONSE_INVALID',
    readBody(response) {
      if (response.status !== 200 || !response.headers.get('content-type')?.includes('application/dns-json')) throw Error('MEDIA_DNS_RESPONSE_INVALID');
      return true;
    },
  });
  const data = JSON.parse(text);

  if (data.Status !== 0 || data.TC === true || data.Question?.length !== 1 || data.Question[0].type !== 1 || data.Question[0].name.replace(/\.$/, '').toLowerCase() !== hostname.replace(/\.$/, '').toLowerCase()
      || !Array.isArray(data.Answer) || data.Answer.length > 32) throw Error('MEDIA_DNS_ANSWER_INVALID');
  const answers = data.Answer.filter((row: any) => row.type === 1);
  if (!answers.length || answers.some((row: any) => net.isIP(row.data) !== 4)) throw Error('MEDIA_DNS_ADDRESS_INVALID');
  return answers.map((row: any) => ({ address: row.data, family: 4 as const }));
}
