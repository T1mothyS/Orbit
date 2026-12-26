import { AI_PROVIDER_NAMES, isModelId, parseAiTarget, type AiProvider, type AiTarget } from '../src/utils/ai-selection.js';
import { DEFAULT_USD_TO_CNY, emptyRates, ratesFields, type CostStatus, type Currency, type EstimateGap,
  type ModelPricing, type PricingMode, type PricingSnapshot, type Rates, type TokenAmounts } from '../src/utils/ai-pricing.js';
import { AiConnectionError, assertConnectionModelSafe } from './ai-connection-store.js';
import { accountModelFilter, assertAccountModelsSafe } from './ai-credential-source.js';
import { aiPricingCatalog, matchAiPricingPreset } from './ai-pricing-catalog.js';
import { queryAll, queryOne, run } from './database/connection.js';

const selectPricing = `SELECT connection_id AS connectionId, model_id AS modelId, pricing_mode AS pricingMode, currency,
  input_per_1m AS inputPer1m, output_per_1m AS outputPer1m, cache_read_per_1m AS cacheReadPer1m,
  cache_write_per_1m AS cacheWritePer1m, reasoning_per_1m AS reasoningPer1m, updated_at AS updatedAt
  FROM ai_model_pricing WHERE user_id=?`;

export function getAiModelPricing(userId: string) {
  const sensitive = accountModelFilter(userId);
  return queryAll<ModelPricing>(selectPricing + ' ORDER BY connection_id,model_id', [userId])
    .filter(row => isModelId(row.modelId) && !sensitive(row.modelId));
}

function pricingTarget(userId: string, raw: unknown): AiTarget {
  let target: AiTarget;
  try { target = parseAiTarget(raw); }
  catch { throw new AiConnectionError('请选择有效的 AI 连接与模型'); }
  if (target.connectionId === 'workbuddy' || target.connectionId === 'chatgpt') {
    assertAccountModelsSafe(userId, [target.modelId]);
  } else {
    assertConnectionModelSafe(userId, target.connectionId, target.modelId);
  }
  return target;
}

export function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

const pricingModes: PricingMode[] = ['preset', 'custom', 'free'];
export function saveModelPricing(userId: string, raw: unknown) {
  const target = pricingTarget(userId, raw);
  const body = raw as Record<string, unknown>;
  const pricingMode = pricingModes.find(mode => mode === body.pricingMode);
  const currency = body.currency;
  if (!pricingMode || (currency !== 'USD' && currency !== 'CNY')) throw new AiConnectionError('请选择定价方式与币种');
  const rates = { ...emptyRates };
  if (pricingMode === 'custom') {
    for (const field of ratesFields) {
      const value = body[field];
      if (value == null) continue;
      const number = amount(value);
      if (number === null) throw new AiConnectionError('单价须为非负有限数字');
      rates[field] = number;
    }
    if (rates.inputPer1m === null || rates.outputPer1m === null)
      throw new AiConnectionError('自定义价格必须填写输入和输出单价');
  }
  const updatedAt = new Date().toISOString();
  run(`INSERT INTO ai_model_pricing (user_id,connection_id,model_id,pricing_mode,currency,
    input_per_1m,output_per_1m,cache_read_per_1m,cache_write_per_1m,reasoning_per_1m,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(user_id,connection_id,model_id) DO UPDATE SET pricing_mode=excluded.pricing_mode,currency=excluded.currency,
    input_per_1m=excluded.input_per_1m,output_per_1m=excluded.output_per_1m,cache_read_per_1m=excluded.cache_read_per_1m,
    cache_write_per_1m=excluded.cache_write_per_1m,reasoning_per_1m=excluded.reasoning_per_1m,updated_at=excluded.updated_at`,
  [userId, target.connectionId, target.modelId, pricingMode, currency, ...ratesFields.map(field => rates[field]), updatedAt]);
  return { ...target, ...rates, pricingMode, currency, updatedAt } satisfies ModelPricing;
}

export function deleteModelPricing(userId: string, raw: unknown) {
  const target = pricingTarget(userId, raw);
  run('DELETE FROM ai_model_pricing WHERE user_id=? AND connection_id=? AND model_id=?',
    [userId, target.connectionId, target.modelId]);
}

export function getUsdToCnyRate(userId: string): number {
  const row = queryOne<{ ai_pricing_preferences: string | null }>(
    'SELECT ai_pricing_preferences FROM orbit_preferences WHERE user_id=?', [userId]);
  if (row?.ai_pricing_preferences) {
    try {
      const rate = amount(JSON.parse(row.ai_pricing_preferences)?.usdToCnyRate);
      if (rate !== null && rate >= .1 && rate <= 100) return rate;
    } catch { /* Unreadable legacy preferences fall back to the default reference rate. */ }
  }
  return DEFAULT_USD_TO_CNY;
}

export function saveUsdToCnyRate(userId: string, value: unknown): number {
  const rate = amount(value);
  if (rate === null || rate < .1 || rate > 100) throw new AiConnectionError('参考汇率须在 0.1 至 100 之间');
  run(`INSERT INTO orbit_preferences(user_id,ai_pricing_preferences) VALUES (?,?)
    ON CONFLICT(user_id) DO UPDATE SET ai_pricing_preferences=excluded.ai_pricing_preferences`,
  [userId, JSON.stringify({ usdToCnyRate: rate })]);
  return rate;
}

