import { inspectAiExecutionRollback } from './ai-execution-rollback.js';
import { run } from './database/connection.js';
import { withPersistenceTransaction } from './persistence.js';
import { assertTestDataDirectory, isTestStorage } from './runtime/test-data-directory.js';

const fixture = isTestStorage() && process.env.DATA_DIR;

// Excluded from the release archive. An older writer cannot advance the
// counters. During rehearsal, retire the grants on the cutover copy while
// keeping the pre-switch archive and all history intact.
export function rehearseAiExecutionRollback(mode: 'preview' | 'retire-in-copy' = 'preview') {
  if (mode !== 'retire-in-copy') return inspectAiExecutionRollback();
  if (!fixture || !isTestStorage()) throw new Error('仅限隔离副本演练');
  assertTestDataDirectory(fixture);
  return withPersistenceTransaction(() => {
    const before = inspectAiExecutionRollback();
    if (before.active || before.legacyReplayable) throw new Error('仍有在途或无法核实的工作');
    if (!before.pendingRetirement) return before;
    run(`UPDATE users SET ai_generation=ai_generation+1 WHERE (id,ai_generation) IN (
      SELECT user_id,json_extract(execution_meta,'$.issuedAiGeneration')
      FROM orbit_requests WHERE state IN ('failed','cancelled','interrupted','partial')
    )`);
    const after = inspectAiExecutionRollback();
    if (!after.compatible || after.guardedReplayable !== before.guardedReplayable) throw new Error('隔离回退演练未通过');
    return after;
  });
}
