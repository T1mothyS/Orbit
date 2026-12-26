import { migrateAiHistory, migrateUsers, migrateSessions, migratePreferences, migrateNotes, migrateLibraryEntries, migrateLibraryVersions, type SchemaQueries } from './migrations.js';
import type { Database } from 'sql.js';
import { PushJournal } from '../android-push-journal.js';

// Existing creation, column migrations, data backfills and indexes stay in their original order.
export function applyChatSchema(db: Database, { queryAll, queryOne }: SchemaQueries): void {
  // sql.js 以内存数据库运行并整体导出文件，不能消费原生 SQLite WAL。
  db.run('PRAGMA journal_mode = DELETE');
  // Mobile registration identities must not survive account/device deletion in SQLite free space.
  db.run('PRAGMA secure_delete = ON');

  // Installation identities are operational credentials, never included in account exports.
  db.run(`CREATE TABLE IF NOT EXISTS android_push_preferences (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0)`);
  db.run(`CREATE TABLE IF NOT EXISTS android_push_devices (
    id TEXT PRIMARY KEY, installation_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL,
    key_hash TEXT NOT NULL, fid TEXT UNIQUE, generation TEXT NOT NULL, auth_version INTEGER NOT NULL,
    permission INTEGER NOT NULL, label TEXT NOT NULL, version TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  db.run(`CREATE TABLE IF NOT EXISTS android_push_deliveries (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, device_id TEXT NOT NULL, generation TEXT NOT NULL,
    schedule_id TEXT, expected_state TEXT, trigger_at TEXT NOT NULL, expires_at TEXT NOT NULL,
    kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, target_path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT, error TEXT, receipt TEXT, created_at TEXT NOT NULL, sent_at TEXT,
    dedupe_key TEXT NOT NULL UNIQUE, attempt_log TEXT, lease_until TEXT, attempt_control TEXT)`);
  db.run('CREATE INDEX IF NOT EXISTS idx_android_push_due ON android_push_deliveries(status,next_retry_at)');
  const pushColumns = queryAll<{ name: string }>('PRAGMA table_info(android_push_deliveries)');
  db.run('CREATE INDEX IF NOT EXISTS idx_android_push_owner ON android_push_deliveries(user_id,created_at,id)');
  for (const name of ['attempt_log', 'lease_until', 'attempt_control']) {
    if (!pushColumns.some(c => c.name === name)) db.run('ALTER TABLE android_push_deliveries ADD COLUMN ' + name + ' TEXT');
  }
  db.run(`CREATE INDEX IF NOT EXISTS idx_android_push_lease ON android_push_deliveries(lease_until)
    WHERE lease_until IS NOT NULL`);
  db.run(`UPDATE android_push_deliveries SET status='suppressed',error='journal_invalid',next_retry_at=NULL
    WHERE status='sending' AND attempt_log IS NULL AND lease_until IS NULL
      AND (attempts<=0 OR sent_at IS NOT NULL OR receipt IS NOT NULL)`);
  db.run(`UPDATE android_push_deliveries SET status='failed',error='process_interrupted'
    WHERE status='sending' AND attempt_log IS NULL AND lease_until IS NULL
      AND sent_at IS NULL AND receipt IS NULL AND attempts>0`);
  new PushJournal(queryAll, (sql, params) => {
    db.run(sql, params as any[]);
    return db.getRowsModified();
  }).recover(new Date().toISOString(), true);

  applyOperationSchema(db);

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      model TEXT NOT NULL,
      sdk_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      model TEXT,
      created_at TEXT NOT NULL,
      tool_calls TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS ai_schedule_messages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      intent TEXT,
      schedule_items TEXT,
      plan TEXT,
      knowledge_sources TEXT,
      created_at TEXT NOT NULL
    )
  `);

  migrateAiHistory(db, { queryAll, queryOne });
  db.run(`CREATE TABLE IF NOT EXISTS orbit_conversations (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,title TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)`);
  db.run(`CREATE TABLE IF NOT EXISTS orbit_preferences (user_id TEXT PRIMARY KEY,auto_knowledge INTEGER NOT NULL DEFAULT 0)`);
  db.run(`CREATE TABLE IF NOT EXISTS orbit_requests (id TEXT NOT NULL,user_id TEXT NOT NULL,conversation_id TEXT NOT NULL,state TEXT NOT NULL,body TEXT NOT NULL,result TEXT,error TEXT,created_at TEXT NOT NULL,PRIMARY KEY(user_id,id))`);
  if(!queryAll<{name:string}>('PRAGMA table_info(orbit_requests)').some(c=>c.name==='execution_meta')) db.run('ALTER TABLE orbit_requests ADD COLUMN execution_meta TEXT');
  const conversationColumns=queryAll<{name:string}>('PRAGMA table_info(orbit_conversations)');
  for(const [name,type] of [['is_main','INTEGER NOT NULL DEFAULT 0'],['scope_schedule_id','TEXT'],['last_read_at','TEXT'],['active_plan_message_id','TEXT']]) {
    if(!conversationColumns.some(c=>c.name===name)) db.run(`ALTER TABLE orbit_conversations ADD COLUMN ${name} ${type}`);
  }
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS orbit_main_user ON orbit_conversations(user_id) WHERE is_main=1');
  const preferenceColumns=queryAll<{name:string}>('PRAGMA table_info(orbit_preferences)');
  if(!preferenceColumns.some(c=>c.name==='proactive_enabled'))db.run('ALTER TABLE orbit_preferences ADD COLUMN proactive_enabled INTEGER NOT NULL DEFAULT 0');
  if(!preferenceColumns.some(c=>c.name==='ai_selection'))db.run('ALTER TABLE orbit_preferences ADD COLUMN ai_selection TEXT');
  if(!preferenceColumns.some(c=>c.name==='statistics_filters'))db.run('ALTER TABLE orbit_preferences ADD COLUMN statistics_filters TEXT');
  if (!preferenceColumns.some(column => column.name === 'home')) db.run('ALTER TABLE orbit_preferences ADD COLUMN home TEXT');
  if (!preferenceColumns.some(column => column.name === 'ai_routing')) db.run('ALTER TABLE orbit_preferences ADD COLUMN ai_routing TEXT');
  if (!preferenceColumns.some(column => column.name === 'ai_pricing_preferences')) db.run('ALTER TABLE orbit_preferences ADD COLUMN ai_pricing_preferences TEXT');
  db.run(`CREATE TABLE IF NOT EXISTS ai_connections (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider_type TEXT NOT NULL, name TEXT NOT NULL,
    base_url TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
    configured_models_json TEXT NOT NULL DEFAULT '[]', directory_models_json TEXT NOT NULL DEFAULT '[]',
    default_model TEXT NOT NULL DEFAULT '', credential_version TEXT NOT NULL DEFAULT '',
    legacy_slot TEXT, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    vault_transition TEXT,
    UNIQUE(user_id, legacy_slot)
  )`);
  if (!queryAll<{ name: string }>('PRAGMA table_info(ai_connections)').some(column => column.name === 'vault_transition')) {
    db.run('ALTER TABLE ai_connections ADD COLUMN vault_transition TEXT');
  }
  db.run('CREATE INDEX IF NOT EXISTS ai_connections_user_sort ON ai_connections(user_id,sort_order)');
  db.run(`CREATE TABLE IF NOT EXISTS orbit_ai_usage_monthly (
    user_id TEXT NOT NULL, month TEXT NOT NULL, source TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
    requests INTEGER NOT NULL, token_reports INTEGER NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
    cost_reports INTEGER NOT NULL, cost_usd REAL NOT NULL,
    PRIMARY KEY(user_id,month,source,provider,model)
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS orbit_ai_usage_connections_monthly (
    user_id TEXT NOT NULL, month TEXT NOT NULL, connection_id TEXT NOT NULL, source TEXT NOT NULL,
    provider TEXT NOT NULL, model TEXT NOT NULL, requests INTEGER NOT NULL, token_reports INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_input_tokens INTEGER,
    cache_creation_input_tokens INTEGER, PRIMARY KEY(user_id,month,connection_id,source,provider,model)
  )`);
  const usageColumns = new Set(queryAll<{ name: string }>('PRAGMA table_info(orbit_ai_usage_connections_monthly)').map(column => column.name));
  for (const [name, type] of [
    ['connection_name_snapshot', 'TEXT'],
    ['reasoning_tokens', 'INTEGER'],
    ['provider_cost_usd', 'REAL NOT NULL DEFAULT 0'], ['provider_cost_cny', 'REAL NOT NULL DEFAULT 0'],
    ['estimated_cost_usd', 'REAL NOT NULL DEFAULT 0'], ['estimated_cost_cny', 'REAL NOT NULL DEFAULT 0'],
    ['provider_cost_reports', 'INTEGER NOT NULL DEFAULT 0'], ['estimated_cost_reports', 'INTEGER NOT NULL DEFAULT 0'],
    ['provider_usd_reports', 'INTEGER NOT NULL DEFAULT 0'], ['provider_cny_reports', 'INTEGER NOT NULL DEFAULT 0'],
    ['estimated_usd_reports', 'INTEGER NOT NULL DEFAULT 0'], ['estimated_cny_reports', 'INTEGER NOT NULL DEFAULT 0'],
    ['free_requests', 'INTEGER NOT NULL DEFAULT 0'], ['unknown_cost_requests', 'INTEGER NOT NULL DEFAULT 0'],
    ['unpriced_requests', 'INTEGER NOT NULL DEFAULT 0'], ['missing_token_requests', 'INTEGER NOT NULL DEFAULT 0'],
    ['ledger_requests', 'INTEGER NOT NULL DEFAULT 0'], ['compat_requests', 'INTEGER NOT NULL DEFAULT 0'],
    ['input_token_reports', 'INTEGER NOT NULL DEFAULT 0'], ['output_token_reports', 'INTEGER NOT NULL DEFAULT 0'],
    ['total_tokens', 'INTEGER'], ['ledger_token_reports', 'INTEGER NOT NULL DEFAULT 0'],
  ]) {
    if (!usageColumns.has(name)) db.run(`ALTER TABLE orbit_ai_usage_connections_monthly ADD COLUMN ${name} ${type}`);
  }
  db.run(`CREATE TABLE IF NOT EXISTS ai_model_pricing (
    user_id TEXT NOT NULL, connection_id TEXT NOT NULL, model_id TEXT NOT NULL,
    pricing_mode TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'USD',
    input_per_1m REAL, output_per_1m REAL, cache_read_per_1m REAL, cache_write_per_1m REAL, reasoning_per_1m REAL,
    updated_at TEXT NOT NULL, PRIMARY KEY(user_id,connection_id,model_id)
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS orbit_ai_usage_events (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, month TEXT NOT NULL, feature TEXT NOT NULL,
    provider_type TEXT NOT NULL, connection_id TEXT NOT NULL, connection_name_snapshot TEXT NOT NULL DEFAULT '',
    model_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ok',
    input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
    provider_reported_cost REAL, provider_reported_currency TEXT, estimated_cost REAL, estimated_currency TEXT,
    cost_status TEXT NOT NULL, pricing_snapshot_json TEXT NOT NULL
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_orbit_ai_usage_events_user_month ON orbit_ai_usage_events(user_id,month,created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_orbit_ai_usage_events_retention ON orbit_ai_usage_events(created_at)');
  db.run(`CREATE TRIGGER IF NOT EXISTS orbit_ai_usage_events_immutable
    BEFORE UPDATE ON orbit_ai_usage_events BEGIN SELECT RAISE(ABORT,'AI usage events are immutable'); END`);
  db.run(`CREATE TABLE IF NOT EXISTS orbit_knowledge_events (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,entry_id TEXT NOT NULL,kind TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(user_id,id))`);
  db.run('CREATE INDEX IF NOT EXISTS orbit_knowledge_events_period ON orbit_knowledge_events(user_id,kind,created_at)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_metrics_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_activity_events (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,kind TEXT NOT NULL,source_id TEXT NOT NULL,occurred_at TEXT NOT NULL,metadata TEXT NOT NULL)');
  db.run('CREATE INDEX IF NOT EXISTS orbit_activity_period ON orbit_activity_events(user_id,occurred_at,kind)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_activity_reports (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,range_start TEXT NOT NULL,range_end TEXT NOT NULL,snapshot TEXT NOT NULL,snapshot_hash TEXT NOT NULL,insights TEXT,insight_error TEXT,created_at TEXT NOT NULL,UNIQUE(user_id,snapshot_hash))');
  db.run('CREATE TABLE IF NOT EXISTS orbit_weekly_preferences (user_id TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,weekday INTEGER NOT NULL DEFAULT 0,hour INTEGER NOT NULL DEFAULT 20,minute INTEGER NOT NULL DEFAULT 0,last_cutoff TEXT)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_profiles (user_id TEXT PRIMARY KEY,avatar_id TEXT)');
  const reportColumns=queryAll<{name:string}>('PRAGMA table_info(orbit_activity_reports)');
  if(!reportColumns.some(c=>c.name==='auto_cutoff'))db.run('ALTER TABLE orbit_activity_reports ADD COLUMN auto_cutoff TEXT');
  if (!reportColumns.some(c => c.name === 'scheduled_insights')) db.run('ALTER TABLE orbit_activity_reports ADD COLUMN scheduled_insights TEXT');
  if (!reportColumns.some(c => c.name === 'scheduled_insight_error')) db.run('ALTER TABLE orbit_activity_reports ADD COLUMN scheduled_insight_error TEXT');
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS orbit_report_cutoff ON orbit_activity_reports(user_id,auto_cutoff)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_notification_messages (notification_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,message_id TEXT NOT NULL,delivery_key TEXT NOT NULL,UNIQUE(user_id,delivery_key))');
  db.run('INSERT OR IGNORE INTO orbit_metrics_meta (key,value) VALUES (?,?)',[ 'activity_tracking_since',new Date().toISOString()]);
  db.run('INSERT OR IGNORE INTO orbit_metrics_meta (key,value) VALUES (?,?)',['knowledge_tracking_since',new Date().toISOString()]);
  db.run(`CREATE TABLE IF NOT EXISTS orbit_schedule_reminders (user_id TEXT NOT NULL,schedule_id TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,minutes INTEGER NOT NULL DEFAULT 15,snoozed_until TEXT,PRIMARY KEY(user_id,schedule_id))`);
  const reminderColumns = queryAll<{ name: string }>('PRAGMA table_info(orbit_schedule_reminders)');
  if (!reminderColumns.some(column => column.name === 'use_offsets')) db.run('ALTER TABLE orbit_schedule_reminders ADD COLUMN use_offsets INTEGER NOT NULL DEFAULT 0');
  if (!reminderColumns.some(column => column.name === 'strong')) db.run('ALTER TABLE orbit_schedule_reminders ADD COLUMN strong INTEGER NOT NULL DEFAULT 0');
  db.run(`CREATE TABLE IF NOT EXISTS orbit_proactive_events (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,schedule_id TEXT NOT NULL,instance_id TEXT,expected_state TEXT NOT NULL,trigger_at TEXT NOT NULL,state TEXT NOT NULL,message_id TEXT,error TEXT,created_at TEXT NOT NULL,UNIQUE(user_id,schedule_id,expected_state,trigger_at))`);
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS orbit_proactive_trigger ON orbit_proactive_events(user_id,schedule_id,trigger_at)');
  const proactiveColumns=queryAll<{name:string}>('PRAGMA table_info(orbit_proactive_events)');
  for(const name of ['handled_action','handled_at','next_reminder_at']) if(!proactiveColumns.some(c=>c.name===name))db.run(`ALTER TABLE orbit_proactive_events ADD COLUMN ${name} TEXT`);
  const orbitColumns=queryAll<{name:string}>('PRAGMA table_info(ai_schedule_messages)');
  if(!orbitColumns.some(c=>c.name==='conversation_id'))db.run('ALTER TABLE ai_schedule_messages ADD COLUMN conversation_id TEXT');
  if(!orbitColumns.some(c=>c.name==='orbit_meta'))db.run('ALTER TABLE ai_schedule_messages ADD COLUMN orbit_meta TEXT');
  db.run('CREATE INDEX IF NOT EXISTS orbit_history_conversation ON ai_schedule_messages(user_id,conversation_id,created_at)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_search_usage (month TEXT PRIMARY KEY,calls INTEGER NOT NULL DEFAULT 0,stopped INTEGER NOT NULL DEFAULT 0)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_request_steps (user_id TEXT NOT NULL,request_id TEXT NOT NULL,id TEXT NOT NULL,label TEXT NOT NULL,state TEXT NOT NULL,query TEXT,at TEXT NOT NULL,PRIMARY KEY(user_id,request_id,id))');
  const stepColumns=queryAll<{name:string}>('PRAGMA table_info(orbit_request_steps)');
  if(!stepColumns.some(c=>c.name==='result_count'))db.run('ALTER TABLE orbit_request_steps ADD COLUMN result_count INTEGER');
  db.run('CREATE TABLE IF NOT EXISTS orbit_attachments (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,conversation_id TEXT NOT NULL,state TEXT NOT NULL,error TEXT,extraction TEXT,created_at TEXT NOT NULL)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_message_attachments (user_id TEXT NOT NULL,message_id TEXT NOT NULL,attachment_id TEXT NOT NULL,PRIMARY KEY(user_id,message_id,attachment_id))');
  db.run('CREATE INDEX IF NOT EXISTS orbit_attachment_conversation ON orbit_attachments(user_id,conversation_id,created_at)');
  db.run('CREATE TABLE IF NOT EXISTS orbit_model_capabilities (user_id TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,credential_version TEXT NOT NULL,capability TEXT NOT NULL,verified_at TEXT NOT NULL,PRIMARY KEY(user_id,provider,model,capability))');


  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      disabled INTEGER NOT NULL DEFAULT 0,
      auth_version INTEGER NOT NULL DEFAULT 0,
      preferred_model TEXT,
      admin_shared_api_enabled INTEGER NOT NULL DEFAULT 0,
      ai_generation INTEGER NOT NULL DEFAULT 0,
      workbuddy_generation INTEGER NOT NULL DEFAULT 0,
      chatgpt_generation INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_login_at TEXT
    )
  `);

  migrateUsers(db, { queryAll, queryOne });

  db.run(`
    CREATE TABLE IF NOT EXISTS invite_codes (
      role TEXT PRIMARY KEY CHECK (role IN ('admin', 'user')),
      code_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      rotated_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    )
  `);

  migrateSessions(db, { queryAll, queryOne });

  db.run(`
    CREATE TABLE IF NOT EXISTS email_codes (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      code TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('register', 'reset_password')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 0,
      hour INTEGER NOT NULL DEFAULT 8,
      minute INTEGER NOT NULL DEFAULT 0,
      reminder_email TEXT,
      email_enabled INTEGER NOT NULL DEFAULT 1,
      report_email_enabled INTEGER NOT NULL DEFAULT 0,
      daily_report_delivery_sources TEXT NOT NULL DEFAULT '["local"]',
      in_app_enabled INTEGER NOT NULL DEFAULT 1,
      browser_enabled INTEGER NOT NULL DEFAULT 1,
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
      quiet_start TEXT NOT NULL DEFAULT '22:00',
      quiet_end TEXT NOT NULL DEFAULT '08:00',
      home_location_name TEXT,
      home_location_admin1 TEXT,
      home_location_country TEXT,
      home_latitude REAL,
      home_longitude REAL,
      home_timezone TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  migratePreferences(db, { queryAll, queryOne });

  db.run(`
    CREATE TABLE IF NOT EXISTS user_api_keys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      api_key TEXT NOT NULL,
      base_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS daily_report_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      token_hash TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  // ChatGPT Work Cloud 的日报连接使用独立 OAuth 记录；只保存哈希和最小授权元数据。
  db.run(`
    CREATE TABLE IF NOT EXISTS daily_report_cloud_contexts (
      user_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 1,
      context_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS daily_report_cloud_activity (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      activity_date TEXT NOT NULL,
      title TEXT NOT NULL,
      evidence TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id TEXT PRIMARY KEY,
      client_name TEXT NOT NULL,
      redirect_uris_json TEXT NOT NULL,
      grant_types_json TEXT NOT NULL,
      response_types_json TEXT NOT NULL,
      token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS oauth_authorization_requests (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      scope TEXT NOT NULL,
      state TEXT,
      code_challenge TEXT NOT NULL,
      code_challenge_method TEXT NOT NULL,
      resource TEXT NOT NULL,
      csrf_hash TEXT NOT NULL,
      user_id TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
      code_hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      scope TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      code_challenge_method TEXT NOT NULL,
      resource TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      used_at TEXT,
      FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS oauth_access_tokens (
      token_hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT,
      FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
      token_hash TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT,
      rotated_at TEXT,
      FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_mail_accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL DEFAULT 'qq' CHECK (provider = 'qq'),
      username TEXT NOT NULL,
      encrypted_auth_code TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS note_items (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      is_optimized INTEGER NOT NULL DEFAULT 0,
      optimization_count INTEGER NOT NULL DEFAULT 0,
      optimization_previous_content TEXT,
      content_revision INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT,
      color TEXT NOT NULL DEFAULT 'neutral' CHECK (color IN ('neutral', 'purple', 'blue', 'green', 'amber', 'rose')),
      linked_schedule_ids TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  migrateNotes(db, { queryAll, queryOne });

  db.run(`
    CREATE TABLE IF NOT EXISTS library_entries (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('fragment', 'article')),
      type TEXT NOT NULL CHECK (type IN ('knowledge', 'insight', 'framework', 'experience', 'tutorial', 'reference')),
      source_id TEXT,
      slug TEXT,
      title TEXT,
      content TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'archived')),
      source_type TEXT NOT NULL DEFAULT 'manual',
      source_ref TEXT,
      source_url TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      relations_json TEXT NOT NULL DEFAULT '[]',
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      published_at TEXT,
      archived_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  migrateLibraryEntries(db, { queryAll, queryOne });

  db.run(`
    CREATE TABLE IF NOT EXISTS library_preferences (
      user_id TEXT PRIMARY KEY,
      sort TEXT NOT NULL CHECK (sort IN ('title_asc', 'title_desc', 'updated_asc', 'updated_desc', 'created_asc', 'created_desc')),
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  // Cloud 日报媒体准备批次；媒体正文仍保存在 daily-report-media 文件目录，数据库只保存归属和校验元数据。
  db.run(`
    CREATE TABLE IF NOT EXISTS daily_report_media_batches (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      report_date TEXT NOT NULL,
      run_id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('PREPARING', 'READY', 'COMMITTED', 'FAILED', 'PENDING_RETRY', 'EXPIRED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      committed_at TEXT,
      failure_reason TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS daily_report_media_assets (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      asset_key TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('HOSTED', 'FAILED')),
      selected_candidate INTEGER,
      original_url TEXT,
      source_url TEXT,
      source_domain TEXT,
      hosted_url TEXT,
      filename TEXT,
      sha256 TEXT,
      mime_type TEXT,
      size_bytes INTEGER,
      attempts_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (batch_id, asset_key),
      FOREIGN KEY (batch_id) REFERENCES daily_report_media_batches(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS library_entry_versions (
      id TEXT PRIMARY KEY,
      entry_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      title TEXT,
      summary TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      relations_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY (entry_id) REFERENCES library_entries(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  migrateLibraryVersions(db, { queryAll, queryOne });

  if (!queryAll<{ name: string }>('PRAGMA table_info(library_entry_versions)').some(column => column.name === 'metadata_json')) {
    db.run("ALTER TABLE library_entry_versions ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'");
  }
  db.run(`CREATE TABLE IF NOT EXISTS library_experience_sessions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, entry_id TEXT UNIQUE,
    revision INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL,
    data_json TEXT NOT NULL, search_text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_experience_user ON library_experience_sessions(user_id,updated_at)');
  db.run(`CREATE TABLE IF NOT EXISTS library_experience_images (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_id TEXT NOT NULL,
    upload_key TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(user_id,session_id,upload_key)
  )`);
  if (!queryAll<{name:string}>('PRAGMA table_info(library_experience_images)').some(column => column.name === 'upload_hash')) db.run("ALTER TABLE library_experience_images ADD COLUMN upload_hash TEXT NOT NULL DEFAULT ''");

  db.run(`
    CREATE TABLE IF NOT EXISTS library_comments (
      id TEXT PRIMARY KEY,
      entry_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (entry_id) REFERENCES library_entries(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS library_publish_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      token_hash TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  // 创建索引
  db.run('CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_ai_schedule_messages_user_created ON ai_schedule_messages(user_id, created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_email_codes_email ON email_codes(email)');
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_report_token_hash ON daily_report_tokens(token_hash)');
  db.run('CREATE INDEX IF NOT EXISTS idx_daily_report_cloud_activity_user_date ON daily_report_cloud_activity(user_id, activity_date DESC, updated_at DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_daily_report_media_batches_user_date ON daily_report_media_batches(user_id, report_date DESC, updated_at DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_daily_report_media_batches_expiry ON daily_report_media_batches(status, expires_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_daily_report_media_assets_batch ON daily_report_media_assets(batch_id, updated_at DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_oauth_authorization_requests_expires ON oauth_authorization_requests(expires_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_oauth_authorization_codes_expires ON oauth_authorization_codes(expires_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_oauth_access_tokens_user ON oauth_access_tokens(user_id, revoked_at, expires_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_family ON oauth_refresh_tokens(family_id, revoked_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_note_items_user_updated ON note_items(user_id, updated_at)');
  db.run('CREATE TABLE IF NOT EXISTS note_images (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL)');
  db.run('CREATE TABLE IF NOT EXISTS note_item_images (user_id TEXT NOT NULL, note_id TEXT NOT NULL, image_id TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(user_id,note_id,image_id))');
  if (!queryAll<{ name: string }>('PRAGMA table_info(note_item_images)').some(column => column.name === 'text_offset')) {
    db.run('ALTER TABLE note_item_images ADD COLUMN text_offset INTEGER');
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_note_item_images_file ON note_item_images(user_id,image_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_library_entries_user_updated ON library_entries(user_id, updated_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_library_entries_user_kind ON library_entries(user_id, kind, status)');
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_library_entries_user_source ON library_entries(user_id, source_id) WHERE source_id IS NOT NULL');
  db.run('CREATE INDEX IF NOT EXISTS idx_library_versions_entry_created ON library_entry_versions(entry_id, created_at DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_library_comments_entry_created ON library_comments(entry_id, created_at ASC)');
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_library_publish_token_hash ON library_publish_tokens(token_hash)');

}

export function applyOperationSchema(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS operation_results (
    user_id TEXT NOT NULL, scope TEXT NOT NULL, operation_id TEXT NOT NULL,
    result TEXT NOT NULL, created_at TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'committed', input_digest TEXT,
    PRIMARY KEY (user_id, scope, operation_id)
  )`);
  const statement = db.prepare('PRAGMA table_info(operation_results)');
  const columns = new Set<unknown>();
  try { while (statement.step()) columns.add(statement.getAsObject().name); }
  finally { statement.free(); }
  if (!columns.has('state')) db.run("ALTER TABLE operation_results ADD COLUMN state TEXT NOT NULL DEFAULT 'committed'");
  if (!columns.has('input_digest')) db.run('ALTER TABLE operation_results ADD COLUMN input_digest TEXT');
}
