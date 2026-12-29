import { estimateGapLabels, isUsageMonth, ratesFields, type AiUsageSummary, type ConnectionUsage,
  type Currency, type Rates, type UsageEvent } from '../utils/ai-pricing';
import { hasScheduleOffset, parseScheduleDate } from '../utils/schedule-time';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { usageAmount, usageAmounts, usageCount, usageError, usageResponse, usageSummary, usageTotals } from './usage-summary';

interface LegacyUsage {
  source: string; model: string; provider: string; requests: number; cost_reports: number; cost_usd?: number | null;
}

export type UsageConnection = Omit<ConnectionUsage, 'providerType'> & { providerType: string };
export type UsageEventView = Omit<UsageEvent, 'connectionId' | 'providerType' | 'pricingSnapshot'> & {
  pricingSnapshot: Pick<UsageEvent['pricingSnapshot'], keyof Rates | 'mode' | 'currency' | 'gap'
    | 'asOf' | 'reference' | 'updatedAt' | 'inputRule' | 'reasoningRule'>;
};

type MonthlyUsage = Pick<AiUsageSummary, 'month' | 'summary' | 'exchangeRate'> & { byConnectionModel: UsageConnection[] }
  & Partial<Pick<AiUsageSummary, 'legacyReportedOnly'>> & { rows?: never };
type OldUsage = { month?: string; rows: LegacyUsage[]; summary?: never; exchangeRate?: never; byConnectionModel?: never };

function legacyRow(row: unknown): row is LegacyUsage {
  return isRecord(row) && typeof row.source === 'string' && typeof row.provider === 'string' && typeof row.model === 'string'
    && usageCount(row.requests) && usageCount(row.cost_reports) && row.cost_reports <= row.requests
    && (row.cost_reports === 0 ? row.cost_usd === undefined || usageAmount(row.cost_usd)
      : typeof row.cost_usd === 'number' && usageAmount(row.cost_usd));
}

function connection(row: unknown): row is UsageConnection {
  return isRecord(row) && (row.connectionId === null || typeof row.connectionId === 'string')
    && typeof row.connectionName === 'string' && typeof row.providerType === 'string' && typeof row.modelId === 'string'
    && typeof row.deleted === 'boolean' && usageTotals(row);
}

export async function readSettingsUsage(fetcher: JsonFetcher, month: string | undefined, signal: AbortSignal):
  Promise<MonthlyUsage | OldUsage> {
  const { data, status } = await usageResponse(fetcher, month, signal);
  if (!('summary' in data)) {
    // Older servers returned only rows, with no connection totals or event history.
    if (('month' in data && !isUsageMonth(data.month)) || 'byConnectionModel' in data || 'byFeature' in data
      || 'exchangeRate' in data || 'featureRequests' in data || 'legacyReportedOnly' in data
      || !Array.isArray(data.rows) || !data.rows.every(legacyRow)
      || new Set(data.rows.map(row => JSON.stringify([row.source, row.provider, row.model]))).size !== data.rows.length) {
      throw usageError(status);
    }
    return { month: isUsageMonth(data.month) ? data.month : month, rows: data.rows };
  }
  const bill = usageSummary(data, status);
  const { byConnectionModel, legacyReportedOnly } = data;
  if (!Array.isArray(byConnectionModel) || !byConnectionModel.every(connection)
    || (legacyReportedOnly !== undefined && !usageAmounts(legacyReportedOnly))) throw usageError(status);
  const ids = new Set(byConnectionModel.map(row => JSON.stringify([row.connectionId, row.providerType, row.modelId])));
  if (ids.size !== byConnectionModel.length
    || byConnectionModel.reduce((sum, row) => sum + row.requests, 0) !== bill.summary.requests) throw usageError(status);
  return { ...bill, byConnectionModel, legacyReportedOnly };
}

const eventFailure = (status: number) => new JsonRequestError('请求明细不完整，请重新读取。', status);

function currency(value: unknown): value is Currency | null {
  return value === null || value === 'CNY' || value === 'USD';
}

function validEvent(row: unknown): row is UsageEventView {
  if (!isRecord(row) || typeof row.id !== 'string' || !row.id
    || typeof row.createdAt !== 'string' || !hasScheduleOffset(row.createdAt) || !Number.isFinite(parseScheduleDate(row.createdAt).getTime())
    || typeof row.feature !== 'string' || typeof row.connectionName !== 'string' || typeof row.modelId !== 'string'
    || typeof row.status !== 'string' || !['ok', 'partial', 'error'].includes(row.status)
    || typeof row.costStatus !== 'string' || !['provider_reported', 'estimated', 'free', 'unknown'].includes(row.costStatus)
    || !currency(row.providerReportedCurrency) || !usageAmount(row.providerReportedCost)
    || (row.providerReportedCost === null) !== (row.providerReportedCurrency === null)
    || (row.estimatedCost === null) !== (row.estimatedCurrency === null)
    || (row.costStatus === 'provider_reported' && row.providerReportedCost === null)
    || (row.costStatus === 'estimated' && row.estimatedCost === null)
    || !currency(row.estimatedCurrency) || !usageAmount(row.estimatedCost)
    || ![row.inputTokens, row.outputTokens, row.cacheReadTokens, row.cacheWriteTokens, row.reasoningTokens]
      .every(value => value === null || usageCount(value))) return false;
  const snapshot = row.pricingSnapshot;
  if (!isRecord(snapshot) || !currency(snapshot.currency)) return false;
  // A free override fixes the estimate at zero. It does not suppress an actual provider charge.
  if ((snapshot.mode === 'free') !== (row.costStatus === 'free')
    || (row.costStatus === 'free' && row.estimatedCost !== 0)
    || (row.estimatedCost !== null && row.estimatedCurrency !== snapshot.currency)) return false;
  return typeof snapshot.mode === 'string'
    && ['custom', 'free', 'preset', 'unknown'].includes(snapshot.mode)
    && (snapshot.gap === undefined || (typeof snapshot.gap === 'string' && Object.hasOwn(estimateGapLabels, snapshot.gap)))
    && [snapshot.reference, snapshot.asOf, snapshot.updatedAt].every(value => value === undefined || typeof value === 'string')
    && (snapshot.inputRule === 'cache_separate' || snapshot.inputRule === 'cache_included')
    && (snapshot.reasoningRule === 'separate_price' || snapshot.reasoningRule === 'output_price')
    && ratesFields.every(field => usageAmount(snapshot[field]));
}

export async function readUsageEvents(fetcher: JsonFetcher, month: string, signal: AbortSignal) {
  if (!isUsageMonth(month)) throw eventFailure(0);
  const { data, status } = await requestJson('/api/orbit/ai-usage/events?month=' + month + '&limit=50', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '请求明细读取失败。',
  });
  // The endpoint filters by the recorded account month. A UTC timestamp alone cannot recover that month.
  if (!hasFinalJsonStatus(data, status) || ('month' in data && data.month !== month)
    || !Array.isArray(data.events) || data.events.length > 50 || !data.events.every(validEvent)
    || new Set(data.events.map(row => row.id)).size !== data.events.length) throw eventFailure(status);
  return data.events;
}
