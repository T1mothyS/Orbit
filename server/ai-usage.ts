import { randomUUID } from 'node:crypto';
import { isApiProvider, isByokProvider } from '../src/utils/ai-selection.js';
import type { Amounts, AiUsageSummary, ConnectionUsage, Currency, TokenAmounts, UsageEvent, UsageTotals } from '../src/utils/ai-pricing.js';
import { legacyConnectionId } from './ai-connection-store.js';
import { amount, calculateAiCost, capturePricing, defaultConnectionName, getUsdToCnyRate, type ReportedCost } from './ai-pricing-store.js';
import { queryAll, queryOne, run } from './database/connection.js';
import type { AiProviderId, ProviderRequest } from './ai-provider-contract.js';
import { getReminder } from './database/queries/preferences.js';
import { dateInZone } from './orbit-time.js';
import { assertPersistenceReady, DurabilityUnknown, withPersistenceTransaction } from './persistence.js';

type UsageRequest = Pick<ProviderRequest, 'userId' | 'model' | 'usageSource' | 'feature' | 'connectionId' | 'connectionName' | 'connectionBaseUrl'>;
type RequestStatus = UsageEvent['status'];
const day = 86_400_000;

export function usageMonth(userId: string, now = new Date()): string {
  return dateInZone(now, getReminder(userId)?.timezone || process.env.APP_TIMEZONE || 'Asia/Shanghai').slice(0, 7);
}

function token(...values: unknown[]): number | null {
  const value = values.find(item => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0);
  return typeof value === 'number' ? value : null;
}
function object(value: unknown) {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export function normalizeAiTokens(value: unknown, provider: AiProviderId): TokenAmounts & { cacheWriteLongTokens: number | null } {
  const usage = object(value);
  const prompt = object(usage.prompt_tokens_details);
  const input = object(usage.input_tokens_details);
  const completion = object(usage.completion_tokens_details);
  const output = object(usage.output_tokens_details);
  const inputTokens = token(usage.input_tokens, usage.prompt_tokens);
  const outputTokens = token(usage.output_tokens, usage.completion_tokens);
  const cacheReadTokens = token(usage.cache_read_input_tokens, input.cached_tokens, prompt.cached_tokens, usage.prompt_cache_hit_tokens);
  const writes = object(usage.cache_creation);
  const shortWrite = token(writes.ephemeral_5m_input_tokens), longWrite = token(writes.ephemeral_1h_input_tokens);
  const cacheWriteTokens = token(usage.cache_creation_input_tokens, usage.cache_write_input_tokens, input.cache_write_tokens,
    prompt.cache_write_tokens, shortWrite !== null || longWrite !== null ? (shortWrite ?? 0) + (longWrite ?? 0) : null);
  const reasoningTokens = token(output.reasoning_tokens, completion.reasoning_tokens, usage.reasoning_tokens);
  const separate = provider === 'anthropic' || provider === 'workbuddy';
  const totalTokens = inputTokens === null || outputTokens === null ? null
    : token(inputTokens + outputTokens + (separate ? (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) : 0));
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens, cacheWriteLongTokens: longWrite };
}

export function reportedAiCost(usage: unknown, defaultCurrency?: Currency): ReportedCost | null {
  const value = object(usage);
  const usd = amount(value.cost_usd);
  if (usd !== null) return { amount: usd, currency: 'USD' };
  const currency = value.currency === 'USD' || value.currency === 'CNY' ? value.currency
    : value.currency == null ? defaultCurrency : undefined;
  const cost = amount(value.cost);
  return currency && cost !== null ? { amount: cost, currency } : null;
}

function validReported(cost: number | ReportedCost | null | undefined): ReportedCost | null {
  if (typeof cost === 'number') {
    const numeric = amount(cost);
    return numeric === null ? null : { amount: numeric, currency: 'USD' };
  }
  return cost && (cost.currency === 'USD' || cost.currency === 'CNY') && amount(cost.amount) !== null ? cost : null;
}

