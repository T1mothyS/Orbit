import * as accounts from './database/queries/accounts.js';
import * as credentials from './database/queries/credentials.js';
import { queryAll } from './database/connection.js';
import type { DbUserApiKey } from './database/types.js';
import { prepareModelRetirement, protectDormantSlots } from './ai-connection-store.js';
import { containsModelCredential } from './ai-credential-source.js';
import { withPersistenceTransaction } from './persistence.js';

// Only accounts that actually depended on the retiring shared key are
// relevant. A personal key always has priority. Narrow the set further to
// rows with a literal match before opening any recipient's preferences.
function retireSharedKey(key: string, changingOwner: string) {
  const encoded = JSON.stringify(key).slice(1, -1);
  const consumers = queryAll<{ id: string; matched: number }>(`SELECT u.id,
    (instr(u.preferred_model,?) OR instr(p.ai_selection,?) OR instr(p.home,?) OR instr(p.ai_routing,?)
      OR EXISTS (SELECT 1 FROM ai_connections c WHERE c.user_id=u.id
        AND (instr(c.configured_models_json,?) OR instr(c.default_model,?) OR instr(c.directory_models_json,?)))) AS matched
    FROM users u LEFT JOIN orbit_preferences p ON p.user_id=u.id
    WHERE u.id<>? AND u.admin_shared_api_enabled=1
    AND NOT EXISTS (SELECT 1 FROM user_api_keys k WHERE k.user_id=u.id)`,
  [key, encoded, encoded, encoded, encoded, key, encoded, changingOwner]);
  for (const { id, matched } of consumers) {
    if (matched) prepareModelRetirement(id, [key]);
    else protectDormantSlots(id, model => containsModelCredential(model, key), [key]);
  }
}

// A role or eligibility change may also change which administrator supplies
// the service. Compare the effective source inside the same SQL transaction.
function changeCredential<T>(userId: string, mutate: () => T, becomingAdmin = false): T {
  return withPersistenceTransaction(() => {
    const canChangeSource = becomingAdmin || accounts.getUserById(userId)?.role === 'admin';
    const previous = canChangeSource ? credentials.getAdminSharedApiKey() : undefined;
    const result = mutate();
    if (previous?.api_key && credentials.getAdminSharedApiKey()?.api_key !== previous.api_key) {
      retireSharedKey(previous.api_key, userId);
    }
    return result;
  });
}

export function upsertUserApiKey(value: DbUserApiKey): DbUserApiKey {
  return changeCredential(value.user_id, () => {
    prepareModelRetirement(value.user_id, [value.api_key]);
    return credentials.upsertUserApiKey(value);
  });
}

export function deleteUserApiKey(userId: string): boolean {
  return changeCredential(userId, () => {
    prepareModelRetirement(userId);
    return credentials.deleteUserApiKey(userId);
  });
}

export function updateUserAdminApiSharing(userId: string, enabled: number): boolean {
  return withPersistenceTransaction(() => {
    if (!enabled && accounts.getUserById(userId)?.admin_shared_api_enabled && !credentials.getUserApiKey(userId)) {
      prepareModelRetirement(userId);
    }
    return accounts.updateUserAdminApiSharing(userId, enabled);
  });
}

export function updateUserRole(userId: string, role: 'admin' | 'user'): boolean {
  return changeCredential(userId, () => accounts.updateUserRole(userId, role), role === 'admin');
}

export function updateUserDisabled(userId: string, disabled: number): boolean {
  return changeCredential(userId, () => accounts.updateUserDisabled(userId, disabled));
}
