import { ProxyAgent } from 'undici';

export function createProviderProxy(setting: string): () => ProxyAgent | undefined {
  let cached: { value: string; agent: ProxyAgent } | undefined;
  return () => {
    const value = process.env[setting]?.trim();
    if (!value) return undefined;
    if (cached?.value === value) return cached.agent;
    let agent: ProxyAgent;
    try {
      if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error();
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname
        || url.pathname !== '/' || url.search || url.hash) throw new Error();
      const username = decodeURIComponent(url.username), password = decodeURIComponent(url.password);
      if (/[\r\n]/.test(username + password)) throw new Error();
      agent = new ProxyAgent({
        uri: url.origin,
        ...(username || password ? { token: 'Basic ' + Buffer.from(username + ':' + password).toString('base64') } : {}),
      });
    } catch {
      // The configured URL may contain credentials. Never put it in an error.
      throw new Error(setting + ' 必须是不含路径、查询或片段的 HTTP(S) 代理地址');
    }
    const previous = cached;
    cached = { value, agent };
    if (previous) void previous.agent.close().catch(() => {});
    return agent;
  };
}