export function pruneAiUsageEvents(now = new Date()) {
  return run('DELETE FROM orbit_ai_usage_events WHERE created_at<?', [new Date(now.getTime() - 180 * day).toISOString()]).changes;
}

function pruneOncePerDay(now: Date) {
  const date = now.toISOString().slice(0, 10);
  const past = queryOne<{ value: string }>("SELECT value FROM orbit_metrics_meta WHERE key='ai_usage_events_pruned'")?.value;
  if (past && past >= date) return;
  pruneAiUsageEvents(now);
  run(`INSERT INTO orbit_metrics_meta(key,value) VALUES ('ai_usage_events_pruned',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [date]);
}

/** Freeze the price and connection identity before the request leaves Orbit. Finish once per upstream invocation. */
export function beginAiUsage(request: UsageRequest, provider: AiProviderId, now = new Date()): ReturnType<typeof captureUsage> {
  try { return captureUsage(request, provider, now); }
  catch (error) {
    if (error instanceof DurabilityUnknown) throw error;
    console.warn('[AI usage] Unable to capture usage context', error instanceof Error ? error.name : 'UnknownError');
    return () => {};
  }
}

function usageFeature(source: string) {
  if (source === 'orbit') return 'chat';
  if (source === 'connection_test') return 'test';
  if (source === 'capability_probe') return 'probe';
  return source;
}

function captureUsage(request: UsageRequest, provider: AiProviderId, now: Date) {
  const { userId, model, usageSource, feature: requestFeature } = request;
  // A key rotation may still incur a real charge. An account clear, on
  // the other hand, must not recreate an erased ledger on a late receipt.
  const owner = queryOne<{ ai_generation: number; created_at: string }>(
    'SELECT ai_generation,created_at FROM users WHERE id=?', [userId]);
  const connectionId = request.connectionId ?? (isByokProvider(provider) ? legacyConnectionId(userId, provider) : provider);
  // A tool can pause between two upstream calls. The endpoint and model
  // remain pinned, but the account may have renamed the same connection.
  const row = isApiProvider(provider) ? queryOne<{ name: string; base_url: string }>(
    'SELECT name,base_url FROM ai_connections WHERE user_id=? AND id=?', [userId, connectionId]) : undefined;
  const connectionName = row?.name || request.connectionName || defaultConnectionName(provider);
  const quote = capturePricing(userId, provider, connectionId, request.connectionBaseUrl ?? row?.base_url ?? '', model);
  const createdAt = now.toISOString(), month = usageMonth(userId, now);
  // Derive both month keys from one dimension. An adapter's old source
  // must not turn a feature override into a second, unassigned request.
  const feature = usageSource === 'test' || usageSource === 'probe'
    ? usageSource : usageFeature(requestFeature ?? usageSource ?? 'chat');
  const legacySource = feature === 'chat' ? 'orbit' : feature;
  let recorded = false;
  return (usage?: unknown, cost?: number | ReportedCost | null, status: RequestStatus = 'ok') => {
    if (recorded) return;
    recorded = true;
    try {
      const tokens = normalizeAiTokens(usage, provider);
      const reported = validReported(cost);
      const price = calculateAiCost(quote, tokens, reported);
      const compat = status === 'ok' || usage != null || reported !== null;
      const { inputTokens: input, outputTokens: output } = tokens;
      const complete = input !== null && output !== null ? 1 : 0;
      const base = [userId, month];
      const providerUsd = reported?.currency === 'USD' ? reported.amount : null;
      const providerCny = reported?.currency === 'CNY' ? reported.amount : null;
      const estimateUsd = price.estimatedCurrency === 'USD' ? price.estimatedCost : null;
      const estimateCny = price.estimatedCurrency === 'CNY' ? price.estimatedCost : null;
      // A managed store also closes writer admission on a durability
      // hold. Report the original condition before the maintenance guard.
      assertPersistenceReady();
      withPersistenceTransaction(() => {
        if (!owner || !queryOne('SELECT 1 FROM users WHERE id=? AND ai_generation=? AND created_at=?',
          [userId, owner.ai_generation, owner.created_at])) return;
        run(`INSERT INTO orbit_ai_usage_events
          (id,user_id,created_at,month,feature,provider_type,connection_id,connection_name_snapshot,model_id,status,
           input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,provider_reported_cost,
           provider_reported_currency,estimated_cost,estimated_currency,cost_status,pricing_snapshot_json)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [randomUUID(), userId, createdAt, month, feature, provider, connectionId, connectionName, model, status,
          input, output, tokens.cacheReadTokens, tokens.cacheWriteTokens, tokens.reasoningTokens, reported?.amount ?? null,
          reported?.currency ?? null, price.estimatedCost, price.estimatedCurrency, price.costStatus, JSON.stringify(price.snapshot)]);
        if (compat) {
          run(`INSERT INTO orbit_ai_usage_monthly
            (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
            VALUES (?,?,?,?,?,1,?,?,?,?,?) ON CONFLICT(user_id,month,source,provider,model) DO UPDATE SET
            requests=requests+1, token_reports=token_reports+excluded.token_reports, input_tokens=input_tokens+excluded.input_tokens,
            output_tokens=output_tokens+excluded.output_tokens, cost_reports=cost_reports+excluded.cost_reports,
            cost_usd=cost_usd+excluded.cost_usd`,
          [...base, legacySource, provider, model, complete, input ?? 0, output ?? 0,
            Number(providerUsd !== null), providerUsd ?? 0]);
        }
        const sums = {
          requests: 1, token_reports: complete, input_tokens: input ?? 0, output_tokens: output ?? 0,
          provider_cost_usd: providerUsd ?? 0, provider_cost_cny: providerCny ?? 0, estimated_cost_usd: estimateUsd ?? 0,
          estimated_cost_cny: estimateCny ?? 0, provider_cost_reports: Number(!!reported), estimated_cost_reports: Number(price.estimatedCost !== null),
          provider_usd_reports: Number(providerUsd !== null), provider_cny_reports: Number(providerCny !== null),
          estimated_usd_reports: Number(estimateUsd !== null), estimated_cny_reports: Number(estimateCny !== null),
          free_requests: Number(price.costStatus === 'free'), unknown_cost_requests: Number(price.costStatus === 'unknown'),
          unpriced_requests: Number(price.snapshot.gap === 'unpriced'), missing_token_requests: Number(!complete),
          ledger_requests: 1, compat_requests: Number(compat), input_token_reports: Number(input !== null),
          output_token_reports: Number(output !== null), ledger_token_reports: complete,
        };
        const optionalSums = {
          cache_read_input_tokens: tokens.cacheReadTokens, cache_creation_input_tokens: tokens.cacheWriteTokens,
          reasoning_tokens: tokens.reasoningTokens,
        };
        const columns = [...Object.keys(sums), ...Object.keys(optionalSums), 'total_tokens'];
        const update = [
          ...Object.keys(sums).map(name => `${name}=${name}+excluded.${name}`),
          ...Object.keys(optionalSums).map(name => `${name}=CASE WHEN excluded.${name} IS NULL THEN ${name}
            ELSE COALESCE(${name},0)+excluded.${name} END`),
          // A Phase D subtotal can be reconstructed only while every
          // previous call reported both sides. Preserve it before a partial
          // receipt makes the running input/output sums ambiguous.
          `total_tokens=CASE WHEN token_reports=requests AND token_reports>ledger_token_reports
            THEN input_tokens+output_tokens+CASE WHEN provider IN ('anthropic','workbuddy')
              THEN COALESCE(cache_read_input_tokens,0)+COALESCE(cache_creation_input_tokens,0) ELSE 0 END
              +COALESCE(excluded.total_tokens,0)
            WHEN excluded.total_tokens IS NULL THEN total_tokens
            ELSE COALESCE(total_tokens,0)+excluded.total_tokens END`,
          "connection_name_snapshot=COALESCE(NULLIF(connection_name_snapshot,''),excluded.connection_name_snapshot)",
        ];
        run(`INSERT INTO orbit_ai_usage_connections_monthly
          (user_id,month,connection_id,source,provider,model,connection_name_snapshot,${columns.join(',')})
          VALUES (?,?,?,?,?,?,?,${columns.map(() => '?').join(',')})
          ON CONFLICT(user_id,month,connection_id,source,provider,model) DO UPDATE SET ${update.join(',')}`,
        [...base, connectionId, feature, provider, model, connectionName, ...Object.values(sums), ...Object.values(optionalSums), tokens.totalTokens]);
        pruneOncePerDay(new Date());
      });
    } catch (error) {
      if (error instanceof DurabilityUnknown) throw error;
      console.warn('[AI usage] Unable to persist provider usage', error instanceof Error ? error.name : 'UnknownError');
    }
  };
}

