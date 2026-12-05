import type { Database } from 'sql.js';

export function applyCheckinSchema(db: Database) {
  db.run(`
    CREATE TABLE IF NOT EXISTS checkin_projects (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS checkin_projects_owner ON checkin_projects(user_id);
    CREATE TABLE IF NOT EXISTS checkin_revisions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT NOT NULL,
      effective_at TEXT NOT NULL, timezone TEXT NOT NULL, config_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS checkin_revisions_project ON checkin_revisions(user_id, project_id, effective_at);
    CREATE TABLE IF NOT EXISTS checkin_records (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT NOT NULL, revision_id TEXT NOT NULL,
      instance_id TEXT, day TEXT NOT NULL, planned_at TEXT, actual_at TEXT NOT NULL,
      submitted_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'incomplete', 'offTarget')),
      number_value REAL, choices_json TEXT NOT NULL, note TEXT NOT NULL, photos_json TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS checkin_planned_once ON checkin_records(user_id, instance_id) WHERE instance_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS checkin_records_day ON checkin_records(user_id, day);
  `);
}
