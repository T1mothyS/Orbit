import type { Database } from 'sql.js';
import { readRows } from './store-connection.js';

const emailClaimColumns = `message_id TEXT NOT NULL, user_id TEXT NOT NULL, import_id TEXT,
  processed_at TEXT NOT NULL, PRIMARY KEY (message_id, user_id)`;

// Only the original four-column table has a global Message-ID key. Never
// replace a table with additional fields, constraints, indexes or dependants.
export function applyEmailClaimSchema(db: Database) {
  db.run(`CREATE TABLE IF NOT EXISTS processed_emails (${emailClaimColumns})`);
  const queryAll = <T>(sql: string) => readRows<T>(db, sql, []);
  const queryOne = <T>(sql: string) => queryAll<T>(sql)[0];
  const key = queryAll<{ name: string; pk: number }>('PRAGMA table_info(processed_emails)')
    .filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => column.name).join(',');
  if (key === 'message_id,user_id') return;
  const definition = queryOne<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='processed_emails'");
  const expected = 'create table processed_emails(message_id text primary key,user_id text not null,import_id text,processed_at text not null)';
  const actual = definition?.sql.toLowerCase().replace(/[ \t\n\r\f]+/g, ' ').replace(/ ?([(),]) ?/g, '$1');
  if (actual !== expected ||
      queryOne(`SELECT 1 FROM sqlite_master WHERE sql IS NOT NULL
        AND NOT (type='table' AND name='processed_emails')
        AND (tbl_name='processed_emails' OR instr(lower(sql),'processed_emails')>0) LIMIT 1`)) {
    throw new Error('邮件导入记录结构未知，请保留原库并检查');
  }
  db.run('BEGIN TRANSACTION');
  try {
    db.run(`CREATE TABLE scoped_email_claims (${emailClaimColumns})`);
    const columns = 'rowid,message_id,user_id,import_id,processed_at';
    db.run(`INSERT INTO scoped_email_claims (${columns}) SELECT ${columns} FROM processed_emails`);
    if (queryOne(`SELECT ${columns} FROM processed_emails EXCEPT SELECT ${columns} FROM scoped_email_claims LIMIT 1`)) {
      throw new Error('邮件导入历史校验失败');
    }
    db.run('DROP TABLE processed_emails');
    db.run('ALTER TABLE scoped_email_claims RENAME TO processed_emails');
    db.run('COMMIT');
  } catch (error) {
    try { db.run('ROLLBACK'); }
    catch (rollbackError) {
      // An implicit rollback can leave no active transaction. Keep both diagnostics and abort startup.
      throw new AggregateError([error, rollbackError], '邮件导入记录转换和回退未能确认，请保留原库并检查', { cause: error });
    }
    throw error;
  }
}