/** Compatibility for single-response adapters and synthetic callers. */
export function recordAiUsage(request: UsageRequest, provider: AiProviderId, usage?: unknown, cost?: number | ReportedCost | null) {
  beginAiUsage(request, provider)(usage, cost);
}

interface LegacyRow {
  source: string; provider: AiProviderId; model: string; requests: number; token_reports: number;
  input_tokens: number; output_tokens: number; cost_reports: number; cost_usd: number;
}

export function getAiUsage(userId: string, month = usageMonth(userId)): LegacyRow[] {
  return queryAll<LegacyRow>(
    'SELECT source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd FROM orbit_ai_usage_monthly WHERE user_id=? AND month=? ORDER BY source,provider,model',
    [userId, month],
  );
}

interface MonthlyRow {
  provider_cost_reports: number; estimated_cost_reports: number;
  connection_id: string; source: string; provider: AiProviderId; model: string; connection_name_snapshot: string | null;
  requests: number; token_reports: number; input_tokens: number; output_tokens: number; total_tokens: number | null;
  cache_read_input_tokens: number | null; cache_creation_input_tokens: number | null; reasoning_tokens: number | null;
  provider_cost_usd: number; provider_cost_cny: number; provider_usd_reports: number; provider_cny_reports: number;
  estimated_cost_usd: number; estimated_cost_cny: number; estimated_usd_reports: number; estimated_cny_reports: number;
  free_requests: number; unknown_cost_requests: number; unpriced_requests: number; missing_token_requests: number;
  ledger_requests: number; input_token_reports: number; output_token_reports: number; compat_requests: number; ledger_token_reports: number;
}

