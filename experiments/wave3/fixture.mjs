import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const stores = ['chat', 'schedule', 'reminder', 'activity'];
const quote = name => '"' + name.replaceAll('"', '""') + '"';

async function seed(file) {
  await (await import('../../server/database/connection.ts')).initDb();
  await (await import('../../server/schedule-store.ts')).initScheduleDb();
  await (await import('../../server/reminder-store.ts')).initReminderDb();
  await (await import('../../server/activity-store.ts')).initActivityDb();
  const inserts = {
    chat: "INSERT INTO users(id,email,password_hash,role,created_at,updated_at) VALUES (?,?,'fixture','user','2026-01-01','2026-01-01')",
    schedule: "INSERT INTO categories(id,user_id,name,created_at) VALUES (?,?,'出行','2026-01-01')",
    reminder: "INSERT INTO reminder_migrations(migration_id,applied_at) VALUES (?,?)",
    activity: "INSERT INTO completion_records(id,user_id,source_type,source_id,completed_at,created_at,updated_at) VALUES (?,?,'schedule','s','2026-01-01','2026-01-01','2026-01-01')",
  };
  for (const store of stores) {
    const db = new DatabaseSync(file(store));
    try {
      for (const id of ['alpha', 'beta']) {
        db.prepare(inserts[store]).run(id, store === 'chat' ? id + '@example.invalid' : store === 'reminder' ? '2026-01-01' : id);
      }
    } finally { db.close(); }
  }
}

function schema(db, alias) {
  const objects = db.prepare(`SELECT type, name, sql FROM ${alias}.sqlite_schema
    WHERE name NOT GLOB 'sqlite_autoindex_*' ORDER BY type, name`).all();
  for (const { name, type, sql } of objects) {
    assert.ok(!name.startsWith('sqlite_') && ['table', 'index', 'trigger'].includes(type), name);
    assert.ok(sql && !/WITHOUT\s+ROWID|CREATE\s+VIRTUAL/i.test(sql), name);
  }
  return objects;
}

function transaction(db, action) {
  db.exec('BEGIN');
  try {
    action();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function validate(db, inherited = []) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const violations = db.prepare('PRAGMA foreign_key_check').all().map(row =>
    [row.table, row.rowid, row.parent, row.fkid]);
  assert.deepEqual(violations, inherited);
  if (inherited.length) {
    assert.deepEqual(inherited, [['daily_report_media_assets', 4141, 'daily_report_media_batches', 0]]);
    const held = db.prepare('SELECT id,batch_id,asset_key,status FROM daily_report_media_assets WHERE rowid=4141').get();
    assert.deepEqual({ ...held }, { id: 'historical', batch_id: 'not-present', asset_key: 'held', status: 'FAILED' });
  }
}

function copy(db, groups, inherited = [], onTable) {
  const names = new Set();
  transaction(db, () => {
    for (const { from, objects } of groups) {
      for (const { type, name, sql } of objects) {
        assert.ok(!names.has(name.toLowerCase()), 'schema collision: ' + name);
        names.add(name.toLowerCase());
        if (type !== 'table') continue;
        const table = quote(name);
        const columns = db.prepare(`PRAGMA ${from}.table_xinfo(${table})`).all();
        assert.ok(columns.every(c => !c.hidden && !/^(rowid|_rowid_|oid)$/i.test(c.name)), name);
        const fields = ['rowid', ...columns.map(c => quote(c.name))].join(',');
        db.exec(sql);
        db.exec(`INSERT INTO main.${table} (${fields}) SELECT ${fields} FROM ${from}.${table}`);
        onTable?.(name);
      }
    }
    // Install triggers only after copying rows to avoid replaying application effects.
    for (const { objects } of groups) {
      for (const object of objects) if (object.type !== 'table') db.exec(object.sql);
    }
    validate(db, inherited);
  });
}

export { stores, seed, schema, transaction, copy, validate, quote };
