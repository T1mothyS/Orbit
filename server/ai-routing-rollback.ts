import { isDeepStrictEqual } from 'node:util';
import { parseAiSelection } from '../src/utils/ai-selection.js';
import { DEFAULT_HOME_PREFERENCES, parseHomePreferences } from '../src/utils/home.js';
import { assertAccountModelsSafe } from './ai-credential-source.js';
import { unsafeDormantSlots } from './ai-connection-store.js';
import { getAiSelection, getHomePreferences, routingView } from './ai-routing-store.js';
import { queryAll } from './database/connection.js';

// Offline paired copy only. Never migrate a slot, repair a preference, or
// return any identifier. This is additional to inspectConnectionRollback.
export function inspectAiRoutingRollback() {
  const rows = queryAll<{ user_id: string; ai_selection: string | null; home: string | null }>(
    'SELECT user_id,ai_selection,home FROM orbit_preferences WHERE ai_routing IS NOT NULL OR ai_selection IS NOT NULL OR home IS NOT NULL');
  let unavailable = 0, inconsistent = 0, unreadable = 0, unsafeParser = 0;
  for (const row of rows) {
    try {
      const uid = row.user_id;
      if (routingView(uid).unavailable?.length) { unavailable++; continue; }
      const prior = row.ai_selection ? parseAiSelection(JSON.parse(row.ai_selection)) : null;
      const home = row.home ? parseHomePreferences(JSON.parse(row.home)) : DEFAULT_HOME_PREFERENCES;
      if (!isDeepStrictEqual(prior, getAiSelection(uid)) || !isDeepStrictEqual(home, getHomePreferences(uid))) inconsistent++;
    } catch { unreadable++; }
  }
  const parsers = queryAll<{ id: string; preferred_model: string }>(
    "SELECT id,preferred_model FROM users WHERE preferred_model IS NOT NULL AND preferred_model<>''");
  for (const parser of parsers) {
    try { assertAccountModelsSafe(parser.id, [parser.preferred_model]); }
    catch { unsafeParser++; }
  }
  const unsafeDormant = queryAll<{ id: string }>('SELECT id FROM users')
    .reduce((total, user) => total + unsafeDormantSlots(user.id), 0);
  return { preferences: rows.length, parsers: parsers.length, unavailable, inconsistent, unreadable, unsafeParser, unsafeDormant,
    compatible: unavailable + inconsistent + unreadable + unsafeParser + unsafeDormant === 0 };
}