function emptyTotals(): UsageTotals {
  return { providerReports: 0, estimatedReports: 0, requests: 0, tokenReports: 0, inputTokens: null, outputTokens: null, totalTokens: null,
    cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, providerReported: { USD: null, CNY: null },
    estimated: { USD: null, CNY: null }, freeRequests: 0, unknownCostRequests: 0, unpricedRequests: 0, missingTokenRequests: 0 };
}
function addKnown(left: number | null, right: number | null): number | null {
  return right === null ? left : (left ?? 0) + right;
}
function addTotals(result: UsageTotals, input: UsageTotals) {
  result.providerReports = (result.providerReports ?? 0) + (input.providerReports ?? 0);
  result.estimatedReports = (result.estimatedReports ?? 0) + (input.estimatedReports ?? 0);
  for (const key of ['requests', 'tokenReports', 'freeRequests', 'unknownCostRequests', 'unpricedRequests', 'missingTokenRequests'] as const)
    result[key] += input[key];
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const)
    result[key] = addKnown(result[key], input[key]);
  for (const currency of ['USD', 'CNY'] as const) {
    result.providerReported[currency] = addKnown(result.providerReported[currency], input.providerReported[currency]);
    result.estimated[currency] = addKnown(result.estimated[currency], input.estimated[currency]);
  }
}

