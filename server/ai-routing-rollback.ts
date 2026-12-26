import { isDeepStrictEqual } from 'node:util';
import { AI_ROUTABLE_FEATURES, chatGPTUse, isModelId, parseAiSelection } from '../src/utils/ai-selection.js';
import { DEFAULT_HOME_PREFERENCES, parseHomePreferences } from '../src/utils/home.js';
import { accountModelFilter, assertAccountModelsSafe } from './ai-credential-source.js';
import { unsafeDormantSlots } from './ai-connection-store.js';
import { getAiSelection, getHomePreferences, routingView } from './ai-routing-store.js';
import { queryAll } from './database/connection.js';

// Offline paired copy only. Never migrate a slot, repair a preference, or
// return any identifier. This is additional to inspectConnectionRollback.
export function inspectAiRoutingRollback() {
  const rows = queryAll<{ user_id: string; ai_selection: string | null; home: string | null }>(
    'SELECT user_id,ai_selection,home FROM orbit_preferences WHERE ai_routing IS NOT NULL OR ai_selection IS NOT NULL OR home IS NOT NULL');
  let unavailable = 0, inconsistent = 0, unreadable = 0, unsafeParser = 0, automaticSubscription = 0;
  for (const row of rows) {
    try {
      const uid = row.user_id;
      const routing = routingView(uid);
      if (routing.unavailable?.length) { unavailable++; continue; }
      // Older readers do not distinguish a click from a scheduled run.
      // Count effective slots regardless of login or current job switches.
      for (const key of AI_ROUTABLE_FEATURES) {
        if (chatGPTUse(key) !== 'manual' && (routing.overrides[key] ?? routing.default)?.connectionId === 'chatgpt') {
          automaticSubscription++;
        }
      }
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
  // A prior reader returns every override verbatim. Inspect the local
  // database directly, without repairing or exposing the invalid rows.
  let unsafePricing = 0;
  const prices = queryAll<{ user_id: string; model_id: string; owner: string | null }>(
    `SELECT p.user_id,p.model_id,u.id AS owner FROM ai_model_pricing p
     LEFT JOIN users u ON p.user_id=u.id ORDER BY p.user_id`);
  let owner: string | undefined, sensitive: ReturnType<typeof accountModelFilter> | undefined;
  for (const price of prices) {
    if (!price.owner || !isModelId(price.model_id)) { unsafePricing++; continue; }
    if (!sensitive || owner !== price.user_id) {
      owner = price.user_id;
      sensitive = accountModelFilter(owner);
    }
    try { if (sensitive(price.model_id)) unsafePricing++; }
    catch { unreadable++; }
  }
  return { preferences: rows.length, parsers: parsers.length, unavailable, inconsistent, unreadable, unsafeParser, unsafeDormant, unsafePricing, automaticSubscription,
    compatible: unavailable + inconsistent + unreadable + unsafeParser + unsafeDormant + unsafePricing + automaticSubscription === 0 };
}
