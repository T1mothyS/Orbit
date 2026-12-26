import { openCredential, sealCredential } from '../orbit-credential-vault.js';
import type { DbUserApiKey } from './types.js';

const keyPrefix = 'orbit-key:v1:';

export function sealWorkBuddyKey(owner: string, value: string): string {
  return keyPrefix + sealCredential('workbuddy-key', owner, value);
}
export function isSealedWorkBuddyKey(value: string): boolean {
  return value.startsWith(keyPrefix + '{');
}
export function withOpenedKey(row: DbUserApiKey | undefined) {
  if (!row || !isSealedWorkBuddyKey(row.api_key)) return row;
  return { ...row, api_key: openCredential<string>('workbuddy-key', row.user_id, row.api_key.slice(keyPrefix.length)) };
}