function asTotals(row: MonthlyRow): UsageTotals {
  const older = row.requests - row.ledger_requests;
  const olderComplete = row.token_reports - row.ledger_token_reports;
  // Phase D did not count reports for each side separately. A positive
  // aggregate is still known; a stored zero can also mean "not reported".
  const inputTokens = olderComplete > 0 || row.input_token_reports > 0 || row.input_tokens > 0 ? row.input_tokens : null;
  const outputTokens = olderComplete > 0 || row.output_token_reports > 0 || row.output_tokens > 0 ? row.output_tokens : null;
  const separate = row.provider === 'anthropic' || row.provider === 'workbuddy';
  const totalTokens = row.token_reports === row.requests && inputTokens !== null && outputTokens !== null
    ? inputTokens + outputTokens + (separate ? (row.cache_read_input_tokens ?? 0) + (row.cache_creation_input_tokens ?? 0) : 0)
    : row.total_tokens;
  return { requests: row.requests, tokenReports: row.token_reports, inputTokens, outputTokens, totalTokens,
    cacheReadTokens: row.cache_read_input_tokens, cacheWriteTokens: row.cache_creation_input_tokens, reasoningTokens: row.reasoning_tokens,
    providerReports: row.provider_cost_reports, estimatedReports: row.estimated_cost_reports,
    providerReported: { USD: row.provider_usd_reports ? row.provider_cost_usd : null, CNY: row.provider_cny_reports ? row.provider_cost_cny : null },
    estimated: { USD: row.estimated_usd_reports ? row.estimated_cost_usd : null, CNY: row.estimated_cny_reports ? row.estimated_cost_cny : null },
    freeRequests: row.free_requests, unknownCostRequests: older + row.unknown_cost_requests,
    unpricedRequests: row.unpriced_requests, missingTokenRequests: row.requests - row.token_reports };
}

interface UsageBucket {
  feature: string;
  rows: LegacyRow[];
  peers: MonthlyRow[];
}

function legacyBalance({ rows, peers }: UsageBucket) {
  const old = (field: 'requests' | 'token_reports' | 'input_tokens' | 'output_tokens' | 'cost_reports' | 'cost_usd') =>
    rows.reduce((n, r) => n + r[field], 0);
  const sum = (selector: (peer: MonthlyRow) => number) => peers.reduce((n, p) => n + selector(p), 0);
  const assignedReports = sum(p => p.token_reports);
  const requests = old('requests') - sum(p => p.requests - p.ledger_requests + p.compat_requests);
  const reports = old('token_reports') - assignedReports;
  const input = old('input_tokens') - sum(p => p.input_tokens);
  const output = old('output_tokens') - sum(p => p.output_tokens);
  const usdReports = old('cost_reports') - sum(p => p.provider_usd_reports);
  const cost = old('cost_usd') - sum(p => p.provider_cost_usd);
  // Allow for different addition orders across per-connection USD sums.
  const tolerance = Number.EPSILON * Math.max(1, old('cost_usd')) * (old('cost_reports') + peers.length + 1);
  const mismatch = requests < 0 || reports < 0 || reports > requests || input < 0 || output < 0 ||
    (requests === 0 && (input > 0 || output > 0)) ||
    (requests === 1 && !reports && input > 0 && output > 0) || usdReports < 0 || cost < -tolerance ||
    usdReports > requests + sum(p => p.requests - p.ledger_requests) || (usdReports === 0 && cost > tolerance);
  return { assignedReports, requests, reports, input, output, usdReports, cost, mismatch };
}

