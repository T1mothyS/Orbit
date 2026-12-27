import type { AiConnection, AiProvider } from './ai-selection';

export type Currency = 'USD' | 'CNY';
export type PricingMode = 'preset' | 'custom' | 'free';
export type CostStatus = 'provider_reported' | 'estimated' | 'free' | 'unknown';
export type EstimateGap = 'unpriced' | 'missing_tokens' | 'invalid_breakdown' | 'unsupported_tier';
export const DEFAULT_USD_TO_CNY = 7.2;
export const ratesFields = ['inputPer1m', 'outputPer1m', 'cacheReadPer1m', 'cacheWritePer1m', 'reasoningPer1m'] as const;
export type Rates = Record<typeof ratesFields[number], number | null>;
export const emptyRates: Rates = { inputPer1m: null, outputPer1m: null, cacheReadPer1m: null, cacheWritePer1m: null, reasoningPer1m: null };

export interface ModelPricing extends Rates {
  connectionId: string; modelId: string; pricingMode: PricingMode; currency: Currency; updatedAt?: string;
}
export interface PricingPreset extends Rates {
  provider: AiProvider; modelId: string; aliases?: string[]; currency: Currency; sourceUrl: string; reference: string;
}
export interface PricingSnapshot extends Rates {
  mode: PricingMode | 'unknown'; currency: Currency | null; modelId: string; sourceModelId?: string;
  catalogVersion?: string; asOf?: string; sourceUrl?: string; reference?: string; updatedAt?: string;
  inputRule: 'cache_included' | 'cache_separate';
  cacheReadRule: 'separate_price' | 'input_price';
  cacheWriteRule: 'separate_price' | 'input_price' | 'included_in_input';
  reasoningRule: 'separate_price' | 'output_price';
  gap?: EstimateGap;
  ratedInputTokens?: number; ratedOutputTokens?: number;
  ratedCacheReadTokens?: number; ratedCacheWriteTokens?: number; ratedReasoningTokens?: number;
  cacheWriteLongPer1m?: number; ratedCacheWriteLongTokens?: number;
}

export interface TokenAmounts {
  inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null;
  cacheWriteTokens: number | null; reasoningTokens: number | null; totalTokens: number | null;
}
export interface Amounts { USD: number | null; CNY: number | null }
export interface UsageTotals extends TokenAmounts {
  providerReports?: number; estimatedReports?: number;
  requests: number; tokenReports: number; providerReported: Amounts; estimated: Amounts;
  freeRequests: number; unknownCostRequests: number; unpricedRequests: number; missingTokenRequests: number;
}
export interface ConnectionUsage extends UsageTotals {
  connectionId: string | null; connectionName: string; providerType: AiProvider; modelId: string; deleted: boolean;
}
export interface AiUsageSummary {
  month: string; exchangeRate: number; summary: UsageTotals; legacyReportedOnly: Amounts;
  featureRequests?: { feature: string; requests: number }[];
  byFeature: (UsageTotals & { feature: string })[]; byConnectionModel: ConnectionUsage[];
}
export interface UsageEvent extends Omit<TokenAmounts, 'totalTokens'> {
  id: string; createdAt: string; feature: string; providerType: AiProvider; connectionId: string;
  connectionName: string; modelId: string; status: 'ok' | 'partial' | 'error'; costStatus: CostStatus;
  providerReportedCost: number | null; providerReportedCurrency: Currency | null;
  estimatedCost: number | null; estimatedCurrency: Currency | null; pricingSnapshot: PricingSnapshot;
}
export interface PricingSettings {
  connections: AiConnection[]; overrides: ModelPricing[]; catalog: { catalogVersion: string; asOf: string; presets: PricingPreset[] };
  usdToCnyRate: number;
}

export const featureLabels: Record<string, string> = {
  chat: '对话', orbit: '对话', home: '首页推荐', experience: '经历复盘', weekly_insights: '个人周报',
  ai_import: 'AI 导入', email_import: '邮件导入', prompt_optimize: '记事优化', proactive: '主动提醒',
  test: '连接测试', probe: '能力探测', legacy_unassigned: '旧版未分配功能',
};
export const costStatusLabels: Record<CostStatus, string> = {
  provider_reported: '服务商回传', estimated: 'Orbit 预估', free: '免费', unknown: '未知',
};
export const estimateGapLabels: Record<EstimateGap, string> = {
  unpriced: '未定价', missing_tokens: 'Token 未提供', invalid_breakdown: 'Token 分项无效', unsupported_tier: '超出参考价适用范围',
};

export function formatMoney(amount: number | null, currency: Currency): string {
  if (amount === null) return '未知';
  const symbol = currency === 'USD' ? '$' : '¥';
  if (amount > 0 && amount < 0.00000001) return '< ' + symbol + '0.00000001';
  return symbol + amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
}

export function formatAmounts(amounts: Amounts): string {
  const parts = (['USD', 'CNY'] as const).flatMap(currency => amounts[currency] === null ? [] : [formatMoney(amounts[currency], currency)]);
  return parts.length ? parts.join(' · ') : '未知';
}

export function referenceCny(amounts: Amounts, rate: number): number | null {
  if (amounts.USD === null && amounts.CNY === null) return null;
  return (amounts.CNY ?? 0) + (amounts.USD ?? 0) * rate;
}

export const formatTokens = (value: number | null) => value === null ? '未知' : value.toLocaleString('zh-CN');
export const isUsageMonth = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
