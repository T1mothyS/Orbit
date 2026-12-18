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
      if (setting === 'ORBIT_GEMINI_PROXY_URL' && value.startsWith('unix:')) {
        // Only a local CONNECT hop. TLS to the provider is still verified by Undici.
        const socketPath = value.slice(7);
        if (process.platform === 'win32' || !value.startsWith('unix:///')
          || !/^\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+$/.test(socketPath)
          || socketPath.split('/').some(s => s === '.' || s === '..') || socketPath.length > 103) throw new Error();
        agent = new ProxyAgent({ uri: 'http://orbit-gemini.invalid', proxyTls: { socketPath } });
      } else {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol) || !url.hostname
          || url.pathname !== '/' || url.search || url.hash) throw new Error();
        const username = decodeURIComponent(url.username), password = decodeURIComponent(url.password);
        if (/[\r\n]/.test(username + password)) throw new Error();
        agent = new ProxyAgent({
          uri: url.origin,
          ...(username || password ? { token: 'Basic ' + Buffer.from(username + ':' + password).toString('base64') } : {}),
        });
      }
    } catch {
      // The configured URL may contain credentials. Never put it in an error.
      if (setting === 'ORBIT_GEMINI_PROXY_URL' && value.startsWith('unix:')) throw new Error('Gemini 本地代理套接字路径无效');
      throw new Error(setting + ' 必须是不含路径、查询或片段的 HTTP(S) 代理地址');
    }
    const previous = cached;
    cached = { value, agent };
    if (previous) void previous.agent.close().catch(() => {});
    return agent;
  };
}
