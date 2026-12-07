import type { AiProvider } from '../src/utils/ai-selection.js';
import { emptyRates, type Currency, type PricingPreset } from '../src/utils/ai-pricing.js';
import { defaultAiEndpoint } from './ai-provider-catalog.js';

const sources = {
  openai: 'https://developers.openai.com/api/docs/pricing',
  gemini: 'https://ai.google.dev/gemini-api/docs/pricing',
  anthropic: 'https://platform.claude.com/docs/en/about-claude/pricing',
  deepseek: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
};

interface CatalogEntry extends PricingPreset {
  provider: 'openai' | 'gemini' | 'anthropic' | 'openai_compatible';
  maxInput?: number;
}

function entry(provider: CatalogEntry['provider'], modelId: string, inputPer1m: number, outputPer1m: number,
  cacheReadPer1m: number, reference: string, options: { aliases?: string[]; cacheWritePer1m?: number; maxInput?: number } = {}): CatalogEntry {
  const currency: Currency = provider === 'openai_compatible' ? 'CNY' : 'USD';
  const sourceUrl = sources[provider === 'openai_compatible' ? 'deepseek' : provider];
  return { ...emptyRates, provider, modelId, currency, sourceUrl, reference, inputPer1m, outputPer1m, cacheReadPer1m, ...options };
}

// Reference tariffs describe a specified tier, not the user's provider invoice.
const openaiReference = '官方标准 API 参考价';
const geminiReference = '官方标准付费档，文本与图像输入，不含缓存存储或联网费用';
const anthropicReference = '官方标准 API 参考价，缓存写入默认按 5 分钟档，回传 1 小时时按对应档';
const deepseekReference = 'DeepSeek 官方人民币高峰参考价，不推算闲时优惠';
const presets: CatalogEntry[] = [
  entry('openai', 'gpt-4.1', 2, 8, .5, openaiReference, { aliases: ['gpt-4.1-2025-04-14'] }),
  entry('openai', 'gpt-4.1-mini', .4, 1.6, .1, openaiReference, { aliases: ['gpt-4.1-mini-2025-04-14'] }),
  entry('openai', 'gpt-4.1-nano', .1, .4, .025, openaiReference, { aliases: ['gpt-4.1-nano-2025-04-14'] }),
  entry('openai', 'gpt-4o', 2.5, 10, 1.25, openaiReference, { aliases: ['gpt-4o-2024-08-06', 'gpt-4o-2024-11-20'] }),
  entry('openai', 'gpt-4o-mini', .15, .6, .075, openaiReference, { aliases: ['gpt-4o-mini-2024-07-18'] }),
  entry('openai', 'gpt-5', 1.25, 10, .125, openaiReference, { aliases: ['gpt-5-2025-08-07'] }),
  entry('openai', 'gpt-5-mini', .25, 2, .025, openaiReference, { aliases: ['gpt-5-mini-2025-08-07'] }),
  entry('openai', 'o3', 2, 8, .5, openaiReference, { aliases: ['o3-2025-04-16'] }),
  entry('openai', 'o4-mini', 1.1, 4.4, .275, openaiReference, { aliases: ['o4-mini-2025-04-16'] }),
  entry('gemini', 'gemini-4-hydrogen', 1.5, 7.5, .075, geminiReference),
  entry('gemini', 'gemini-3.5-flash-lite', .3, 2.5, .03, geminiReference),
  entry('gemini', 'gemini-2.5-flash-lite', .1, .4, .01, geminiReference),
  entry('anthropic', 'claude-sonnet-5-5', 2, 10, .1, anthropicReference, { cacheWritePer1m: 2.5 }),
  entry('anthropic', 'claude-opus-5-5', 4, 20, .2, anthropicReference, { cacheWritePer1m: 5 }),
  entry('anthropic', 'claude-haiku-5-5', .1, .5, .01, anthropicReference + '，输入至多 100K', { cacheWritePer1m: .125, maxInput: 100_000 }),
  entry('anthropic', 'claude-sonnet-4-6', 3, 15, .3, anthropicReference, { cacheWritePer1m: 3.75 }),
  entry('anthropic', 'claude-haiku-4-5', 1, 5, .1, anthropicReference, { aliases: ['claude-haiku-4-5-20251001'], cacheWritePer1m: 1.25 }),
  entry('openai_compatible', 'deepseek-flash', 2, 8, .04, deepseekReference),
  entry('openai_compatible', 'deepseek-v4-pro', 9, 27, .3, deepseekReference),
];

export const aiPricingCatalog = { catalogVersion: '2026-12-07.1', asOf: '2026-12-07', presets };

export function matchAiPricingPreset(provider: AiProvider, baseUrl: string, model: string): CatalogEntry | undefined {
  if (provider === 'openai_compatible') {
    if (baseUrl !== 'https://api.deepseek.com' && baseUrl !== 'https://api.deepseek.com/v1') return;
  } else if (!baseUrl || defaultAiEndpoint(provider) !== baseUrl) {
    return;
  }
  return presets.find(preset => preset.provider === provider && (preset.modelId === model || preset.aliases?.includes(model)));
}
