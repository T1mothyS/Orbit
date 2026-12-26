import * as accounts from './database/queries/accounts.js';
import * as credentials from './database/queries/credentials.js';
import { queryAll, run } from './database/connection.js';
import type { DbUser, DbUserApiKey } from './database/types.js';
import { chatGPTOwnerId, retireChatGPTGrant } from './ai-authorization.js';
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
      OR EXISTS (SELECT 1 FROM ai_model_pricing m WHERE m.user_id=u.id AND instr(m.model_id,?))
      OR EXISTS (SELECT 1 FROM ai_connections c WHERE c.user_id=u.id
        AND (instr(c.configured_models_json,?) OR instr(c.default_model,?) OR instr(c.directory_models_json,?)))) AS matched
    FROM users u LEFT JOIN orbit_preferences p ON p.user_id=u.id
    WHERE u.id<>? AND u.admin_shared_api_enabled=1
    AND NOT EXISTS (SELECT 1 FROM user_api_keys k WHERE k.user_id=u.id)`,
  [key, encoded, encoded, encoded, key, encoded, key, encoded, changingOwner]);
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
    const owner = canChangeSource ? chatGPTOwnerId() : undefined;
    const result = mutate();
    if (owner && owner !== chatGPTOwnerId()) retireChatGPTGrant(owner);
    if (previous) {
      const current = credentials.getAdminSharedApiKey();
      if (previous.api_key && current?.api_key !== previous.api_key) retireSharedKey(previous.api_key, userId);
      if (current?.user_id !== previous.user_id || current?.id !== previous.id ||
          current?.updated_at !== previous.updated_at || current?.api_key !== previous.api_key) {
        // A switch away and back to an identical administrator must still
        // invalidate queued work. Personal connections are not affected.
        run(`UPDATE users SET workbuddy_generation=workbuddy_generation+1
          WHERE admin_shared_api_enabled=1 AND NOT EXISTS
          (SELECT 1 FROM user_api_keys k WHERE k.user_id=users.id)`);
      }
    }
    return result;
  });
}

export function createUser(user: DbUser) {
  // A clock adjustment or a timestamp tie can change the first administrator.
  if (user.role !== 'admin' || user.disabled || process.env.ORBIT_CHATGPT_OWNER_ID) return accounts.createUser(user);
  return withPersistenceTransaction(() => {
    const owner = chatGPTOwnerId();
    const result = accounts.createUser(user);
    if (owner && owner !== chatGPTOwnerId()) retireChatGPTGrant(owner);
    return result;
  });
}

export function upsertUserApiKey(value: DbUserApiKey): DbUserApiKey {
  return changeCredential(value.user_id, () => {
    prepareModelRetirement(value.user_id, [value.api_key]);
    run('UPDATE users SET workbuddy_generation=workbuddy_generation+1 WHERE id=?', [value.user_id]);
    return credentials.upsertUserApiKey(value);
  });
}

export function deleteUserApiKey(userId: string): boolean {
  return changeCredential(userId, () => {
    prepareModelRetirement(userId);
    return removePersonalKey(userId);
  });
}

function removePersonalKey(userId: string) {
  const removed = credentials.deleteUserApiKey(userId);
  if (removed) run('UPDATE users SET workbuddy_generation=workbuddy_generation+1 WHERE id=?', [userId]);
  return removed;
}

// The caller clears preferences and all other credentials as part of the
// same account operation. Do not materialize a legacy slot during removal.
export function clearAccountAiAccess(userId: string) {
  changeCredential(userId, () => {
    run('UPDATE users SET ai_generation=ai_generation+1 WHERE id=?', [userId]);
    removePersonalKey(userId);
  });
}

export function updateUserAdminApiSharing(userId: string, enabled: number): boolean {
  return withPersistenceTransaction(() => {
    const wasEnabled = !!accounts.getUserById(userId)?.admin_shared_api_enabled;
    if (wasEnabled !== !!enabled && !credentials.getUserApiKey(userId)) {
      if (!enabled) prepareModelRetirement(userId);
      run('UPDATE users SET workbuddy_generation=workbuddy_generation+1 WHERE id=?', [userId]);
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