interface PricingQuote { snapshot: PricingSnapshot; maxInput?: number }

export function capturePricing(userId: string, provider: AiProvider, connectionId: string, baseUrl: string, modelId: string): PricingQuote {
  const pricing = queryOne<ModelPricing>(selectPricing + ' AND connection_id=? AND model_id=?', [userId, connectionId, modelId]);
  const preset = matchAiPricingPreset(provider, baseUrl, modelId);
  const mode = pricing?.pricingMode === 'custom' || pricing?.pricingMode === 'free' ? pricing.pricingMode : preset ? 'preset' : 'unknown';
  const chosen: Rates | undefined = mode === 'preset' ? preset : mode === 'custom' ? pricing : undefined;
  const snapshot: PricingSnapshot = {
    ...emptyRates,
    mode, modelId, currency: mode === 'preset' ? preset!.currency : mode === 'unknown' ? null : pricing!.currency,
    ...(mode === 'preset' && { sourceModelId: preset!.modelId, catalogVersion: aiPricingCatalog.catalogVersion,
      asOf: aiPricingCatalog.asOf, sourceUrl: preset!.sourceUrl, reference: preset!.reference }),
    ...(pricing?.updatedAt && { updatedAt: pricing.updatedAt }),
    inputRule: provider === 'anthropic' || provider === 'workbuddy' ? 'cache_separate' : 'cache_included',
    cacheReadRule: chosen?.cacheReadPer1m != null ? 'separate_price' : 'input_price',
    cacheWriteRule: chosen?.cacheWritePer1m != null ? 'separate_price'
      : provider === 'anthropic' || provider === 'workbuddy' ? 'input_price' : 'included_in_input',
    reasoningRule: chosen?.reasoningPer1m != null ? 'separate_price' : 'output_price',
  };
  for (const field of ratesFields) snapshot[field] = chosen?.[field] ?? null;
  if (mode === 'preset' && provider === 'anthropic' && snapshot.inputPer1m !== null)
    snapshot.cacheWriteLongPer1m = snapshot.inputPer1m * 2;
  return { snapshot, maxInput: mode === 'preset' ? preset?.maxInput : undefined };
}

export interface ReportedCost { amount: number; currency: Currency }

export function calculateAiCost(quote: PricingQuote, tokens: TokenAmounts & { cacheWriteLongTokens?: number | null }, reported: ReportedCost | null) {
  const snapshot = { ...quote.snapshot };
  const { inputTokens: input, outputTokens: output, cacheReadTokens, cacheWriteTokens, reasoningTokens } = tokens;
  let estimatedCost: number | null = null;
  let gap: EstimateGap | undefined;
  if (snapshot.mode === 'free') estimatedCost = 0;
  else if (snapshot.mode === 'unknown' || snapshot.inputPer1m === null || snapshot.outputPer1m === null) gap = 'unpriced';
  else if (input === null || output === null) gap = 'missing_tokens';
  else if (quote.maxInput !== undefined && input + (snapshot.inputRule === 'cache_separate'
    ? (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) : 0) > quote.maxInput) gap = 'unsupported_tier';
  else {
    const read = cacheReadTokens ?? 0;
    const write = snapshot.cacheWriteRule === 'included_in_input' ? 0 : cacheWriteTokens ?? 0;
    const longWrite = snapshot.cacheWriteLongPer1m ? tokens.cacheWriteLongTokens ?? 0 : 0;
    const reasoning = snapshot.reasoningRule === 'separate_price' ? reasoningTokens ?? 0 : 0;
    const regularInput = snapshot.inputRule === 'cache_separate' ? input : input - read - write;
    const regularOutput = output - reasoning;
    if (regularInput < 0 || regularOutput < 0 || longWrite > write || (reasoningTokens ?? 0) > output) gap = 'invalid_breakdown';
    else {
      const total = regularInput * (snapshot.inputPer1m / 1_000_000) + regularOutput * (snapshot.outputPer1m / 1_000_000)
        + read * ((snapshot.cacheReadPer1m ?? snapshot.inputPer1m) / 1_000_000)
        + (write - longWrite) * ((snapshot.cacheWritePer1m ?? snapshot.inputPer1m) / 1_000_000)
        + longWrite * ((snapshot.cacheWriteLongPer1m ?? 0) / 1_000_000)
        + reasoning * ((snapshot.reasoningPer1m ?? snapshot.outputPer1m) / 1_000_000);
      estimatedCost = amount(total);
      if (estimatedCost === null) gap = 'invalid_breakdown';
      else Object.assign(snapshot, { ratedInputTokens: regularInput, ratedOutputTokens: regularOutput,
        ratedCacheReadTokens: read, ratedCacheWriteTokens: write, ratedReasoningTokens: reasoning,
        ...(snapshot.cacheWriteLongPer1m !== undefined && { ratedCacheWriteLongTokens: longWrite }) });
    }
  }
  if (gap) snapshot.gap = gap;
  const costStatus: CostStatus = snapshot.mode === 'free' ? 'free' : reported ? 'provider_reported'
    : estimatedCost !== null ? 'estimated' : 'unknown';
  return { estimatedCost, estimatedCurrency: estimatedCost === null ? null : snapshot.currency, costStatus, snapshot };
}

export const defaultConnectionName = (provider: AiProvider) => AI_PROVIDER_NAMES[provider];
