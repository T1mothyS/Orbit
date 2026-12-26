import { BYOK_PROVIDERS } from '../../../src/utils/ai-selection.js';
import { pruneMisplacedParser } from '../../ai-routing-store.js';
import { clearAccountAiAccess } from '../../ai-credential-settings.js';
import { clearConnected } from '../../connected-backup.js';
import { queryOne, run } from '../connection.js';
import { deleteDailyReportCloudData } from './report-cloud.js';
import { deleteOAuthUserData } from './oauth.js';
import { deleteUserOperationResults } from './operations.js';
import { credentialStoragePath } from '../../orbit-credential-vault.js';
import { clearSavedAiConnectionRows, savedAiConnectionCredentialOwners } from '../../ai-connection-store.js';

export function accountCredentialPaths(userId: string): string[] {
  return [
    credentialStoragePath('chatgpt', userId),
    ...BYOK_PROVIDERS.map(provider => credentialStoragePath('byok-' + provider, userId)),
    ...savedAiConnectionCredentialOwners(userId).map(owner => credentialStoragePath('ai-conn', owner)),
  ];
}

export function clearUserData(userId: string): { schedules: number; sessions: number } {
  // Account clear retains users.preferred_model. Do not retain a known
  // credential after the owner's vault and connection rows disappear.
  pruneMisplacedParser(userId);
  clearAccountAiAccess(userId);
  // orbit_profiles only stores the avatar reference. clearConnected explicitly
  // removes that row for both clear and delete, including schemas without FKs.
  clearConnected(userId);
  clearSavedAiConnectionRows(userId);
  deleteUserOperationResults(userId);
  deleteDailyReportCloudData(userId);
  deleteOAuthUserData(userId);
  // Delete dependent rows explicitly. Older chat databases may lack foreign keys.
  run('DELETE FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE user_id = ?)', [userId]);
  run('DELETE FROM daily_report_media_assets WHERE batch_id IN (SELECT id FROM daily_report_media_batches WHERE user_id = ?)', [userId]);
  const sessions = run('DELETE FROM sessions WHERE user_id = ?', [userId]).changes;
  for (const table of [
    'checkin_records', 'checkin_revisions', 'checkin_projects',
    'android_push_deliveries', 'android_push_devices', 'android_push_preferences',
    'library_experience_images', 'library_experience_sessions', 'note_item_images', 'note_images',
    'orbit_message_attachments', 'orbit_attachments', 'orbit_request_steps', 'orbit_model_capabilities',
    'orbit_schedule_reminders', 'orbit_knowledge_events', 'orbit_proactive_events',
    'user_mail_accounts', 'daily_report_media_batches', 'reminders',
    'ai_schedule_messages', 'orbit_requests', 'orbit_conversations', 'orbit_preferences',
    'orbit_ai_usage_monthly', 'note_items', 'library_preferences', 'library_publish_tokens',
    'library_comments', 'library_entry_versions', 'library_entries',
  ]) run(`DELETE FROM ${table} WHERE user_id = ?`, [userId]);
  return { schedules: 0, sessions };
}

export function deleteUser(userId: string): boolean {
  const user = queryOne<{ email: string }>('SELECT email FROM users WHERE id = ?', [userId]);
  if (!user) return false;
  clearUserData(userId);
  run('DELETE FROM daily_report_tokens WHERE user_id = ?', [userId]);
  run('DELETE FROM email_codes WHERE email = ?', [user.email]);
  return run('DELETE FROM users WHERE id = ?', [userId]).changes === 1;
}
