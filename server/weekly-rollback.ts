import { inspectWeeklyCards } from './activity-store.js';
import { queryAll } from './database/connection.js';

// Offline paired copy only. An older worker can reuse an explicit result,
// lose a separate scheduled outcome or reconstruct a different notification.
export function inspectWeeklyRollback() {
  const rows = queryAll<{
    user_id: string; id: string; insights: string | null; insight_error: string | null;
    scheduled_insights: string | null; scheduled_insight_error: string | null;
  }>('SELECT user_id,id,insights,insight_error,scheduled_insights,scheduled_insight_error FROM orbit_activity_reports');
  const prior = new Map<string, string[]>();
  let manualReports = 0, unmarkedReports = 0, manualErrors = 0, scheduledStates = 0, unreadableReports = 0;
  for (const row of rows) {
    if (row.insight_error !== null) manualErrors++;
    if (row.scheduled_insights !== null || row.scheduled_insight_error !== null) scheduledStates++;
    try {
      const saved: { text: string; origin?: string }[] = row.insights === null ? [] : JSON.parse(row.insights);
      if (!Array.isArray(saved) || saved.some(item => typeof item?.text !== 'string')) {
        unreadableReports++;
        continue;
      }
      if (saved.some(item => item.origin === 'manual')) manualReports++;
      // The old scheduler treats every pre-split text and failure as its own.
      if (saved.some(item => item.origin !== 'manual')) unmarkedReports++;
      prior.set(JSON.stringify([row.user_id, row.id]), saved.map(item => item.text));
    } catch { unreadableReports++; }
  }
  const { divergentCards, unreadableCards } = inspectWeeklyCards((uid, id) => prior.get(JSON.stringify([uid, id])));
  const counts = { manualReports, unmarkedReports, manualErrors, scheduledStates, unreadableReports, divergentCards, unreadableCards };
  return { ...counts, compatible: Object.values(counts).every(count => count === 0) };
}
