import { isUsageMonth, type Amounts, type UsageTotals } from '../utils/ai-pricing';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export function usageCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function usageAmount(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

export function usageAmounts(value: unknown): value is Amounts {
  return isRecord(value) && usageAmount(value.USD) && usageAmount(value.CNY);
}

export function usageTotals(row: unknown): row is UsageTotals {
  if (!isRecord(row) || !usageCount(row.requests) || !usageCount(row.tokenReports)
    || !usageCount(row.missingTokenRequests) || row.tokenReports + row.missingTokenRequests !== row.requests
    || !usageAmounts(row.providerReported) || !usageAmounts(row.estimated)) return false;
  const requests = row.requests;
  return [row.freeRequests, row.unknownCostRequests, row.unpricedRequests]
    .every(value => usageCount(value) && value <= requests)
    // A single request may contribute to both coverage counts.
    && [row.providerReports, row.estimatedReports].every(value => value === undefined || (usageCount(value) && value <= requests))
    && [row.inputTokens, row.outputTokens, row.totalTokens, row.cacheReadTokens, row.cacheWriteTokens, row.reasoningTokens]
      .every(value => value === null || usageCount(value));
}

export function usageError(status: number) {
  return new JsonRequestError('AI 用量不完整或月份不符。', status);
}

// A blank selection lets the server choose the account's current month.
export async function usageResponse(fetcher: JsonFetcher, month: string | undefined, signal: AbortSignal) {
  if (month !== undefined && !isUsageMonth(month)) throw usageError(0);
  const { data, status } = await requestJson('/api/orbit/ai-usage' + (month ? '?month=' + month : ''), {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '暂时无法读取 AI 用量。',
  });
  if (!hasFinalJsonStatus(data, status) || (month && 'month' in data && data.month !== month)) throw usageError(status);
  return { data, status };
}

export function validExchangeRate(value: unknown): value is number {
  return typeof value === 'number' && value >= .1 && value <= 100;
}

export function usageSummary(data: Record<string, unknown>, status: number) {
  const { month, exchangeRate, summary } = data;
  if (!isUsageMonth(month) || !validExchangeRate(exchangeRate) || !usageTotals(summary)) throw usageError(status);
  return { month, exchangeRate, summary };
}

export async function readReportUsage(fetcher: JsonFetcher, month: string | undefined, signal: AbortSignal) {
  const { data, status } = await usageResponse(fetcher, month, signal);
  const bill = usageSummary(data, status);
  // Old costs can be grouped into one bucket while actual call counts remain distinct.
  const source = 'featureRequests' in data ? data.featureRequests : data.byFeature;
  if (!Array.isArray(source)) throw usageError(status);
  const seen = new Set<string>();
  const features = source.map(row => {
    if (!isRecord(row) || typeof row.feature !== 'string' || !row.feature.trim() || seen.has(row.feature)
      || !usageCount(row.requests)) throw usageError(status);
    seen.add(row.feature);
    return { feature: row.feature, requests: row.requests };
  });
  if (features.reduce((total, row) => total + row.requests, 0) !== bill.summary.requests) throw usageError(status);
  return { ...bill, features };
}
