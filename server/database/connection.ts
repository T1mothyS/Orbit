import { assertTestDataFile } from '../runtime/test-data-directory.js';
import { registerCredentialRevocationCheck } from '../orbit-credential-vault.js';
import { assertWritable } from '../runtime/maintenance.js';
import { checkChatWal, openStore, readRows, writeRows, type StoreConnection } from './store-connection.js';
import { isSealedWorkBuddyKey, sealWorkBuddyKey } from './queries/credentials.js';
import { applyChatSchema, applyOperationSchema } from './schema.js';
import { atomicWriteFile, recoverPersistence, assertPersistenceReady, withPersistenceTransaction } from '../persistence.js';
import { invokeSynchronous } from '../runtime/synchronous-transaction.js';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { setActivityEventSink } from '../activity-events.js';
import { applyCheckinSchema } from '../checkin-schema.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 数据库文件路径；测试可通过 DATA_DIR 使用隔离目录。
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '../..', 'data');
const dbPath = path.join(dataDir, 'chat.db');

// 数据库实例
let db: StoreConnection;

export function assertNoUnreconciledChatWal(databasePath = dbPath): void {
  checkChatWal(databasePath);
}

// 初始化数据库
export async function initDb(): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal']) assertTestDataFile(dataDir, dbPath + suffix);
  assertWritable();
  assertNoUnreconciledChatWal();
  fs.mkdirSync(dataDir, { recursive: true });
  recoverPersistence(dataDir);
  db = await openStore(dbPath);

  if (fs.existsSync(dbPath) && !queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='orbit_ai_usage_monthly'")) {
    const snapshot = path.join(dataDir, 'migration-backups', `home-ai-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(snapshot, { recursive: true });
    fs.copyFileSync(dbPath, path.join(snapshot, path.basename(dbPath)), fs.constants.COPYFILE_EXCL);
  }

  // Freeze the existing stores before the additive connected-report migration.
  if(fs.existsSync(dbPath)&&!queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='orbit_activity_reports'")){
    const snapshot=path.join(dataDir,'migration-backups',`connected-report-${new Date().toISOString().replace(/[:.]/g,'-')}`);
    fs.mkdirSync(snapshot,{recursive:true});
    for(const name of fs.readdirSync(dataDir).filter(name=>name.endsWith('.db')))
      fs.copyFileSync(path.join(dataDir,name),path.join(snapshot,name),fs.constants.COPYFILE_EXCL);
  }

  if (fs.existsSync(dbPath) && !queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='note_images'")) {
    const snapshot = path.join(dataDir, 'migration-backups', `note-images-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(snapshot, { recursive: true });
    for (const name of fs.readdirSync(dataDir).filter(name => name.endsWith('.db'))) fs.copyFileSync(path.join(dataDir, name), path.join(snapshot, name), fs.constants.COPYFILE_EXCL);
  }
  if (fs.existsSync(dbPath)
    && queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='note_item_images'")
    && !queryAll<{ name: string }>('PRAGMA table_info(note_item_images)').some(column => column.name === 'text_offset')) {
    const snapshot = path.join(dataDir, 'migration-backups', `note-image-positions-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(snapshot, { recursive: true });
    fs.copyFileSync(dbPath, path.join(snapshot, path.basename(dbPath)), fs.constants.COPYFILE_EXCL);
  }
  if (fs.existsSync(dbPath) && !queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='library_experience_sessions'")) {
    const snapshot = path.join(dataDir, 'migration-backups', `experience-memory-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(snapshot, { recursive: true });
    for (const name of fs.readdirSync(dataDir).filter(name => name.endsWith('.db'))) fs.copyFileSync(path.join(dataDir, name), path.join(snapshot, name), fs.constants.COPYFILE_EXCL);
  }
  if (fs.existsSync(dbPath) && !queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='android_push_devices'")) {
    const snapshot = path.join(dataDir, 'migration-backups', `android-push-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(snapshot, { recursive: true });
    for (const name of fs.readdirSync(dataDir).filter(name => name.endsWith('.db'))) fs.copyFileSync(path.join(dataDir, name), path.join(snapshot, name), fs.constants.COPYFILE_EXCL);
  }
  if (fs.existsSync(dbPath) && queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='orbit_requests'") && !queryAll<{name:string}>('PRAGMA table_info(orbit_requests)').some(column=>column.name==='execution_meta')) {
    const snapshot=path.join(dataDir,'migration-backups',`chat-reliability-${new Date().toISOString().replace(/[:.]/g,'-')}`);
    fs.mkdirSync(snapshot,{recursive:true});
    for(const name of ['chat.db','schedule.db','reminder.db','activity.db']) if(fs.existsSync(path.join(dataDir,name))) fs.copyFileSync(path.join(dataDir,name),path.join(snapshot,name),fs.constants.COPYFILE_EXCL);
  }
  const chatMigrations = [
    ['ai_connections', 'ai-connections-'],
    ['orbit_ai_usage_events', 'ai-cost-ledger-'],
    ['ai_connections', 'ai-vault-transition-', 'vault_transition'],
    ['users', 'ai-authorization-', 'ai_generation', 'workbuddy_generation', 'chatgpt_generation'],
    ['android_push_deliveries', 'android-delivery-', 'attempt_log', 'lease_until', 'attempt_control'],
  ] as const;
  for (const [table, prefix, ...required] of chatMigrations) {
    if (!fs.existsSync(dbPath)) continue;
    const columns = queryAll<{ name: string }>(`PRAGMA table_info(${table})`);
    if (required.length ? !columns.length || required.every(name => columns.some(c => c.name === name)) : columns.length) continue;
    const directory = path.join(dataDir, 'migration-backups');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const bytes = fs.readFileSync(dbPath);
    let snapshotBytes: Uint8Array = bytes;
    const copy = db.openCopy(bytes);
    try {
      if (queryOne("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_api_keys'")) {
        const plaintext = queryAll<{ user_id: string; api_key: string }>('SELECT user_id,api_key FROM user_api_keys')
          .filter(row => !isSealedWorkBuddyKey(row.api_key));
        if (plaintext.length) {
          copy.run('PRAGMA secure_delete=ON');
          for (const row of plaintext) copy.run('UPDATE user_api_keys SET api_key=? WHERE user_id=?',
            [sealWorkBuddyKey(row.user_id, row.api_key), row.user_id]);
          copy.run('VACUUM');
          snapshotBytes = copy.export();
        }
      }
    } finally { copy.close(); }
    const snapshot = fs.mkdtempSync(path.join(directory, prefix));
    try {
      atomicWriteFile(path.join(snapshot, 'chat.db'), snapshotBytes);
    } catch (error) {
      // Only our new empty folder may go. A published copy (including an
      // uncertain directory sync) must stay available for verification.
      try { fs.rmdirSync(snapshot); } catch { /* Preserve the original failure. */ }
      throw error;
    }
  }
  applyChatSchema(db, { queryAll, queryOne });
  registerCredentialRevocationCheck((relative, digest) => Boolean(queryOne(`
    SELECT 1 FROM operation_results r, json_each(r.result, '$.files') f
    WHERE r.scope = 'admin-account-change' AND r.state = 'committed'
      AND json_extract(f.value, '$.kind') = 'credential'
      AND json_extract(f.value, '$.relative') = ?
      AND (json_extract(f.value, '$.credentialDigest') = ? OR
        json_extract(f.value, '$.code') = 'FILE_IDENTITY_UNAVAILABLE')
    LIMIT 1`, [relative, digest])));
  if (fs.existsSync(dbPath) && !queryOne("SELECT 1 FROM sqlite_master WHERE type='table' AND name='checkin_projects'")) {
    const directory = path.join(dataDir, 'migration-backups');
    fs.mkdirSync(directory, { recursive: true });
    const snapshot = fs.mkdtempSync(path.join(directory, 'checkin-'));
    fs.copyFileSync(dbPath, path.join(snapshot, 'chat.db'), fs.constants.COPYFILE_EXCL);
  }
  applyCheckinSchema(db);
  const legacyKeys = queryAll<{ user_id: string; api_key: string }>('SELECT user_id,api_key FROM user_api_keys')
    .filter(row => !isSealedWorkBuddyKey(row.api_key));
  if (legacyKeys.length) {
    // Atomic chat.db persistence below is the only disk write. A failure retains the old readable file.
    db.run('PRAGMA secure_delete=ON');
    const replacement = legacyKeys.map(row => [sealWorkBuddyKey(row.user_id, row.api_key), row.user_id]);
    for (const params of replacement) db.run('UPDATE user_api_keys SET api_key=? WHERE user_id=?', params);
  }

  setActivityEventSink(event => run('INSERT OR IGNORE INTO orbit_activity_events (id,user_id,kind,source_id,occurred_at,metadata) VALUES (?,?,?,?,?,?)',[event.id,event.userId,event.kind,event.sourceId,event.occurredAt,JSON.stringify(event.metadata)]));

  // 保存到文件
  saveDb();

  console.log('[DB] Database initialized with sql.js');
}

// 保存数据库到文件
export function saveDb(): void {
  db.persist();
}

// 辅助函数：将结果转为对象数组
export function queryAll<T>(sql: string, params: any[] = []): T[] {
  return readRows<T>(db, sql, params);
}

export function queryOne<T>(sql: string, params: any[] = []): T | undefined {
  const results = queryAll<T>(sql, params);
  return results[0];
}

export function run(sql: string, params: any[] = []): { changes: number } {
  return { changes: writeRows(db, sql, params) };
}

export function executeWithoutSave(sql: string, params: any[] = []): void {
  assertWritable();
  const safeParams = params.map(p => p === undefined ? null : p);
  db.run(sql, safeParams);
}

export function runTransaction<T>(callback: () => T): T {
  // A normal run() would export and reopen sql.js inside a manual BEGIN.
  // Use the same deferred write and rollback boundary as the other stores.
  return withPersistenceTransaction(() => {
    const result = invokeSynchronous(callback);
    // executeWithoutSave() deliberately does not mark the store as dirty.
    saveDb();
    return result;
  });
}


export function exportChatDb(): Buffer {
  assertPersistenceReady();
  return Buffer.from(db.export());
}

export function writeRestoredOperationReceipt(
  bytes: Buffer, userId: string, scope: string, operationId: string, inputDigest: string,
): Buffer {
  const copy = db.openCopy(bytes);
  try {
    applyOperationSchema(copy);
    copy.run(`INSERT INTO operation_results (user_id,scope,operation_id,result,created_at,state,input_digest)
      VALUES (?,?,?,?,?,'committed',?)
      ON CONFLICT(user_id,scope,operation_id) DO UPDATE SET
        result=excluded.result,created_at=excluded.created_at,state='committed',input_digest=excluded.input_digest`,
    [userId, scope, operationId, JSON.stringify({ success: true }), new Date().toISOString(), inputDigest]);
    return Buffer.from(copy.export());
  } finally { copy.close(); }
}

export function inspectBackupDatabase(name: string, bytes: Buffer): { workBuddy: boolean; localMail: boolean } {
  const copy = db.openCopy(bytes);
  try {
    const check = copy.prepare('PRAGMA quick_check');
    const healthy = check.step() && check.getAsObject().quick_check === 'ok' && !check.step();
    check.free();
    if (!healthy) throw new Error('quick_check failed');
    const hasRows = (sql: string) => {
      const statement = copy.prepare(sql);
      try { return statement.step(); } finally { statement.free(); }
    };
    return {
      workBuddy: name === 'chat.db' && hasRows("SELECT 1 FROM user_api_keys WHERE api_key LIKE 'orbit-key:v1:%' LIMIT 1"),
      localMail: name === 'chat.db' && hasRows('SELECT 1 FROM user_mail_accounts LIMIT 1'),
    };
  } catch {
    throw new Error(`系统备份中的 ${name} 未通过 SQLite 完整性或架构检查`);
  } finally {
    copy.close();
  }
}

// Work on a copy: backups and old snapshot restores must not transfer mobile credentials or replay Push.
export function sanitizeAndroidPushBackup(bytes:Buffer):Buffer {
  const copy=db.openCopy(bytes);
  try {
    copy.run('PRAGMA secure_delete=ON');
    let changed=false;
    for(const table of ['android_push_deliveries','android_push_devices','android_push_preferences']) {
      const lookup=copy.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`);
      const exists=lookup.step();lookup.free();
      if(!exists)continue;
      const counter=copy.prepare(`SELECT COUNT(*) AS count FROM ${table}`);
      const populated=counter.step()&&Number(counter.getAsObject().count)>0;counter.free();
      if(populated){copy.run(`DELETE FROM ${table}`);changed=true;}
    }
    if(changed)copy.run('VACUUM');
    return changed?Buffer.from(copy.export()):Buffer.from(bytes);
  }finally{copy.close();}
}
