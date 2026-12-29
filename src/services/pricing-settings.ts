import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { isAiConnectionId, isAiProvider, isModelId } from '../utils/ai-selection';
import { isValidDateKey } from '../utils/date-key';
import { ratesFields, type ModelPricing, type PricingSettings } from '../utils/ai-pricing';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { validExchangeRate } from './usage-summary';

type PricingConnection = Pick<PricingSettings['connections'][number], 'id' | 'providerType' | 'name' | 'connected' | 'defaultModel'>;
export type PricingView = Pick<PricingSettings, 'overrides' | 'usdToCnyRate'> & {
  connections: PricingConnection[];
  catalog: Pick<PricingSettings['catalog'], 'asOf'>;
};

function connection(value: unknown): value is PricingConnection {
  return isRecord(value) && isAiConnectionId(value.id) && isAiProvider(value.providerType)
    && typeof value.name === 'string' && !!value.name.trim() && typeof value.connected === 'boolean'
    && typeof value.defaultModel === 'string';
}

function modelPrice(value: unknown): value is ModelPricing {
  if (!isRecord(value) || !isAiConnectionId(value.connectionId)
    || !isModelId(value.modelId) || (value.currency !== 'USD' && value.currency !== 'CNY')) return false;
  const mode = value.pricingMode;
  if (mode !== 'custom' && mode !== 'free' && mode !== 'preset') return false;
  return ratesFields.every(field => {
    const amount = value[field];
    if (mode !== 'custom') return amount === null;
    if (amount === null) return field !== 'inputPer1m' && field !== 'outputPer1m';
    return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0;
  }) && (value.updatedAt === undefined || typeof value.updatedAt === 'string');
}

export async function readPricingSettings(fetcher: JsonFetcher, signal: AbortSignal): Promise<PricingView> {
  const { data, status } = await requestJson('/api/orbit/ai-pricing', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '暂时无法读取价格与汇率。',
  });
  const { connections, overrides, usdToCnyRate, catalog } = data;
  if (!hasFinalJsonStatus(data, status) || !validExchangeRate(usdToCnyRate)
    || !isRecord(catalog) || typeof catalog.asOf !== 'string' || !isValidDateKey(catalog.asOf)
    || !Array.isArray(connections) || !connections.every(connection)
    || new Set(connections.map(item => item.id)).size !== connections.length
    || !Array.isArray(overrides) || !overrides.every(modelPrice)
    || new Set(overrides.map(item => JSON.stringify([item.connectionId, item.modelId]))).size !== overrides.length) {
    throw new JsonRequestError('价格与汇率信息不完整，请重新读取。', status);
  }
  // Previously configured models can outlive a connection. Keep the override without inventing a selectable target.
  return {
    connections: connections.map(({ id, providerType, name, connected, defaultModel }) =>
      // An invalid suggestion must not select a different, already priced model after trimming.
      ({ id, providerType, name, connected, defaultModel: isModelId(defaultModel) ? defaultModel : '' })),
    overrides, usdToCnyRate, catalog: { asOf: catalog.asOf },
  };
}

export type PricingChange =
  | { kind: 'rate'; usdToCnyRate: number }
  | { kind: 'model'; pricing: ModelPricing }
  | { kind: 'reset'; connectionId: string; modelId: string };

function samePrice(actual: ModelPricing, expected: ModelPricing) {
  return actual.connectionId === expected.connectionId && actual.modelId === expected.modelId
    && actual.pricingMode === expected.pricingMode && actual.currency === expected.currency
    && ratesFields.every(field => expected[field] === actual[field]);
}

export function matchesPricing(current: PricingView, change: PricingChange) {
  if (change.kind === 'rate') return current.usdToCnyRate === change.usdToCnyRate;
  if (change.kind === 'model') return current.overrides.some(item => samePrice(item, change.pricing));
  return !current.overrides.some(item => item.connectionId === change.connectionId && item.modelId === change.modelId);
}

export function applyPricing(current: PricingView, change: PricingChange): PricingView {
  if (change.kind === 'rate') return { ...current, usdToCnyRate: change.usdToCnyRate };
  const target = change.kind === 'model' ? change.pricing : change;
  const remaining = current.overrides.filter(item => item.connectionId !== target.connectionId || item.modelId !== target.modelId);
  return { ...current, overrides: change.kind === 'model' ? [...remaining, change.pricing] : remaining };
}

function payload(change: PricingChange) {
  if (change.kind === 'rate') return { usdToCnyRate: change.usdToCnyRate };
  if (change.kind === 'reset') return { connectionId: change.connectionId, modelId: change.modelId };
  const { connectionId, modelId, pricingMode, currency } = change.pricing;
  return { connectionId, modelId, pricingMode, currency,
    ...(pricingMode === 'custom' ? Object.fromEntries(ratesFields.map(key => [key, change.pricing[key]])) : {}) };
}

export async function savePricingChange(fetcher: JsonFetcher, change: PricingChange): Promise<PricingChange> {
  const path = change.kind === 'rate' ? '/api/orbit/ai-pricing/rate' : '/api/orbit/ai-pricing';
  try {
    const { data, status } = await requestJson(path, {
      fetcher, method: change.kind === 'reset' ? 'DELETE' : 'PUT', body: payload(change),
      signal: AbortSignal.timeout(20_000), fallback: '暂时无法保存定价。',
    });
    if (!hasFinalJsonStatus(data, status)) throw unknownWrite();
    if (change.kind === 'rate' && data.usdToCnyRate === change.usdToCnyRate) return change;
    if (change.kind === 'reset' && data.deleted === true) return change;
    if (change.kind === 'model' && modelPrice(data.pricing) && samePrice(data.pricing, change.pricing)) {
      return { kind: 'model', pricing: data.pricing };
    }
    throw unknownWrite();
  } catch (reason) {
    if (definiteRejection(reason)) throw reason;
    throw unknownWrite(reason);
  }
}
