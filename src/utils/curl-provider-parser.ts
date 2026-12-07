import type { ApiProvider } from './ai-selection';

export interface CurlProviderFields {
  baseUrl: string;
  apiKey?: string;
  model?: string;
  serviceName: string;
  providerType?: ApiProvider;
}

const endpoint = /\/(?:chat\/completions|responses|embeddings|models|messages|completions|images\/generations|audio\/(?:speech|transcriptions|translations))\/*$/i;
const geminiEndpoint = /\/models\/([^/:]+):(?:streamGenerateContent|generateContent|embedContent|countTokens)\/*$/;
const knownServices: Record<string, string> = {
  deepseek: 'DeepSeek', openrouter: 'OpenRouter', openai: 'OpenAI', googleapis: 'Google Gemini',
  siliconflow: 'SiliconFlow', moonshot: 'Moonshot', tokenhub: 'TokenHub',
};
const stripBold = (value: string) => value.replace(/^\*\*(.*?)\*\*$/s, '$1');
const unwrapMarkdown = (value: string) => stripBold(stripBold(value).replace(/^(`+)([^`\r\n]+)\1$/, '$2'));

function bodyModel(body: string) {
  let value: unknown;
  try { value = JSON.parse(body)?.model; }
  catch {
    // Recover a complete top-level model field from a truncated object.
    let depth = 0;
    let previous = '';
    if (!body.trimStart().startsWith('{')) return;
    for (const token of body.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],]/g)) {
      if (depth === 1 && (previous === '{' || previous === ',') && token[0] === '"model"') {
        const match = /^\s*:\s*("(?:[^"\\]|\\.)*")/.exec(body.slice(token.index! + token[0].length));
        if (match) try { value = JSON.parse(match[1]); } catch { /* Invalid JSON string. */ }
        break;
      }
      if (token[0] === '{' || token[0] === '[') depth++;
      if (token[0] === '}' || token[0] === ']') depth--;
      previous = token[0];
    }
  }
  return typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,200}$/.test(value) ? value : undefined;
}

/** Read selected literal cURL arguments in memory. No shell expansion or request execution. */
export function parseCurlProvider(source: string): CurlProviderFields {
  const command = source.replace(/^\s*```[^\r\n]*$/gm, '')
    .replace(/\\[ \t]*\r?\n/g, ' ')
    .replace(/\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/gi, '$1')
    .trim();
  // A word is a sequence of unquoted fragments or matching single/double-quoted fragments.
  const words = command.match(/(?:'[^']*(?:'|$)|"(?:[^"\\]|\\.)*(?:"|$)|\\[^\r\n]|[^\s'"\\;|&<>])+|[;|&<>]/g) ?? [];
  const separator = words.findIndex(word => /^[;|&<>]$/.test(word));
  const args = words.slice(0, separator < 0 ? undefined : separator)
    .map(word => stripBold(word).replace(/'([^']*)(?:'|$)|"((?:[^"\\]|\\.)*)(?:"|$)|\\(.)/gs,
      (_, single, double, escaped) => single ?? double?.replace(/\\(["\\$\x60])/g, '$1') ?? escaped));
  if (args.shift()?.toLowerCase() !== 'curl') throw new Error('请粘贴以 curl 开头的命令。');

  let address: string | undefined, apiKey: string | undefined, model: string | undefined;
  let anthropicKey = false;
  for (let index = 0; index < args.length; index++) {
    const arg = unwrapMarkdown(args[index]);
    const option = /^(--(?:url|header|data|data-raw|data-binary|request)|-[HdX])(?:=(.*)|$)/s.exec(arg);
    if (!option) {
      if (!address && /^[a-z][a-z\d+.-]*:\/\//i.test(arg)) address = arg;
      continue;
    }
    const value = option[2] ?? args[++index] ?? '';
    switch (option[1]) {
      case '--url': address ??= value; break;
      case '-H':
      case '--header': {
        const header = /^\s*(authorization|x-api-key|api-key|x-goog-api-key)\s*:\s*(.+?)\s*$/i.exec(value);
        if (header?.[1].toLowerCase() === 'x-api-key') anthropicKey = true;
        const rawKey = header?.[1].toLowerCase() === 'authorization' ? /^Bearer\s+(\S+)$/i.exec(header[2])?.[1] : header?.[2];
        const candidate = rawKey && unwrapMarkdown(rawKey);
        if (candidate && /^[\x21-\x7e]{8,4096}$/.test(candidate)) apiKey ??= candidate;
        break;
      }
      case '-d':
      case '--data':
      case '--data-raw':
      case '--data-binary': model ??= bodyModel(stripBold(value)); break;
    }
  }

  let url: URL;
  try {
    if (!address || !/^https:\/\//i.test(unwrapMarkdown(address))) throw new Error();
    url = new URL(unwrapMarkdown(address));
    if (url.username || url.password) throw new Error();
  } catch { throw new Error('请使用有效的 HTTPS 服务地址，且不要在地址中填写凭据。'); }

  const gemini = url.hostname === 'generativelanguage.googleapis.com' ? geminiEndpoint.exec(url.pathname) : null;
  model ??= gemini?.[1];
  const path = (gemini ? url.pathname.slice(0, gemini.index) : url.pathname.replace(endpoint, '')).replace(/\/+$/, '');
  const baseUrl = url.origin + path;
  const host = url.hostname.split('.').find(part => part !== 'api' && part !== 'www') ?? url.hostname;
  const serviceName = Object.hasOwn(knownServices, host) ? knownServices[host] : (host[0].toUpperCase() + host.slice(1)).slice(0, 60);
  // Keep recognized credentials out of every ordinary form field, even for malformed examples.
  if (baseUrl.length > 500 || apiKey && [decodeURI(baseUrl), model, serviceName].some(field => field?.includes(apiKey))) {
    throw new Error('服务地址或模型无效。请将凭据放在鉴权请求头中。');
  }
  const anthropic = url.hostname === 'api.anthropic.com' || anthropicKey && /\/messages\/*$/.test(url.pathname);
  return { baseUrl, apiKey, model, serviceName, ...(anthropic ? { providerType: 'anthropic' } : {}) };
}
