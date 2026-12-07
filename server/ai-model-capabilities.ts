import { createHash } from 'node:crypto';
import { queryAll, run } from './database/connection.js';
import type { AiProviderId, OrbitModel } from './ai-provider-contract.js';

export const capabilityCredentialVersion = (value: string) => createHash('sha256').update(value).digest('hex');
const capabilityScope = (provider: AiProviderId, connectionId?: string) => connectionId ? provider + ':' + connectionId : provider;

export function withVerifiedCapabilities(userId: string, model: OrbitModel, version: string): OrbitModel {
  const result = structuredClone(model);
  const scopes = [capabilityScope(model.provider, model.connectionId),
    model.connectionId?.startsWith('legacy-') ? model.provider : ''];
  const rows = queryAll<{ capability: 'images' | 'tools' }>(
    'SELECT capability FROM orbit_model_capabilities WHERE user_id=? AND provider IN (?,?) AND model=? AND credential_version=?',
    [userId, ...scopes, model.id, version],
  );
  for (const row of rows) {
    if (row.capability === 'images' || row.capability === 'tools') {
      result.capabilities[row.capability] = { supported: true, evidence: 'verified' };
    }
  }
  return result;
}

export function recordVerifiedCapability(userId: string, provider: AiProviderId, model: string, version: string,
  capability: 'images' | 'tools', connectionId?: string) {
  run(`INSERT INTO orbit_model_capabilities(user_id,provider,model,credential_version,capability,verified_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(user_id,provider,model,capability) DO UPDATE SET credential_version=excluded.credential_version,verified_at=excluded.verified_at`,
  [userId, capabilityScope(provider, connectionId), model, version, capability, new Date().toISOString()]);
}
