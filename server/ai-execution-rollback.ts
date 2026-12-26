import { grantPrefix } from './ai-authorization.js';
import { queryAll } from './database/connection.js';

// No HTTP entry. Inspect a quiescent, paired copy, never a historical
// snapshot on its own. Return only counts; no request or owner identifiers.
export function inspectAiExecutionRollback() {
  let active = 0, legacyReplayable = 0, guardedReplayable = 0, pendingRetirement = 0;
  const rows = queryAll<{
    state: string; execution_meta: string | null; ai_generation: number | null;
  }>(`SELECT r.state,r.execution_meta,u.ai_generation FROM orbit_requests r
    LEFT JOIN users u ON u.id=r.user_id WHERE r.state IS NULL OR r.state<>'completed'`);
  for (const row of rows) {
    if (!['failed', 'cancelled', 'interrupted', 'partial'].includes(row.state)) { active++; continue; }
    let grant: unknown, issued: unknown;
    try {
      const meta = JSON.parse(row.execution_meta || '{}');
      grant = meta?.providerCredentialVersion;
      issued = meta?.issuedAiGeneration;
    } catch { /* unbound */ }
    const current = row.ai_generation;
    if (typeof grant !== 'string' || !grant.startsWith(grantPrefix) || !/^[a-f0-9]{64}$/.test(grant.slice(grantPrefix.length)) ||
        typeof issued !== 'number' || !Number.isSafeInteger(issued) || issued < 0 ||
        current === null || !Number.isSafeInteger(current) || current < issued) {
      legacyReplayable++;
      continue;
    }
    guardedReplayable++;
    if (current === issued) pendingRetirement++;
  }
  const compatible = active + legacyReplayable + pendingRetirement === 0;
  return { active, legacyReplayable, guardedReplayable, pendingRetirement, compatible };
}
