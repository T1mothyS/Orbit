import { queryAll, run } from './database/connection.js';
import type { AiProviderId, ProviderRequest } from './ai-provider-contract.js';
import { getReminder } from './database/queries/preferences.js';
import { dateInZone } from './orbit-time.js';
import { withPersistenceTransaction } from './persistence.js';

function usageMonth(userId: string, now = new Date()): string {
  return dateInZone(now, getReminder(userId)?.timezone || process.env.APP_TIMEZONE || 'Asia/Shanghai').slice(0, 7);
}

function nonnegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Record only provider-reported data. Missing tariffs and counts are unknown, never zero. */
export function recordAiUsage(request: Pick<ProviderRequest, 'userId' | 'model' | 'usageSource' | 'feature' | 'connectionId'>, provider: AiProviderId,
  usage?: { input_tokens?: unknown; output_tokens?: unknown; cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown } | null,
  reportedCost?: unknown): void {
  const input = nonnegative(usage?.input_tokens), output = nonnegative(usage?.output_tokens), cost = nonnegative(reportedCost);
  try {
    const month = usageMonth(request.userId);
    const write = () => {
      run(`INSERT INTO orbit_ai_usage_monthly
      (user_id,month,source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd)
      SELECT ?,?,?,?,?,1,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=?) ON CONFLICT(user_id,month,source,provider,model) DO UPDATE SET
      requests=requests+1, token_reports=token_reports+excluded.token_reports, input_tokens=input_tokens+excluded.input_tokens,
      output_tokens=output_tokens+excluded.output_tokens, cost_reports=cost_reports+excluded.cost_reports, cost_usd=cost_usd+excluded.cost_usd`,
    [request.userId,month,request.usageSource || 'orbit',provider,request.model,
      input !== null && output !== null ? 1 : 0,input ?? 0,output ?? 0,cost === null ? 0 : 1,cost ?? 0,request.userId]);
      if (request.connectionId) {
        run(`INSERT INTO orbit_ai_usage_connections_monthly
          (user_id,month,connection_id,source,provider,model,requests,token_reports,input_tokens,output_tokens,
           cache_read_input_tokens,cache_creation_input_tokens)
          SELECT ?,?,?,?,?,?,1,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=?)
          ON CONFLICT(user_id,month,connection_id,source,provider,model) DO UPDATE SET
            requests=requests+1,token_reports=token_reports+excluded.token_reports,
            input_tokens=input_tokens+excluded.input_tokens,output_tokens=output_tokens+excluded.output_tokens,
            cache_read_input_tokens=CASE WHEN excluded.cache_read_input_tokens IS NULL THEN cache_read_input_tokens
              ELSE COALESCE(cache_read_input_tokens,0)+excluded.cache_read_input_tokens END,
            cache_creation_input_tokens=CASE WHEN excluded.cache_creation_input_tokens IS NULL THEN cache_creation_input_tokens
              ELSE COALESCE(cache_creation_input_tokens,0)+excluded.cache_creation_input_tokens END`,
        [request.userId,month,request.connectionId,request.usageSource === 'test' || request.usageSource === 'probe'
          ? request.usageSource : request.feature ?? request.usageSource ?? 'chat',provider,request.model,input !== null && output !== null ? 1 : 0,
        input ?? 0,output ?? 0,nonnegative(usage?.cache_read_input_tokens),nonnegative(usage?.cache_creation_input_tokens),request.userId]);
      }
    };
    if (request.connectionId) withPersistenceTransaction(write);
    else write();
  } catch (error) {
    console.warn('[AI usage] Unable to persist provider usage', error instanceof Error ? error.name : 'UnknownError');
  }
}

export function getAiUsage(userId: string, month = usageMonth(userId)) {
  return queryAll<{source: string; provider: AiProviderId; model: string; requests: number; token_reports: number;
    input_tokens: number; output_tokens: number; cost_reports: number; cost_usd: number}>(
    'SELECT source,provider,model,requests,token_reports,input_tokens,output_tokens,cost_reports,cost_usd FROM orbit_ai_usage_monthly WHERE user_id=? AND month=? ORDER BY source,provider,model',
    [userId,month],
  );
}