// Compatible requests were written atomically to both tables. Some older
// adapters could give them different sources. Reconcile once, within the
// same account/month/provider/model. Never guess which call belongs to a
// different feature or edit the original rows returned to older clients.
function* usageBuckets(rows: LegacyRow[], monthly: MonthlyRow[]): Generator<UsageBucket> {
  const models = new Map<string, Map<string, UsageBucket>>();
  function bucket(row: LegacyRow | MonthlyRow): UsageBucket {
    const key = JSON.stringify([row.provider, row.model]);
    const feature = usageFeature(row.source);
    let groups = models.get(key);
    if (!groups) { groups = new Map(); models.set(key, groups); }
    let group = groups.get(feature);
    if (!group) { group = { feature, rows: [], peers: [] }; groups.set(feature, group); }
    return group;
  }
  for (const peer of monthly) bucket(peer).peers.push(peer);
  for (const row of rows) bucket(row).rows.push(row);
  for (const groups of models.values()) {
    const buckets = [...groups.values()];
    if (buckets.length > 1 && buckets.some(b => legacyBalance(b).mismatch)) {
      // The remainder cannot be assigned to a feature from these sums.
      yield { feature: 'legacy_unassigned', rows: buckets.flatMap(b => b.rows), peers: buckets.flatMap(b => b.peers) };
    } else {
      yield* buckets;
    }
  }
}

