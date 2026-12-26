// A separate offline pass. These rows exercise storage constraints only.
// Never start the application or invoke an integration on these images.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { acquireDataDirectory } from '../../server/runtime/data-directory-lock.ts';
import { quote, transaction } from './fixture.mjs';
import { checkLocation } from './sandbox.mjs';

const supplemental = new Set(`android_push_preferences android_push_devices android_push_deliveries
  orbit_preferences ai_connections orbit_ai_usage_monthly orbit_ai_usage_connections_monthly
  ai_model_pricing orbit_knowledge_events orbit_activity_reports orbit_weekly_preferences orbit_profiles
  orbit_notification_messages orbit_proactive_events orbit_search_usage orbit_request_steps orbit_attachments
  orbit_message_attachments email_codes user_api_keys daily_report_tokens daily_report_cloud_contexts
  daily_report_cloud_activity oauth_clients oauth_authorization_requests oauth_authorization_codes
  oauth_access_tokens oauth_refresh_tokens user_mail_accounts daily_report_media_batches
  library_experience_sessions library_experience_images library_publish_tokens note_images note_item_images
  digest_v2_runs digest_v2_artifacts daily_reports email_import_settings processed_emails`.split(/\s+/));

function sample({ name, type }) {
  if (name === 'user_id') return 'alpha';
  if (name === 'purpose') return 'register';
  if (name === 'status') return 'FAILED';
  if (name.endsWith('_json')) return '{}';
  if (name.endsWith('_at')) return '2001-01-01T00:00:00.000Z';
  if (name === 'email') return 'structural@example.invalid';
  if (type === 'INTEGER') return 1;
  if (type === 'REAL') return 0.125;
  assert.equal(type, 'TEXT');
  return 'structural-only';
}

export function supplement(directory, manifest) {
  checkLocation(directory);
  const lease = acquireDataDirectory(directory);
  const inserted = [];
  try {
    for (const store of manifest) {
      lease.assertHeld();
      const db = new DatabaseSync(join(directory, store.name + '.db'));
      try {
        transaction(db, () => {
          const order = object => object.name === 'oauth_clients' ? 0 : 1;
          for (const { name, type } of store.objects.toSorted((a, b) => order(a) - order(b))) {
            if (type !== 'table') continue;
            const table = quote(name);
            if (db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get()) continue;
            assert.ok(supplemental.has(name), 'missing expected domain sample: ' + name);
            const columns = db.prepare('PRAGMA table_xinfo(' + table + ')').all()
              .filter(c => c.pk || c.notnull && c.dflt_value === null);
            const fields = columns.map(c => quote(c.name));
            db.prepare(`INSERT INTO ` + table + ' (' + fields + ') VALUES (' + columns.map(() => '?') + ')')
              .run(...columns.map(sample));
            inserted.push(name);
          }
        });
      } finally { db.close(); }
    }
    assert.deepEqual(new Set(inserted), supplemental);
    return inserted.sort();
  } finally { lease.release(); }
}