export function getAiUsageSummary(userId: string, month = usageMonth(userId)) {
  const rows = getAiUsage(userId, month);
  const monthly = queryAll<MonthlyRow>('SELECT * FROM orbit_ai_usage_connections_monthly WHERE user_id=? AND month=? ORDER BY source,connection_id,model', [userId, month]);
  const names = new Map(queryAll<{ id: string; name: string }>('SELECT id,name FROM ai_connections WHERE user_id=?', [userId]).map(row => [row.id, row.name]));
  const groups = new Map<string, ConnectionUsage>(), features = new Map<string, UsageTotals>();
  const requests = new Map<string, number>();
  let grouped = false;
  const snapshots = new Map<string, string>();
  for (const r of monthly) {
    const key = JSON.stringify([r.connection_id, r.provider, r.model]);
    if (r.connection_name_snapshot && !snapshots.has(key)) snapshots.set(key, r.connection_name_snapshot);
  }
  const summary = emptyTotals(), legacyReportedOnly: Amounts = { USD: null, CNY: null };
  function add(feature: string, provider: AiProviderId, model: string, id: string | null, totals: UsageTotals, actual = feature) {
    requests.set(actual, (requests.get(actual) ?? 0) + totals.requests);
    if (feature !== actual) grouped = true;
    const key = JSON.stringify([id, provider, model]);
    let group = groups.get(key);
    let featureTotal = features.get(feature);
    if (!featureTotal) { featureTotal = emptyTotals(); features.set(feature, featureTotal); }
    if (!group) {
      const builtin = id === 'workbuddy' || id === 'chatgpt';
      group = { ...emptyTotals(), connectionId: id, modelId: model, providerType: provider,
        connectionName: (id && names.get(id)) || snapshots.get(key) || (id ? defaultConnectionName(provider) : '旧版未分配连接'),
        deleted: id !== null && !builtin && !names.has(id) };
      groups.set(key, group);
    }
    addTotals(group, totals);
    addTotals(featureTotal, totals);
    addTotals(summary, totals);
  }
  for (const bucket of usageBuckets(rows, monthly)) {
    const { feature, rows: legacy, peers } = bucket;
    const balance = legacyBalance(bucket);
    const unassigned = Math.max(0, balance.requests);
    // Only Phase D or unassigned rows can own an older USD report.
    // When several features are eligible the indivisible monthly rows
    // must stay together for costs, but their actual call counts are known.
    const eligible = new Set(peers.filter(p => p.requests > p.ledger_requests).map(p => usageFeature(p.source)));
    if (unassigned) eligible.add(feature);
    const pool = balance.usdReports > 0 && eligible.size > 1;
    const costFeature = eligible.size === 1 ? [...eligible][0] : feature;
    for (const peer of peers) {
      const actual = usageFeature(peer.source);
      const combined = pool && peer.requests > peer.ledger_requests;
      add(combined ? costFeature : actual, peer.provider, peer.model, peer.connection_id, asTotals(peer), actual);
    }
    if (!legacy.length) continue;
    const { provider, model } = legacy[0];
    if (unassigned) {
      const tokenReports = Math.min(unassigned, Math.max(0, balance.reports));
      const input = Math.max(0, balance.input);
      const output = Math.max(0, balance.output);
      const inputTokens = tokenReports || input > 0 ? input : null;
      const outputTokens = tokenReports || output > 0 ? output : null;
      let totalTokens = tokenReports === unassigned ? input + output : null;
      if (!balance.assignedReports && totalTokens === null) {
        // No complete peer can consume a complete legacy row. Keep this
        // known portion, even when a different alias lacks one side.
        for (const r of legacy) if (r.requests && r.token_reports === r.requests)
          totalTokens = addKnown(totalTokens, r.input_tokens + r.output_tokens);
      }
      add(feature, provider, model, null, { ...emptyTotals(), requests: unassigned, tokenReports,
        inputTokens, outputTokens, totalTokens,
        unknownCostRequests: unassigned, missingTokenRequests: unassigned - tokenReports });
    }
    const oldReports = balance.usdReports;
    if (oldReports > 0) {
      // Phase D retained the provider-reported USD totals without assigning them to a connection.
      const cost = Math.max(0, balance.cost);
      const featureTotal = features.get(costFeature);
      legacyReportedOnly.USD = addKnown(legacyReportedOnly.USD, cost);
      summary.providerReports = (summary.providerReports ?? 0) + oldReports;
      summary.providerReported.USD = addKnown(summary.providerReported.USD, cost);
      summary.unknownCostRequests = Math.max(0, summary.unknownCostRequests - oldReports);
      if (featureTotal) {
        featureTotal.providerReports = (featureTotal.providerReports ?? 0) + oldReports;
        featureTotal.providerReported.USD = addKnown(featureTotal.providerReported.USD, cost);
        featureTotal.unknownCostRequests = Math.max(0, featureTotal.unknownCostRequests - oldReports);
      }
    }
  }
  return { rows, month, summary, legacyReportedOnly, exchangeRate: getUsdToCnyRate(userId),
    ...(grouped ? { featureRequests: [...requests].map(([feature, requests]) => ({ feature, requests }))
      .sort((a, b) => b.requests - a.requests) } : {}),
    byFeature: [...features].map(([feature, totals]) => ({ feature, ...totals })).sort((a, b) => b.requests - a.requests),
    byConnectionModel: [...groups.values()].sort((a, b) => b.requests - a.requests),
  } satisfies AiUsageSummary & { rows: LegacyRow[] };
}

export function getAiUsageEvents(userId: string, month = usageMonth(userId), limit = 50) {
  const rows = queryAll<Omit<UsageEvent, 'pricingSnapshot'> & { snapshot: string }>(`
    SELECT id,created_at AS createdAt,feature,provider_type AS providerType,connection_id AS connectionId,
      connection_name_snapshot AS connectionName,model_id AS modelId,status,input_tokens AS inputTokens,output_tokens AS outputTokens,
      cache_read_tokens AS cacheReadTokens,cache_write_tokens AS cacheWriteTokens,reasoning_tokens AS reasoningTokens,
      provider_reported_cost AS providerReportedCost,provider_reported_currency AS providerReportedCurrency,
      estimated_cost AS estimatedCost,estimated_currency AS estimatedCurrency,cost_status AS costStatus,pricing_snapshot_json AS snapshot
    FROM orbit_ai_usage_events WHERE user_id=? AND month=? AND created_at>=? ORDER BY created_at DESC,id DESC LIMIT ?`,
  [userId, month, new Date(Date.now() - 180 * day).toISOString(), limit]);
  return rows.map(({ snapshot, ...row }): UsageEvent => ({ ...row, pricingSnapshot: JSON.parse(snapshot) }));
}
