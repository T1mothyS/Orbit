import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setCycleEditSink, type CycleEdit } from './cycle-notification.js';
import { recordInAppEvents } from './notification-in-app.js';
import type { ReceiptPage } from '../src/utils/notification-receipt.js';
import type { InAppObservation } from '../src/utils/in-app-observation.js';
import { popupLifetime, recordBrowserEvent, type BrowserEvent } from './notification-browser.js';
import { notificationForBackup, archivedAttempts, changeHeldOccurrence, heldOccurrenceMissing, maxNotificationAttempts } from './notification-controls.js';
import { NotificationAttempts, projectedStatus, projectReceipt, readyForClaim, statusProjection, type NotificationAttemptRow, type NotificationLease } from './notification-attempts.js';
export type { NotificationLease } from './notification-attempts.js';
import { quietDeadline, setQuietEditSink } from './notification-quiet.js';
import type { DbReminder } from './database/types.js';
import { applyEmailClaimSchema } from './database/email-import-claims.js';
import { assertTestDataFile } from './runtime/test-data-directory.js';
import { assertWritable, runAdmittedContinuation } from './runtime/maintenance.js';
import { openStore, readRows, writeRows, type StoreConnection } from './database/store-connection.js';
import { recoverPersistence, assertPersistenceReady, withPersistenceTransaction } from './persistence.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';
import { parseMediaReceipt, type DailyReportMediaReceipt } from './daily-report-media-receipt.js';
import { DigestV3Store, migrateDigestV3Schema } from './digest-v3-store.js';
import { DigestResearchStore, migrateResearchSchema } from './digest-research-store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'activity.db');

export type ActionSource = 'schedule' | 'reminder';
export type NotificationChannel = 'email' | 'in_app' | 'browser' | 'push';
export type NotificationStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'suppressed';
export type DailyReportSource = 'local' | 'cloud';
export type DailyReportDeliveryStatus = 'received' | 'candidate';

export interface DailyReportRecord {
  mediaReceipt: DailyReportMediaReceipt | null;
  id: string;
  userId: string;
  reportDate: string;
  source: DailyReportSource;
  deliveryStatus: DailyReportDeliveryStatus;
  markdown: string;
  contentHash: string;
  publishedAt: string;
  updatedAt: string;
  emailNotificationId: string | null;
}

export interface CompletionRecord {
  id: string;
  userId: string;
  sourceType: ActionSource;
  sourceId: string;
  instanceId: string | null;
  completedAt: string;
  note: string | null;
  amountCents: number | null;
  currency: string;
  billDate: string | null;
  reopenedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AttachmentRecord {
  id: string;
  userId: string;
  completionId: string | null;
  importId: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storagePath: string;
  createdAt: string;
}

export interface NotificationDelivery {
  id: string;
  userId: string;
  sourceType: string;
  sourceId: string;
  instanceId: string | null;
  channel: NotificationChannel;
  kind: string;
  title: string;
  body: string;
  scheduledAt: string;
  status: NotificationStatus;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  lastError: string | null;
  sentAt: string | null;
  readAt: string | null;
  dedupeKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueNotificationResult {
  notification: NotificationDelivery;
  created: boolean;
}

export interface AiImportRecord {
  id: string;
  userId: string;
  sourceType: 'text' | 'image' | 'email';
  status: 'draft' | 'confirmed' | 'expired' | 'deleted';
  inputText: string | null;
  draft: Record<string, unknown>;
  expiresAt: string;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

let db: StoreConnection;

function nowIso(): string {
  return new Date().toISOString();
}

function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function persist(): void {
  db.persist();
}

export const digestV3Store = new DigestV3Store(() => db, persist);
export const digestResearchStore = new DigestResearchStore(() => db, persist);

function queryAll<T>(sql: string, params: unknown[] = []): T[] {
  return readRows<T>(db, sql, params.map(value => value === undefined ? null : value));
}

function queryOne<T>(sql: string, params: unknown[] = []): T | undefined {
  return queryAll<T>(sql, params)[0];
}

function run(sql: string, params: unknown[] = [], save: 'always' | 'ifChanged' = 'always'): number {
  return writeRows(db, sql, params, save);
}

const deliveryAttempts = new NotificationAttempts(queryAll, (sql, params) => run(sql, params, 'ifChanged'));

function rowToCompletion(row: any): CompletionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    instanceId: row.instance_id,
    completedAt: row.completed_at,
    note: row.note,
    amountCents: row.amount_cents == null ? null : Number(row.amount_cents),
    currency: row.currency || 'CNY',
    billDate: row.bill_date,
    reopenedAt: row.reopened_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToAttachment(row: any): AttachmentRecord {
  return {
    id: row.id,
    userId: row.user_id,
    completionId: row.completion_id,
    importId: row.import_id,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    storagePath: row.storage_path,
    createdAt: row.created_at,
  };
}

function rowToNotification(row: any): NotificationDelivery {
  return {
    id: row.id,
    userId: row.user_id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    instanceId: row.instance_id,
    channel: row.channel,
    kind: row.kind,
    title: row.title,
    body: row.body,
    scheduledAt: row.scheduled_at,
    status: projectedStatus(row),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    nextRetryAt: row.quiet_until && (!row.next_retry_at || Date.parse(row.quiet_until) > Date.parse(row.next_retry_at))
      ? row.quiet_until : row.next_retry_at,
    lastError: row.last_error,
    sentAt: row.sent_at,
    readAt: row.read_at,
    dedupeKey: row.dedupe_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToDailyReport(row: any): DailyReportRecord {
  return {
    mediaReceipt: parseMediaReceipt(row.media_receipt_json),
    id: row.id,
    userId: row.user_id,
    reportDate: row.report_date,
    source: row.source === 'cloud' ? 'cloud' : 'local',
    deliveryStatus: row.delivery_status === 'received' && (row.source === 'local' || row.source === 'cloud')
      ? 'received' : 'candidate',
    markdown: row.markdown,
    contentHash: row.content_hash,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    emailNotificationId: row.email_notification_id || null,
  };
}

function migrateDailyReportsTable(): void {
  const columns = queryAll<{ name: string }>('PRAGMA table_info(daily_reports)');
  const names = new Set(columns.map(column => column.name));
  // SQLite resolves identifiers case-insensitively. A case variant still
  // carries state, but must be rebuilt for canonical object keys on reads.
  const fields = new Set(columns.map(column => column.name.toLowerCase()));
  const hasSource = fields.has('source');
  const hasDeliveryStatus = fields.has('delivery_status');
  const hasReceipt = fields.has('media_receipt_json');
  if (names.has('source') && names.has('delivery_status') && (!hasReceipt || names.has('media_receipt_json'))) return;

  db.run('BEGIN TRANSACTION');
  try {
    // Only the absence of a whole legacy field has a historical default.
    // Unknown values in a present field cannot authorize delivery.
    const sourceSelect = hasSource ? "CASE WHEN source COLLATE BINARY = 'cloud' THEN 'cloud' ELSE 'local' END" : "'local'";
    const knownSource = hasSource ? "source COLLATE BINARY IN ('local','cloud')" : '1';
    const received = hasDeliveryStatus ? "delivery_status COLLATE BINARY = 'received'" : '1';
    const deliveryStatusSelect = `CASE WHEN ${knownSource} AND ${received} THEN 'received' ELSE 'candidate' END`;
    db.run(`
      CREATE TABLE daily_reports_v3 (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        report_date TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local', 'cloud')),
        delivery_status TEXT NOT NULL DEFAULT 'received' CHECK (delivery_status IN ('received', 'candidate')),
        markdown TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        published_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        email_notification_id TEXT,
        media_receipt_json TEXT,
        UNIQUE(user_id, report_date, source, content_hash)
      )
    `);
    db.run(`
      INSERT INTO daily_reports_v3
        (id, user_id, report_date, source, delivery_status, markdown, content_hash, published_at, updated_at, email_notification_id, media_receipt_json)
      SELECT id, user_id, report_date, ${sourceSelect}, ${deliveryStatusSelect}, markdown, content_hash, published_at, updated_at,
        email_notification_id, ${hasReceipt ? 'media_receipt_json' : 'NULL'}
      FROM daily_reports
    `);
    db.run('DROP TABLE daily_reports');
    db.run('ALTER TABLE daily_reports_v3 RENAME TO daily_reports');
    db.run('COMMIT');
  } catch (error) {
    try { db.run('ROLLBACK'); } catch {}
    throw error;
  }
}

function rowToAiImport(row: any): AiImportRecord {
  return {
    id: row.id,
    userId: row.user_id,
    sourceType: row.source_type,
    status: row.status,
    inputText: row.input_text,
    draft: JSON.parse(row.draft_json || '{}'),
    expiresAt: row.expires_at,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function initActivityDb(): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal']) assertTestDataFile(DATA_DIR, DB_PATH + suffix);
  assertWritable();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  recoverPersistence(DATA_DIR);
  db = await openStore(DB_PATH);

  db.run(`
    CREATE TABLE IF NOT EXISTS digest_v2_runs (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, report_date TEXT NOT NULL,
      snapshot_json TEXT, manifest_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_digest_v2_runs_user ON digest_v2_runs(user_id, created_at);
    CREATE TABLE IF NOT EXISTS digest_v2_artifacts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, run_id TEXT NOT NULL, report_date TEXT NOT NULL,
      mode TEXT NOT NULL, content_hash TEXT NOT NULL, payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL, UNIQUE(user_id, report_date, mode, content_hash)
    );
    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS completion_records (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      instance_id TEXT,
      completed_at TEXT NOT NULL,
      note TEXT,
      amount_cents INTEGER,
      currency TEXT NOT NULL DEFAULT 'CNY',
      bill_date TEXT,
      reopened_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      completion_id TEXT,
      import_id TEXT,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notification_deliveries (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      instance_id TEXT,
      channel TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      scheduled_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 4,
      next_retry_at TEXT,
      last_error TEXT,
      sent_at TEXT,
      read_at TEXT,
      dedupe_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS daily_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      report_date TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local', 'cloud')),
      delivery_status TEXT NOT NULL DEFAULT 'received' CHECK (delivery_status IN ('received', 'candidate')),
      markdown TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      published_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      email_notification_id TEXT,
      UNIQUE(user_id, report_date, source, content_hash)
    );
    CREATE TABLE IF NOT EXISTS ai_imports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      input_text TEXT,
      draft_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      confirmed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity_audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      action TEXT NOT NULL,
      details TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS email_import_settings (
      user_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      import_token TEXT NOT NULL UNIQUE,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_completions_user_source ON completion_records(user_id, source_type, source_id);
    CREATE INDEX IF NOT EXISTS idx_attachments_user ON attachments(user_id, completion_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_due ON notification_deliveries(status, scheduled_at, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notification_deliveries(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_daily_reports_user_date ON daily_reports(user_id, report_date DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_imports_user ON ai_imports(user_id, created_at);
  `);
  const notificationColumns = new Set(queryAll<{ name: string }>('PRAGMA table_info(notification_deliveries)').map(column => column.name));
  if (!notificationColumns.has('weekly_insights')) db.run('ALTER TABLE notification_deliveries ADD COLUMN weekly_insights TEXT');
  if (!notificationColumns.has('cycle_superseded_at')) db.run('ALTER TABLE notification_deliveries ADD COLUMN cycle_superseded_at TEXT');
  if (!notificationColumns.has('quiet_until')) db.run('ALTER TABLE notification_deliveries ADD COLUMN quiet_until TEXT');
  if (!notificationColumns.has('popup_due_at')) db.run('ALTER TABLE notification_deliveries ADD COLUMN popup_due_at TEXT');
  if (!notificationColumns.has('retry_requested_at')) db.run('ALTER TABLE notification_deliveries ADD COLUMN retry_requested_at TEXT');
  for (const column of ['attempt_log', 'attempt_gate', 'attempt_deadline', 'lease_until', 'attempt_control', 'receipt_archive', 'archived_status']) {
    if (!notificationColumns.has(column)) db.run(`ALTER TABLE notification_deliveries ADD COLUMN ${column} TEXT`);
  }
  db.run(`CREATE INDEX IF NOT EXISTS idx_notification_leases ON notification_deliveries(attempt_gate,lease_until,attempt_deadline)
    WHERE attempt_gate IS NOT NULL`);
  applyEmailClaimSchema(db);
  migrateDailyReportsTable();
  if (!queryAll<{ name: string }>('PRAGMA table_info(daily_reports)').some(column => column.name === 'media_receipt_json')) {
    db.run('ALTER TABLE daily_reports ADD COLUMN media_receipt_json TEXT');
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_daily_reports_user_date_source ON daily_reports(user_id, report_date DESC, source, updated_at DESC)');
  migrateDigestV3Schema(db);
  migrateResearchSchema(db);
  db.run(`INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '4')`);
  // Finish startup recovery in memory, under the same final persist as the schema.
  new NotificationAttempts(queryAll, (sql, params) => {
    db.run(sql, params as (string | number | null)[]);
    return db.getRowsModified();
  }).recover(nowIso(), true);
  persist();
  setCycleEditSink(applyCycleEdit);
  setQuietEditSink(applyBrowserQuietEdit);
}

// Completion commands require exactly one receipt and its audit entry in the
// same transaction as the source update, even when SQLite skips a statement.
function writeCompletion(sql: string, params: unknown[]) {
  if (run(sql, params) !== 1) throw new Error('写入完成记录失败');
}

export function createCompletion(input: {
  userId: string;
  sourceType: ActionSource;
  sourceId: string;
  instanceId?: string | null;
  completedAt?: string;
  note?: string | null;
  amountCents?: number | null;
  currency?: string;
  billDate?: string | null;
}): CompletionRecord {
  const now = nowIso();
  const completedAt = input.completedAt || now;
  if (completedAt.length > 64 || Number.isNaN(Date.parse(completedAt))) throw new Error('完成时间格式不正确');
  const note = input.note?.trim() || null;
  if (note && note.length > 10_000) throw new Error('完成备注不能超过 10000 个字符');
  const amountCents = input.amountCents == null ? null : Math.round(input.amountCents);
  if (amountCents != null && (!Number.isFinite(amountCents) || amountCents < 0)) throw new Error('金额必须是有效的非负数');
  const currency = String(input.currency || 'CNY').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('币种代码必须是 3 位字母');
  const billDate = input.billDate || null;
  if (billDate && !isValidDateOnly(billDate)) {
    throw new Error('账单日期格式不正确');
  }
  const record: CompletionRecord = {
    id: uuidv4(),
    userId: input.userId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    instanceId: input.instanceId || null,
    completedAt,
    note,
    amountCents,
    currency,
    billDate,
    reopenedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  writeCompletion(
    `INSERT INTO completion_records
      (id, user_id, source_type, source_id, instance_id, completed_at, note, amount_cents, currency, bill_date, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [record.id, record.userId, record.sourceType, record.sourceId, record.instanceId, record.completedAt,
      record.note, record.amountCents, record.currency, record.billDate, now, now],
  );
  addAudit(record.userId, 'completion', record.id, 'completed', record.note || undefined);
  return record;
}

export function getCompletion(id: string, userId: string): CompletionRecord | null {
  const row = queryOne<any>('SELECT * FROM completion_records WHERE id = ? AND user_id = ?', [id, userId]);
  return row ? rowToCompletion(row) : null;
}

export function updateCompletion(
  id: string,
  userId: string,
  changes: Partial<Pick<CompletionRecord, 'completedAt' | 'note' | 'amountCents' | 'currency' | 'billDate'>>,
): CompletionRecord | null {
  const current = getCompletion(id, userId);
  if (!current) return null;
  const completedAt = changes.completedAt ?? current.completedAt;
  if (completedAt.length > 64 || Number.isNaN(Date.parse(completedAt))) throw new Error('完成时间格式不正确');
  const note = changes.note === undefined ? current.note : changes.note?.trim() || null;
  if (note && note.length > 10_000) throw new Error('完成备注不能超过 10000 个字符');
  const amountCents = changes.amountCents === undefined
    ? current.amountCents
    : changes.amountCents == null ? null : Math.round(changes.amountCents);
  if (amountCents != null && (!Number.isFinite(amountCents) || amountCents < 0)) throw new Error('金额必须是有效的非负数');
  const currency = changes.currency === undefined
    ? current.currency
    : String(changes.currency || 'CNY').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('币种代码必须是 3 位字母');
  const billDate = changes.billDate === undefined ? current.billDate : changes.billDate || null;
  if (billDate && !isValidDateOnly(billDate)) {
    throw new Error('账单日期格式不正确');
  }
  const now = nowIso();
  writeCompletion(
    'UPDATE completion_records SET completed_at = ?, note = ?, amount_cents = ?, currency = ?, bill_date = ?, updated_at = ? WHERE id = ? AND user_id = ?',
    [completedAt, note, amountCents, currency, billDate, now, id, userId],
  );
  addAudit(userId, 'completion', id, 'updated');
  return getCompletion(id, userId);
}

export function reopenCompletion(id: string, userId: string): CompletionRecord | null {
  const record = getCompletion(id, userId);
  if (!record) return null;
  const now = nowIso();
  writeCompletion('UPDATE completion_records SET reopened_at = ?, updated_at = ? WHERE id = ? AND user_id = ?', [now, now, id, userId]);
  addAudit(userId, 'completion', id, 'reopened');
  return getCompletion(id, userId);
}

export function listCompletions(userId: string, filters: { sourceType?: string; sourceId?: string; date?: string } = {}): CompletionRecord[] {
  const clauses = ['user_id = ?'];
  const params: unknown[] = [userId];
  if (filters.sourceType) { clauses.push('source_type = ?'); params.push(filters.sourceType); }
  if (filters.sourceId) { clauses.push('source_id = ?'); params.push(filters.sourceId); }
  if (filters.date) { clauses.push('substr(completed_at, 1, 10) = ?'); params.push(filters.date); }
  return queryAll<any>(`SELECT * FROM completion_records WHERE ${clauses.join(' AND ')} ORDER BY completed_at DESC`, params).map(rowToCompletion);
}

export function addAttachment(input: Omit<AttachmentRecord, 'id' | 'createdAt'>, id = uuidv4()): AttachmentRecord {
  const existing = queryOne<any>(
    `SELECT * FROM attachments WHERE user_id = ? AND sha256 = ? AND completion_id IS ? AND import_id IS ?`,
    [input.userId, input.sha256, input.completionId, input.importId],
  );
  if (existing) return rowToAttachment(existing);
  const record: AttachmentRecord = { ...input, id, createdAt: nowIso() };
  run(
    `INSERT INTO attachments (id, user_id, completion_id, import_id, original_name, mime_type, size_bytes, sha256, storage_path, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [record.id, record.userId, record.completionId, record.importId, record.originalName, record.mimeType,
      record.sizeBytes, record.sha256, record.storagePath, record.createdAt],
  );
  addAudit(record.userId, 'attachment', record.id, 'uploaded', record.originalName);
  return record;
}

export function isAttachmentIdUsed(id: string): boolean {
  return !!queryOne('SELECT id FROM attachments WHERE id = ?', [id]);
}

export function getAttachment(id: string, userId: string): AttachmentRecord | null {
  const row = queryOne<any>('SELECT * FROM attachments WHERE id = ? AND user_id = ?', [id, userId]);
  return row ? rowToAttachment(row) : null;
}

export function listAttachments(userId: string, completionId?: string, importId?: string): AttachmentRecord[] {
  const clauses = ['user_id = ?'];
  const params: unknown[] = [userId];
  if (completionId) { clauses.push('completion_id = ?'); params.push(completionId); }
  if (importId) { clauses.push('import_id = ?'); params.push(importId); }
  return queryAll<any>(`SELECT * FROM attachments WHERE ${clauses.join(' AND ')} ORDER BY created_at`, params).map(rowToAttachment);
}

export function deleteAttachment(id: string, userId: string): AttachmentRecord | null {
  const record = getAttachment(id, userId);
  if (!record) return null;
  run('DELETE FROM attachments WHERE id = ? AND user_id = ?', [id, userId]);
  addAudit(userId, 'attachment', id, 'deleted', record.originalName);
  return record;
}

export function getUserAttachmentBytes(userId: string): number {
  const row = queryOne<{ total: number }>('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM attachments WHERE user_id = ?', [userId]);
  return Number(row?.total || 0);
}

function weeklyTexts(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 3 || value.some(text => typeof text !== 'string' || text.length > 400)) {
    throw new Error('个人周报洞察快照无效');
  }
  return value;
}

// A legacy row (null) and a published facts-only report ([]) are distinct.
// Keep this snapshot private to the presentation of its owned notification.
export function notificationWeeklyInsights(item: NotificationDelivery): string[] | null {
  const row = queryOne<{ weekly_insights: string | null }>(
    `SELECT weekly_insights FROM notification_deliveries WHERE id=? AND user_id=? AND source_id=?
      AND source_type='activity_report' AND kind='weekly_report' AND channel='in_app'`,
    [item.id, item.userId, item.sourceId]);
  if (!row) return [];
  if (row.weekly_insights === null) return null;
  return weeklyTexts(JSON.parse(row.weekly_insights));
}

// Preserve exactly what the legacy in-app reader could display before
// changing the report. Never alter the delivery state or stored message.
export function preserveWeeklyCards(userId: string, reportId: string, texts: string[]) {
  run(`UPDATE notification_deliveries SET weekly_insights=? WHERE user_id=? AND source_id=?
    AND source_type='activity_report' AND kind='weekly_report' AND channel='in_app'
    AND status='sent' AND weekly_insights IS NULL`,
    [JSON.stringify(weeklyTexts(texts)), userId, reportId], 'ifChanged');
}

// Only for a quiescent pair. A prior reader always projects current report text.
export function inspectWeeklyCards(prior: (userId: string, reportId: string) => string[] | undefined) {
  let divergentCards = 0, unreadableCards = 0;
  const cards = queryAll<{ user_id: string; source_id: string; weekly_insights: string | null }>(
    `SELECT user_id,source_id,weekly_insights FROM notification_deliveries
      WHERE source_type='activity_report' AND kind='weekly_report' AND channel='in_app'`);
  for (const card of cards) {
    const current = prior(card.user_id, card.source_id);
    // A removed report has no readable card on either version.
    if (!current || card.weekly_insights === null) continue;
    try {
      const frozen = weeklyTexts(JSON.parse(card.weekly_insights));
      if (JSON.stringify(frozen) !== JSON.stringify(current)) divergentCards++;
    } catch { unreadableCards++; }
  }
  return { divergentCards, unreadableCards };
}

// Holds are not claimable. Keep their scheduled occurrences current so a
// deliberate resume still sees edits made while the notification was paused.
const onHold = "(status='suppressed' AND attempt_gate IN ('paused','paused_uncertain'))";

// Runs synchronously in the same persistence transaction as the cycle edit.
function applyCycleEdit(edit: CycleEdit) {
  const change = (sql: string, params: unknown[]) => {
    if (run(sql, params) !== 1) throw new Error('同步周期通知失败');
  };
  const rows = queryAll<any>(
    `SELECT * FROM notification_deliveries
     WHERE user_id=? AND source_type='reminder' AND source_id=? AND instance_id=?
       AND channel IN ('email','in_app','browser') AND sent_at IS NULL AND read_at IS NULL
       AND (${readyForClaim} OR ${onHold} OR (status='suppressed' AND cycle_superseded_at IS NOT NULL AND attempts=0))`,
    [edit.userId, edit.taskId, edit.cycleId],
  );
  const now = nowIso();
  for (const row of rows) {
    const matches = (notice: CycleEdit['before'][number]) =>
      notice.kind === row.kind && notice.dedupePrefix + ':' + row.channel === row.dedupe_key;
    const before = edit.before.find(matches);
    const after = edit.after.find(matches);
    const status = projectedStatus(row);
    const held = row.attempt_gate === 'paused' || row.attempt_gate === 'paused_uncertain';
    const missing = held && heldOccurrenceMissing(row);
    if (!after) {
      if (held && before && !missing) {
        // Never set cycle_superseded_at here. Older workers treat that flag as
        // permission to revive an edit cancellation, overriding an owner's hold.
        change(`UPDATE notification_deliveries SET attempt_control=?,updated_at=? WHERE id=? AND user_id=? AND ${onHold}`,
          [changeHeldOccurrence(row, true), now, row.id, edit.userId]);
      }
      if (!before || status === 'suppressed') continue;
      // Only a proven, unattempted edit cancellation may be resumed on a later edit.
      const reversible = status === 'pending' && row.attempts === 0 && !row.last_error;
      change(`UPDATE notification_deliveries SET status='suppressed',cycle_superseded_at=?,quiet_until=NULL,
           attempt_gate=CASE WHEN attempt_gate='uncertain' THEN 'review' ELSE NULL END,
           last_error=COALESCE(last_error, '周期提醒已改期'),updated_at=? WHERE id=? AND user_id=?`,
        [reversible ? now : null, now, row.id, edit.userId]);
      continue;
    }
    const resume = status === 'suppressed' && !held;
    if (resume && !edit.enabled) continue;
    // Reopening can follow edits made while the task was completed.
    const moved = resume || row.scheduled_at !== after.scheduledAt || before?.scheduledAt !== after.scheduledAt;
    if (!after.scheduledAt) throw new Error('周期提醒时刻无效');
    // An unchanged clock and text do not prove the occurrence stayed active.
    // Restore the option to resume without lifting the owner's hold.
    if (!missing && !moved && row.title === after.title && row.body === after.body) continue;
    // A task edit never changes a transport deadline or its attempt history.
    change(`UPDATE notification_deliveries SET status=?,scheduled_at=?,title=?,body=?,
         cycle_superseded_at=NULL,quiet_until=?,popup_due_at=?,last_error=?,attempt_control=?,updated_at=? WHERE id=? AND user_id=?`,
      [resume ? 'pending' : row.status, moved ? after.scheduledAt : row.scheduled_at, after.title, after.body,
        moved ? null : row.quiet_until, moved ? null : row.popup_due_at,
        resume ? null : row.last_error, held ? changeHeldOccurrence(row, false) : row.attempt_control,
        now, row.id, edit.userId]);
  }
}

function notificationInstant(value: string) {
  const time = Date.parse(value);
  if (!Number.isFinite(time) || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) throw new Error('通知时间无效');
  return new Date(time).toISOString();
}

// A worker can sleep through a shortened or disabled quiet window. Apply its
// change at the write, including pending future occurrences, without a scan.
function applyBrowserQuietEdit(preference: DbReminder, at: string) {
  const rows = queryAll<{
    id: string; scheduled_at: string; popup_due_at: string | null; quiet_until: string | null;
  }>(`SELECT id,scheduled_at,popup_due_at,quiet_until FROM notification_deliveries
       WHERE user_id=? AND channel='browser' AND sent_at IS NULL AND read_at IS NULL
         AND (${readyForClaim} OR ${onHold}) AND attempts < max_attempts`, [preference.user_id]);
  const now = Date.parse(at);
  for (const row of rows) {
    const scheduled = Date.parse(row.scheduled_at);
    if (!Number.isFinite(scheduled)) continue;
    const from = new Date(Math.max(now, scheduled)).toISOString();
    const end = quietDeadline(preference, from);
    const until = end && end > from ? end : null;
    let popup = row.popup_due_at;
    const eligible = Date.parse(popup ?? row.scheduled_at) >= now - popupLifetime;
    if (eligible && until) popup = until;
    else if (popup && popup === row.quiet_until && Date.parse(popup) > now) {
      popup = scheduled > now ? null : at;
    }
    if (until === row.quiet_until && popup === row.popup_due_at) continue;
    run(`UPDATE notification_deliveries SET quiet_until=?,popup_due_at=?,updated_at=?
         WHERE id=? AND user_id=?`, [until, popup, at, row.id, preference.user_id]);
  }
}

export function enqueueNotificationDetailed(input: {
  userId: string;
  sourceType: string;
  sourceId: string;
  instanceId?: string | null;
  channel: NotificationChannel;
  kind: string;
  title: string;
  body: string;
  scheduledAt: string;
  dedupeKey: string;
  maxAttempts?: number;
  weeklyInsights?: string[];
  quietUntil?: string;
}): EnqueueNotificationResult {
  if (process.env.DIGEST_SHADOW_ONLY === 'true' && input.channel === 'email') throw new Error('SHADOW_ONLY_EMAIL_DISABLED');
  const existing = queryOne<any>('SELECT * FROM notification_deliveries WHERE dedupe_key = ?', [input.dedupeKey]);
  if (existing) {
    const prior = rowToNotification(existing);
    // The key can predate this version. It never grants access to a different delivery.
    if (prior.userId !== input.userId || prior.channel !== input.channel || prior.kind !== input.kind ||
        prior.sourceType !== input.sourceType || prior.sourceId !== input.sourceId ||
        prior.instanceId !== (input.instanceId || null)) throw new Error('通知去重记录冲突，请核对原投递');
    return { notification: prior, created: false };
  }
  const now = nowIso();
  const id = uuidv4();
  const maxAttempts = Math.min(Math.max(Math.trunc(input.maxAttempts ?? 4), 1), 10);
  const scheduled = notificationInstant(input.scheduledAt);
  const until = input.quietUntil ? notificationInstant(input.quietUntil) : null;
  if (until && until < scheduled) throw new Error('静默结束不能早于通知时间');
  run(
    `INSERT INTO notification_deliveries
      (id, user_id, source_type, source_id, instance_id, channel, kind, title, body, scheduled_at, status, attempts, max_attempts, dedupe_key, created_at, updated_at, weekly_insights, quiet_until, popup_due_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.userId, input.sourceType, input.sourceId, input.instanceId || null, input.channel, input.kind,
      input.title, input.body, scheduled, maxAttempts, input.dedupeKey, now, now,
      input.kind === 'weekly_report' && input.sourceType === 'activity_report' && input.weeklyInsights
        ? JSON.stringify(weeklyTexts(input.weeklyInsights)) : null,
      until, input.channel === 'browser' && Date.parse(scheduled) >= Date.parse(now) - popupLifetime ? until : null],
  );
  return { notification: getNotification(id)!, created: true };
}

export function enqueueNotification(input: {
  userId: string;
  sourceType: string;
  sourceId: string;
  instanceId?: string | null;
  channel: NotificationChannel;
  kind: string;
  title: string;
  body: string;
  scheduledAt: string;
  dedupeKey: string;
}): NotificationDelivery {
  return enqueueNotificationDetailed(input).notification;
}

export function manualDigestByOperation(userId: string, operationId: string): NotificationDelivery | null {
  // Account restore can remap both delivery ID and dedupe key. A matching
  // archived operation still prevents re-running an earlier command.
  const row = queryOne(`SELECT * FROM notification_deliveries
    WHERE user_id=? AND source_type='manual_digest' AND source_id=? AND channel='email' AND kind='manual_daily_digest'
    ORDER BY CASE WHEN attempt_gate='imported' THEN 1 ELSE 0 END, created_at, id LIMIT 1`, [userId, operationId]);
  return row ? rowToNotification(row) : null;
}

export function getNotification(id: string, userId?: string): NotificationDelivery | null {
  const row = userId !== undefined
    ? queryOne<any>('SELECT * FROM notification_deliveries WHERE id = ? AND user_id = ?', [id, userId])
    : queryOne<any>('SELECT * FROM notification_deliveries WHERE id = ?', [id]);
  return row ? rowToNotification(row) : null;
}

function latestDailyReportRows(
  userId: string,
  status?: DailyReportDeliveryStatus,
  reportDate?: string,
): any[] {
  const clauses = ['report.user_id COLLATE BINARY = ?'];
  const params: unknown[] = [userId];
  if (reportDate !== undefined) {
    clauses.push('report.report_date = ?');
    params.push(reportDate);
  }
  if (status !== undefined) {
    clauses.push('report.delivery_status COLLATE BINARY = ?');
    if (status === 'received') clauses.push("report.source COLLATE BINARY IN ('local','cloud')");
    params.push(status);
  }
  const newerClauses = [
    'newer.user_id COLLATE BINARY = report.user_id',
    'newer.report_date = report.report_date',
    'newer.source COLLATE BINARY = report.source',
    '(newer.updated_at > report.updated_at OR (newer.updated_at = report.updated_at AND newer.rowid > report.rowid))',
  ];
  if (status !== undefined) newerClauses.push('newer.delivery_status COLLATE BINARY = ?');
  const newerParams = status === undefined ? [] : [status];
  return queryAll<any>(
    `SELECT report.* FROM daily_reports report
     WHERE ${clauses.join(' AND ')}
       AND NOT EXISTS (
         SELECT 1 FROM daily_reports newer
         WHERE ${newerClauses.join(' AND ')}
       )
     ORDER BY report.report_date DESC, report.updated_at DESC, report.source ASC, report.id DESC`,
    [...params, ...newerParams],
  );
}

export function getDailyReport(userId: string, reportDate: string, source?: DailyReportSource): DailyReportRecord | null {
  const rows = latestDailyReportRows(userId, 'received', reportDate)
    .filter(row => source === undefined || row.source === source);
  return rows[0] ? rowToDailyReport(rows[0]) : null;
}

export function getLatestDailyReportCandidate(userId: string, reportDate: string, source: DailyReportSource): DailyReportRecord | null {
  const rows = latestDailyReportRows(userId, undefined, reportDate).filter(row => row.source === source);
  return rows[0] ? rowToDailyReport(rows[0]) : null;
}

export function getDailyReportBySourceAndStatus(
  userId: string,
  reportDate: string,
  source: DailyReportSource,
  status: DailyReportDeliveryStatus,
): DailyReportRecord | null {
  const rows = latestDailyReportRows(userId, status, reportDate).filter(row => row.source === source);
  return rows[0] ? rowToDailyReport(rows[0]) : null;
}

export function getDailyReportCandidate(userId: string, reportDate: string, source: DailyReportSource, contentHash: string): DailyReportRecord | null {
  const row = queryOne<any>(
    'SELECT * FROM daily_reports WHERE user_id COLLATE BINARY = ? AND report_date = ? AND source COLLATE BINARY = ? AND content_hash COLLATE BINARY = ?',
    [userId, reportDate, source, contentHash],
  );
  return row ? rowToDailyReport(row) : null;
}

export function editionReservation(userId: string, key: string) {
  const row = queryOne<any>('SELECT * FROM notification_deliveries WHERE user_id COLLATE BINARY = ? AND dedupe_key COLLATE BINARY = ?', [userId, key]);
  return row ? rowToNotification(row) : null;
}

export function receivedCloudEditions(userId: string, date: string) {
  return queryAll<any>(`SELECT * FROM daily_reports WHERE user_id COLLATE BINARY = ? AND report_date = ?
    AND source COLLATE BINARY = 'cloud' AND delivery_status COLLATE BINARY = 'received' ORDER BY updated_at DESC, rowid DESC`,
    [userId, date]).map(rowToDailyReport);
}

export function listDailyReportsForDate(userId: string, reportDate: string): DailyReportRecord[] {
  return latestDailyReportRows(userId, undefined, reportDate).map(rowToDailyReport);
}

export function hasReceivedReportSnapshot(userId: string, date: string, source: DailyReportSource, body: string): boolean {
  if (source !== 'local' && source !== 'cloud') return false;
  return !!queryOne(`SELECT id FROM daily_reports
    WHERE user_id COLLATE BINARY=? AND report_date=? AND source COLLATE BINARY=?
      AND delivery_status COLLATE BINARY='received' AND markdown COLLATE BINARY=? LIMIT 1`,
  [userId, date, source, body]);
}

export function getDailyReportById(id: string, userId?: string): DailyReportRecord | null {
  const row = userId !== undefined
    ? queryOne<any>('SELECT * FROM daily_reports WHERE id COLLATE BINARY = ? AND user_id COLLATE BINARY = ?', [id, userId])
    : queryOne<any>('SELECT * FROM daily_reports WHERE id = ?', [id]);
  return row ? rowToDailyReport(row) : null;
}

export function listDailyReports(userId: string, limit = 100): DailyReportRecord[] {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 100, 1), 500);
  return latestDailyReportRows(userId, 'received').slice(0, safeLimit).map(rowToDailyReport);
}

export function listDailyReportCandidates(userId: string, limit = 100): DailyReportRecord[] {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 100, 1), 500);
  return latestDailyReportRows(userId).slice(0, safeLimit).map(rowToDailyReport);
}

export function listAllDailyReports(userId: string): DailyReportRecord[] {
  return queryAll<any>(
    'SELECT * FROM daily_reports WHERE user_id = ? ORDER BY report_date ASC, published_at ASC, id ASC',
    [userId],
  ).map(rowToDailyReport);
}

export function listDailyReportStatistics(userId: string): Array<{id:string;reportDate:string;source:string;deliveryStatus:string}> {
  return queryAll<any>('SELECT id,report_date,source,delivery_status FROM daily_reports WHERE user_id=? ORDER BY updated_at DESC,id DESC',[userId]).map(r=>({id:r.id,reportDate:r.report_date,source:r.source,deliveryStatus:r.delivery_status}));
}

export function listDailyReportsPage(
  userId: string,
  limit = 100,
  offset = 0,
  view: 'received' | 'candidates' = 'received',
): { reports: DailyReportRecord[]; total: number } {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 100, 1), 500);
  const safeOffset = Math.max(Math.trunc(offset) || 0, 0);
  const rows = latestDailyReportRows(userId, view === 'received' ? 'received' : 'candidate');
  return {
    reports: rows.slice(safeOffset, safeOffset + safeLimit).map(rowToDailyReport),
    total: rows.length,
  };
}

export function searchDailyReports(userId: string, query: string, limit = 100): DailyReportRecord[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 100, 1), 100);
  return latestDailyReportRows(userId, 'received')
    .filter(row => `${row.report_date}\n${row.markdown}`.toLocaleLowerCase().includes(normalizedQuery))
    .slice(0, safeLimit)
    .map(rowToDailyReport);
}

export function createDailyReport(input: {
  mediaReceipt?: DailyReportMediaReceipt;
  userId: string;
  reportDate: string;
  source?: DailyReportSource;
  deliveryStatus?: DailyReportDeliveryStatus;
  markdown: string;
  contentHash: string;
  publishedAt?: string;
}): DailyReportRecord {
  const now = input.publishedAt || nowIso();
  const id = uuidv4();
  run(
    `INSERT INTO daily_reports
      (id, user_id, report_date, source, delivery_status, markdown, content_hash, published_at, updated_at, email_notification_id, media_receipt_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [id, input.userId, input.reportDate, input.source || 'local', input.deliveryStatus || 'received', input.markdown, input.contentHash, now, now, input.mediaReceipt ? JSON.stringify(parseMediaReceipt(input.mediaReceipt)) : null],
  );
  return getDailyReportById(id, input.userId)!;
}

export function promoteDailyReportCandidate(id: string, userId: string, updatedAt = nowIso()): DailyReportRecord | null {
  const changed = run(
    "UPDATE daily_reports SET delivery_status = 'received', updated_at = ? WHERE id COLLATE BINARY = ? AND user_id COLLATE BINARY = ? AND delivery_status COLLATE BINARY = 'candidate'",
    [updatedAt, id, userId],
  );
  if (!changed) return getDailyReportById(id, userId);
  return getDailyReportById(id, userId);
}

export function updateDailyReport(id: string, userId: string, markdown: string, contentHash: string, updatedAt = nowIso()): DailyReportRecord | null {
  const changed = run(
    'UPDATE daily_reports SET markdown = ?, content_hash = ?, updated_at = ?, email_notification_id = NULL, media_receipt_json = NULL WHERE id = ? AND user_id = ?',
    [markdown, contentHash, updatedAt, id, userId],
  );
  if (!changed) return null;
  return getDailyReportById(id, userId);
}

export function attachDailyReportNotification(id: string, userId: string, notificationId: string): DailyReportRecord | null {
  const changed = run(
    'UPDATE daily_reports SET email_notification_id = ? WHERE id = ? AND user_id = ?',
    [notificationId, id, userId],
  );
  if (!changed) return null;
  return getDailyReportById(id, userId);
}

type ReceiptAnchor = { id: string; created_at: string };

// Standard delivery IDs use the primary key. An imported ID can be arbitrary
// text or too long for a URL. For those rows only, locate the anchor by its
// rank from the oldest visible record, then verify its identity before paging.
function receiptAnchorKey(row: ReceiptAnchor, userId: string) {
  return createHash('sha256').update(JSON.stringify([userId, row.id, row.created_at])).digest('hex');
}

function receiptCursor(row: ReceiptAnchor, visible: string, userId: string): string {
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id)) return row.id;
  const older = queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM notification_deliveries WHERE ${visible} AND (created_at,id)<(?,?)`,
    [userId, row.created_at, row.id])!;
  return `~${older.total}.${receiptAnchorKey(row, userId)}`;
}

function receiptAnchor(visible: string, userId: string, before: string) {
  const select = `SELECT id,created_at FROM notification_deliveries WHERE ${visible}`;
  if (!before.startsWith('~')) return queryOne<ReceiptAnchor>(select + ' AND id=?', [userId, before]);
  const parts = /^~(\d{1,15})\.([0-9a-f]{64})$/.exec(before);
  if (!parts) return;
  const row = queryOne<ReceiptAnchor>(select + ' ORDER BY created_at, id LIMIT 1 OFFSET ?', [userId, Number(parts[1])]);
  return row && receiptAnchorKey(row, userId) === parts[2] ? row : undefined;
}

// Fetch one bounded page without loading bodies into the client or doing a
// separate detail lookup for each row. Resolve the cursor under the same owner
// and role, even if the previous page's last item has since been reviewed.
export function listNotificationReceipts(userId: string, includeSystemEvents: boolean, attention: boolean, before?: string): ReceiptPage | null {
  const pageSize = 10;
  const visible = `user_id=? AND channel IN ('email','in_app','browser')${includeSystemEvents ? '' : " AND source_type <> 'system_event'"}`;
  const params: string[] = [userId];
  let where = visible;
  if (before) {
    const cursor = receiptAnchor(visible, userId, before);
    if (!cursor) return null;
    where += ' AND (created_at,id)<(?,?)';
    params.push(cursor.created_at, cursor.id);
  }
  if (attention) where += " AND attempt_gate IN ('paused','paused_uncertain','uncertain','review')";
  const rows = queryAll<NotificationAttemptRow & { title: string }>(
    `SELECT * FROM notification_deliveries WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
    [...params, pageSize + 1]);
  const now = nowIso();
  const items = rows.slice(0, pageSize).map(row => ({
    title: row.title, scheduledAt: row.scheduled_at, receipt: projectReceipt(row, now),
  }));
  return { items, nextBefore: rows.length > pageSize ? receiptCursor(rows[pageSize - 1], visible, userId) : null };
}

export function listNotifications(userId: string, filters: { status?: string; channel?: string; sourceType?:string; sourceId?:string; unreadOnly?: boolean; limit?: number; includeSystemEvents?: boolean } = {}): NotificationDelivery[] {
  const clauses = ['user_id = ?'];
  const params: unknown[] = [userId];
  if (filters.includeSystemEvents === false) clauses.push("source_type <> 'system_event'");
  if (filters.status) { clauses.push(`(${statusProjection}) = ?`); params.push(filters.status); }
  if (filters.channel) { clauses.push('channel = ?'); params.push(filters.channel); }
  if(filters.sourceType){clauses.push('source_type = ?');params.push(filters.sourceType);}
  if(filters.sourceId){clauses.push('source_id = ?');params.push(filters.sourceId);}
  if (filters.unreadOnly) clauses.push(`read_at IS NULL AND (${statusProjection}) = 'sent'`);
  const limit = Math.min(Math.max(Number(filters.limit || 100), 1), 500);
  params.push(limit);
  return queryAll<any>(`SELECT * FROM notification_deliveries WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT ?`, params).map(rowToNotification);
}

// Legacy timestamps may use +hhmm. SQLite needs +hh:mm. Keep the original text intact.
function notificationDay(column: 'scheduled_at' | 'next_retry_at' | 'COALESCE(popup_due_at, scheduled_at)') {
  return `COALESCE(julianday(${column}), CASE WHEN substr(${column},-5) GLOB '[-+][0-9][0-9][0-9][0-9]'
    THEN julianday(substr(${column},1,length(${column})-2) || ':' || substr(${column},-2)) END)`;
}

// Quiet hours postpone display. Waking a worker late must never renew an expired window.
const popupDue = notificationDay('COALESCE(popup_due_at, scheduled_at)');

export function listBrowserPopups(userId: string, now = new Date(), visible?: (item: NotificationDelivery) => boolean): NotificationDelivery[] {
  const earliest = new Date(now.getTime() - popupLifetime).toISOString();
  const result: NotificationDelivery[] = [];
  const batch = visible ? 16 : 3;
  for (let offset = 0; ; offset += batch) {
    const rows = queryAll<any>(
      `SELECT * FROM notification_deliveries
       WHERE user_id = ? AND channel = 'browser' AND read_at IS NULL
         AND ((status = 'sent' AND attempt_gate IS NULL) OR
              (status='suppressed' AND attempt_gate='browser_held' AND lease_until<=?))
         AND ${popupDue} BETWEEN julianday(?) AND julianday(?)
       ORDER BY ${popupDue} DESC, rowid DESC LIMIT ? OFFSET ?`,
      [userId, now.toISOString(), earliest, now.toISOString(), batch, offset],
    );
    for (const row of rows) {
      const item = rowToNotification(row);
      if (!visible || visible(item)) result.push(item);
      if (result.length === 3) return result;
    }
    if (rows.length < batch) return result;
  }
}

export function observeInAppCard(userId: string, item: InAppObservation) {
  const row = queryOne<Parameters<typeof recordInAppEvents>[0]>(
    "SELECT * FROM notification_deliveries WHERE user_id=? AND id=? AND channel='in_app'", [userId, item.id]);
  return !!row && recordInAppEvents(row, item.events, nowIso(), (sql, params) => run(sql, params, 'ifChanged'));
}

export function observeBrowserNotification(
  id: string, userId: string, event: BrowserEvent,
  visible: (userId: string, at: Date) => NotificationDelivery[],
) {
  const now = new Date();
  if (event.event === 'received' && (notificationReceipt(id, userId)?.revision !== event.revision ||
      !visible(userId, now).some(item => item.id === id))) return null;
  const row = queryOne<Parameters<typeof recordBrowserEvent>[0]>(
    "SELECT * FROM notification_deliveries WHERE user_id=? AND id=? AND channel='browser'", [userId, id]);
  return row ? recordBrowserEvent(row, event, now.toISOString(), (sql, values) => run(sql, values, 'ifChanged')) : null;
}

// Old rows may use explicit offsets. Compare instants without rewriting the stored occurrence.
const transportDue = `${readyForClaim} AND sent_at IS NULL AND attempts < max_attempts AND attempts < ${maxNotificationAttempts}
  AND ${notificationDay('scheduled_at')} <= julianday(?)
  AND (next_retry_at IS NULL OR ${notificationDay('next_retry_at')} <= julianday(?))`;
const dueNotification = `${transportDue} AND (quiet_until IS NULL OR julianday(quiet_until) <= julianday(?))`;

// Only workers call this before scanning. A changed quiet window must not replace
// a provider retry floor or occupy the batch ahead of other accounts.
export function refreshQuietHolds(at: string, adjust: (userId: string, at: string) => string | null, foreground = false) {
  recoverNotificationLeases(at);
  const held = `${transportDue} AND julianday(quiet_until) > julianday(?)
    AND channel IN (${foreground ? "'in_app','browser'" : "'in_app','browser','email'"})`;
  const accounts = queryAll<{ user_id: string }>(
    `SELECT DISTINCT user_id FROM notification_deliveries WHERE ${held}`, [at, at, at]);
  for (const { user_id } of accounts) {
    const end = adjust(user_id, at);
    // Invalid quiet settings are handled per row by the claim policy.
    const until = end && end > at ? end : null;
    run(`UPDATE notification_deliveries SET quiet_until=?, updated_at=?,
          popup_due_at=CASE WHEN popup_due_at=quiet_until THEN ? ELSE popup_due_at END
        WHERE user_id=? AND ${held} AND quiet_until IS NOT ?`, [until, at, until, user_id, at, at, at, until], 'ifChanged');
  }
}

export function listDueNotifications(now = nowIso(), channel?: NotificationChannel): NotificationDelivery[] {
  // A separate device queue owns push. Filter before LIMIT so it cannot block a shared worker.
  return queryAll<any>(
    `SELECT * FROM notification_deliveries WHERE ${dueNotification}
      AND ${channel ? 'channel = ?' : "channel IN ('email','in_app','browser')"}
      ORDER BY ${notificationDay('scheduled_at')} ASC, rowid ASC LIMIT 100`,
    channel ? [now, now, now, channel] : [now, now, now],
  ).map(rowToNotification);
}

// A batched scan may have awaited a different delivery. Recheck before even
// suppressing or deferring a row. From here to claim the sole writer stays synchronous.
export function isCurrentDueNotification(item: NotificationDelivery, now = nowIso()): boolean {
  const row = queryOne(`SELECT * FROM notification_deliveries WHERE id=? AND user_id=? AND ${dueNotification}`,
    [item.id, item.userId, now, now, now]);
  return !!row && isDeepStrictEqual(rowToNotification(row), item);
}

export type CycleRevision = Pick<NotificationDelivery, 'scheduledAt' | 'title' | 'body'>;

export function leaseNotification(id: string, userId: string, now = nowIso(), revision?: CycleRevision, direct = false) {
  const updated = revision && { ...revision, scheduledAt: notificationInstant(revision.scheduledAt) };
  return deliveryAttempts.claim(id, userId, notificationInstant(now), dueNotification, updated, direct);
}

export function controlNotification(id: string, userId: string, command: unknown) {
  if (!deliveryAttempts.control(id, userId, command, nowIso())) return null;
  return deliveryAttempts.receipt(id, userId);
}

export function notificationReceipt(id: string, userId: string) {
  return deliveryAttempts.receipt(id, userId);
}

export function startNotificationSubmission(lease: NotificationLease, fingerprint: string) {
  return deliveryAttempts.begin(lease, fingerprint, nowIso());
}

export function finishNotification(
  lease: NotificationLease, result: Parameters<NotificationAttempts['finish']>[1], reason?: string,
) {
  return deliveryAttempts.finish(lease, result, nowIso(), reason);
}

// An SMTP reply can outlive a failed local write. Keep only the opaque
// lease and observation time while this process is alive. After a crash the
// durable "submitting" record follows the separate bounded unknown policy.
const pendingAcknowledgements = new Map<string, { lease: NotificationLease; at: string }>();

function persistAcknowledgement(lease: NotificationLease, at: string) {
  const recorded = deliveryAttempts.finish(lease, 'accepted', at);
  pendingAcknowledgements.delete(lease.attemptId);
  return recorded;
}

export function recordSmtpAcceptance(lease: NotificationLease) {
  const at = nowIso();
  pendingAcknowledgements.set(lease.attemptId, { lease, at });
  try { return persistAcknowledgement(lease, at); }
  catch {
    // The persistence layer restores an aborted write and fences a commit
    // of uncertain durability. This is a CAS on the same lease, never a send.
    return persistAcknowledgement(lease, at);
  }
}

export function recoverNotificationLeases(at = nowIso()) {
  for (const proof of pendingAcknowledgements.values()) persistAcknowledgement(proof.lease, proof.at);
  deliveryAttempts.recover(notificationInstant(at));
}

// Synchronous compatibility for callers that never cross a transport boundary.
// Queue consumers must keep the exact lease, including the in-app transaction.
export function claimNotification(id: string, now = nowIso(), revision?: CycleRevision): boolean {
  const item = getNotification(id);
  return !!item && !!leaseNotification(id, item.userId, now, revision, true);
}

export function markNotificationSent(id: string): void {
  const lease = deliveryAttempts.directClaim(id);
  if (lease) { finishNotification(lease, 'accepted'); return; }
  const now = nowIso();
  run(`UPDATE notification_deliveries SET status='sent',sent_at=?,next_retry_at=NULL,quiet_until=NULL,last_error=NULL,updated_at=?
       WHERE id=? AND channel IN ('browser','in_app') AND status='pending' AND attempt_gate IS NULL AND sent_at IS NULL`, [now, now, id], 'ifChanged');
}

export function deferNotification(id: string, until: string, reason: 'retry' | 'schedule' | 'quiet' = 'retry', at = nowIso()) {
  // A postponed business occurrence, a quiet window and a transport retry are independent.
  const deadline = notificationInstant(until);
  if (reason === 'quiet') {
    // Only a still-current popup can be postponed. A stale reminder stays in the inbox.
    const earliest = new Date(Date.parse(at) - popupLifetime).toISOString();
    run(`UPDATE notification_deliveries SET quiet_until=?,updated_at=?,
           popup_due_at=CASE WHEN channel='browser' AND ${popupDue} BETWEEN julianday(?) AND julianday(?)
             THEN ? ELSE popup_due_at END
         WHERE id=? AND ${readyForClaim} AND sent_at IS NULL`,
      [deadline, at, earliest, at, deadline, id], 'ifChanged');
    return;
  }
  const change = reason === 'schedule' ? 'scheduled_at=?,popup_due_at=NULL,quiet_until=NULL' : 'next_retry_at=?';
  run(`UPDATE notification_deliveries SET ${change},updated_at=?
       WHERE id=? AND ${readyForClaim} AND sent_at IS NULL`, [deadline, at, id], 'ifChanged');
}

export function suppressNotification(id: string, reason = '渠道已关闭、对象已失效或事件无需展示'): void {
  run(`UPDATE notification_deliveries SET status='suppressed',cycle_superseded_at=NULL,quiet_until=NULL,
         attempt_gate=CASE WHEN attempt_gate='uncertain' THEN 'review' ELSE NULL END,
         next_retry_at=NULL, last_error=?,updated_at=?
       WHERE id=? AND ${readyForClaim} AND sent_at IS NULL`, [reason, nowIso(), id], 'ifChanged');
}

export function markNotificationFailed(id: string, error: string): void {
  const lease = deliveryAttempts.directClaim(id);
  if (lease) finishNotification(lease, 'not_submitted', error);
}

export function markNotificationRead(id: string, userId: string): NotificationDelivery | null {
  const item = getNotification(id, userId);
  if (!item || item.status !== 'sent') return null;
  if (item.readAt) return item;
  const now = nowIso();
  run(`UPDATE notification_deliveries SET read_at=?, updated_at=?,
      status=CASE WHEN attempt_gate='browser_held' THEN 'sent' ELSE status END,
      lease_until=CASE WHEN attempt_gate='browser_held' THEN NULL ELSE lease_until END,
      attempt_gate=CASE WHEN attempt_gate='browser_held' THEN NULL ELSE attempt_gate END
    WHERE id=? AND user_id=? AND (${statusProjection})='sent' AND read_at IS NULL`,
    [now, now, id, userId], 'ifChanged');
  return getNotification(id, userId);
}

export function isConfirmedReportRetry(id: string, userId: string): boolean {
  return !!queryOne(`SELECT id FROM notification_deliveries WHERE id=? AND user_id=?
    AND source_type='daily_report' AND kind='daily_report' AND channel='email'
    AND ((status='suppressed' AND attempt_gate IN ('requested','claimed')) OR (status='pending' AND attempt_gate IS NULL))
    AND retry_requested_at IS NOT NULL AND sent_at IS NULL`, [id, userId]);
}

export function retryNotification(id: string, userId: string, reportConfirmed = false): NotificationDelivery | null {
  if (!deliveryAttempts.request(id, userId, nowIso(), reportConfirmed)) return null;
  return getNotification(id, userId);
}

export function createAiImport(input: {
  userId: string;
  sourceType: 'text' | 'image' | 'email';
  inputText?: string | null;
  draft: Record<string, unknown>;
  expiresAt?: string;
}): AiImportRecord {
  const now = nowIso();
  const id = uuidv4();
  const expiresAt = input.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  run(
    `INSERT INTO ai_imports (id, user_id, source_type, status, input_text, draft_json, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
    [id, input.userId, input.sourceType, input.inputText || null, JSON.stringify(input.draft), expiresAt, now, now],
  );
  return getAiImport(id, input.userId)!;
}

export function getAiImport(id: string, userId: string): AiImportRecord | null {
  const row = queryOne<any>('SELECT * FROM ai_imports WHERE id = ? AND user_id = ?', [id, userId]);
  return row ? rowToAiImport(row) : null;
}

export function listAiImports(userId: string, status = 'draft'): AiImportRecord[] {
  return queryAll<any>('SELECT * FROM ai_imports WHERE user_id = ? AND status = ? ORDER BY created_at DESC LIMIT 50', [userId, status]).map(rowToAiImport);
}

export function confirmAiImport(id: string, userId: string, draft: Record<string, unknown>): AiImportRecord | null {
  const current = getAiImport(id, userId);
  if (!current || current.status !== 'draft' || current.expiresAt < nowIso()) return null;
  const now = nowIso();
  run(`UPDATE ai_imports SET status = 'confirmed', draft_json = ?, confirmed_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`, [JSON.stringify(draft), now, now, id, userId]);
  return getAiImport(id, userId);
}

export function deleteAiImport(id: string, userId: string): boolean {
  return run(`UPDATE ai_imports SET status = 'deleted', input_text = NULL, updated_at = ? WHERE id = ? AND user_id = ?`, [nowIso(), id, userId]) > 0;
}

export function expireAiImports(): number {
  return run(`UPDATE ai_imports SET status = 'expired', input_text = NULL, updated_at = ? WHERE status = 'draft' AND expires_at < ?`, [nowIso(), nowIso()], 'ifChanged');
}

export function getEmailImportSetting(userId: string): { enabled: boolean; importToken: string } {
  let row = queryOne<any>('SELECT * FROM email_import_settings WHERE user_id = ?', [userId]);
  if (!row) {
    run('INSERT INTO email_import_settings (user_id, enabled, import_token, updated_at) VALUES (?, 0, ?, ?)', [userId, uuidv4().replace(/-/g, ''), nowIso()]);
    row = queryOne<any>('SELECT * FROM email_import_settings WHERE user_id = ?', [userId]);
  }
  return { enabled: row.enabled === 1, importToken: row.import_token };
}

export function updateEmailImportSetting(userId: string, enabled: boolean, regenerate = false): { enabled: boolean; importToken: string } {
  const current = getEmailImportSetting(userId);
  const token = regenerate ? uuidv4().replace(/-/g, '') : current.importToken;
  run('UPDATE email_import_settings SET enabled = ?, import_token = ?, updated_at = ? WHERE user_id = ?', [enabled ? 1 : 0, token, nowIso(), userId]);
  return { enabled, importToken: token };
}

export function findUserByImportToken(token: string): string | null {
  const row = queryOne<{ user_id: string }>('SELECT user_id FROM email_import_settings WHERE enabled = 1 AND import_token = ?', [token]);
  return row?.user_id || null;
}

export function isEmailProcessed(messageId: string, userId: string): boolean {
  return !!queryOne('SELECT 1 FROM processed_emails WHERE message_id = ? AND user_id = ?', [messageId, userId]);
}

export function markEmailProcessed(messageId: string, userId: string, importId?: string): void {
  run('INSERT INTO processed_emails (message_id, user_id, import_id, processed_at) VALUES (?, ?, ?, ?)', [messageId, userId, importId || null, nowIso()]);
}

function addAudit(userId: string, entityType: string, entityId: string, action: string, details?: string): void {
  const changed = run(
    'INSERT INTO activity_audit_logs (id, user_id, entity_type, entity_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [uuidv4(), userId, entityType, entityId, action, details || null, nowIso()],
  );
  if (entityType === 'completion' && changed !== 1) throw new Error('写入完成记录审计失败');
}

export function exportUserActivity(userId: string): Record<string, unknown[]> {
  return {
    ...digestV3Store.exportUserData(userId),
    ...digestResearchStore.exportUserData(userId),
    digestV2Runs: queryAll<any>('SELECT * FROM digest_v2_runs WHERE user_id = ?', [userId]).map(row => ({ ...row, snapshot_json: row.expires_at <= nowIso() ? null : row.snapshot_json })),
    digestV2Artifacts: queryAll<any>('SELECT * FROM digest_v2_artifacts WHERE user_id = ?', [userId]),
    completions: queryAll<any>('SELECT * FROM completion_records WHERE user_id = ?', [userId]),
    attachments: queryAll<any>('SELECT * FROM attachments WHERE user_id = ?', [userId]),
    notifications: queryAll<any>('SELECT * FROM notification_deliveries WHERE user_id = ?', [userId]).map(notificationForBackup),
    dailyReports: queryAll<any>('SELECT * FROM daily_reports WHERE user_id = ? ORDER BY report_date ASC', [userId]),
    aiImports: queryAll<any>(`SELECT * FROM ai_imports WHERE user_id = ? AND status = 'confirmed'`, [userId]),
    emailImportSettings: queryAll<any>('SELECT * FROM email_import_settings WHERE user_id = ?', [userId]),
  };
}

export function exportActivityDb(): Buffer {
  assertPersistenceReady();
  return Buffer.from(db.export());
}

export interface DigestRunRow {
  id: string; user_id: string; report_date: string; snapshot_json: string | null;
  manifest_json: string; created_at: string; expires_at: string;
}
export interface DigestArtifactRow {
  id: string; user_id: string; run_id: string; report_date: string;
  mode: 'shadow' | 'production'; content_hash: string; payload_json: string; created_at: string;
}
export function createDigestRun(row: DigestRunRow): void {
  run('INSERT INTO digest_v2_runs VALUES (?, ?, ?, ?, ?, ?, ?)', [row.id, row.user_id, row.report_date, row.snapshot_json, row.manifest_json, row.created_at, row.expires_at]);
}
export function updateDigestRunManifest(userId: string, id: string, manifest: unknown): void {
  run('UPDATE digest_v2_runs SET manifest_json = ? WHERE id = ? AND user_id = ?', [JSON.stringify(manifest), id, userId]);
}
/** Compare-and-swap only the unexpired snapshot; callers preserve all personal sections. */
export function updateDigestRunSnapshot(userId: string, id: string, expected: string, snapshot: unknown): boolean {
  return run('UPDATE digest_v2_runs SET snapshot_json = ? WHERE id = ? AND user_id = ? AND snapshot_json = ? AND expires_at > ?',
    [JSON.stringify(snapshot), id, userId, expected, nowIso()]) === 1;
}
export function getDigestRun(userId: string, id: string): DigestRunRow | null {
  const row = queryOne<DigestRunRow>('SELECT * FROM digest_v2_runs WHERE user_id = ? AND id = ?', [userId, id]);
  return row ? { ...row, snapshot_json: row.expires_at > nowIso() ? row.snapshot_json : null } : null;
}
export function listDigestRuns(userId: string, date: string): DigestRunRow[] {
  return queryAll<DigestRunRow>('SELECT id,user_id,report_date,NULL AS snapshot_json,manifest_json,created_at,expires_at FROM digest_v2_runs WHERE user_id=? AND report_date=? ORDER BY created_at DESC LIMIT 20', [userId, date]);
}
export function expireDigestSnapshots(): number {
  return run('UPDATE digest_v2_runs SET snapshot_json = NULL WHERE expires_at <= ? AND snapshot_json IS NOT NULL', [nowIso()], 'ifChanged');
}
export function saveDigestArtifact(row: DigestArtifactRow): DigestArtifactRow {
  const existing = queryOne<DigestArtifactRow>('SELECT * FROM digest_v2_artifacts WHERE user_id = ? AND report_date = ? AND mode = ? AND content_hash = ?', [row.user_id, row.report_date, row.mode, row.content_hash]);
  if (existing) {
    run('UPDATE digest_v2_artifacts SET payload_json = ? WHERE id = ? AND user_id = ?', [row.payload_json, existing.id, row.user_id]);
    return { ...existing, payload_json: row.payload_json };
  }
  run('INSERT INTO digest_v2_artifacts VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [row.id, row.user_id, row.run_id, row.report_date, row.mode, row.content_hash, row.payload_json, row.created_at]);
  return row;
}
export function getDigestArtifact(userId: string, id: string): DigestArtifactRow | null {
  return queryOne<DigestArtifactRow>('SELECT * FROM digest_v2_artifacts WHERE user_id = ? AND id = ?', [userId, id]) || null;
}
export function findDigestArtifact(userId: string, date: string, mode: string, hash: string): DigestArtifactRow | null {
  return queryOne<DigestArtifactRow>('SELECT * FROM digest_v2_artifacts WHERE user_id = ? AND report_date = ? AND mode = ? AND content_hash = ?', [userId, date, mode, hash]) || null;
}
export function listDigestArtifacts(userId: string, mode?: string, date?: string): DigestArtifactRow[] {
  return queryAll<DigestArtifactRow>('SELECT * FROM digest_v2_artifacts WHERE user_id = ? AND (? IS NULL OR mode = ?) AND (? IS NULL OR report_date = ?) ORDER BY created_at DESC LIMIT 200', [userId, mode || null, mode || null, date || null, date || null]);
}
export function dailyReportHasAutomaticDelivery(userId: string, date: string, exceptId: string): boolean {
  return !!queryOne(`SELECT id FROM daily_reports WHERE user_id = ? AND report_date = ? AND id <> ?
    AND email_notification_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM notification_deliveries n WHERE n.id = daily_reports.email_notification_id
      AND n.user_id = daily_reports.user_id AND n.source_type = 'dot_daily' AND n.dedupe_key LIKE 'dot-update:%'
    ) LIMIT 1`, [userId, date, exceptId])
    // A crash may occur after enqueue but before attaching the notification to its report.
    || !!queryOne('SELECT id FROM notification_deliveries WHERE user_id = ? AND dedupe_key = ? AND source_id <> ? LIMIT 1', [userId, `daily-report-v2:${userId}:${date}:email`, exceptId]);
}

export function allAttachmentPaths(): string[] {
  return queryAll<{ storage_path: string }>('SELECT DISTINCT storage_path FROM attachments').map(row => row.storage_path);
}

export function accountMediaText(userId?: string): string[] {
  const filter = userId === undefined ? '' : ' WHERE user_id = ?';
  const params = userId === undefined ? [] : [userId];
  return queryAll<{ text: string | null }>(
    `SELECT markdown AS text FROM daily_reports${filter}
     UNION ALL SELECT media_receipt_json AS text FROM daily_reports${filter}
     UNION ALL SELECT payload_json AS text FROM digest_v2_artifacts${filter}`, [...params, ...params, ...params],
  ).flatMap(row => row.text ? [row.text] : []);
}

export function deleteUserActivity(userId: string): {
  attachments: AttachmentRecord[];
  completions: number;
  notifications: number;
  dailyReports: number;
  aiImports: number;
  processedEmails: number;
} {
  return runAdmittedContinuation(() => {
    const attachments = listAttachments(userId);
    digestResearchStore.deleteUserData(userId);
    digestV3Store.deleteUserData(userId);
    run('DELETE FROM digest_v2_artifacts WHERE user_id = ?', [userId]);
    run('DELETE FROM digest_v2_runs WHERE user_id = ?', [userId]);
    db.run('DELETE FROM attachments WHERE user_id = ?', [userId]);
    const completions = run('DELETE FROM completion_records WHERE user_id = ?', [userId]);
    const notifications = run('DELETE FROM notification_deliveries WHERE user_id = ?', [userId]);
    const dailyReports = run('DELETE FROM daily_reports WHERE user_id = ?', [userId]);
    const aiImports = run('DELETE FROM ai_imports WHERE user_id = ?', [userId]);
    run('DELETE FROM email_import_settings WHERE user_id = ?', [userId]);
    const processedEmails = run('DELETE FROM processed_emails WHERE user_id = ?', [userId]);
    run('DELETE FROM activity_audit_logs WHERE user_id = ?', [userId]);
    persist();
    return { attachments, completions, notifications, dailyReports, aiImports, processedEmails };
  });
}

export function restoreUserActivity(
  userId: string,
  data: Record<string, any[]>,
  mode: 'merge' | 'replace',
): { completions: number; notifications: number; dailyReports: number; aiImports: number } {
  return runAdmittedContinuation(() => withPersistenceTransaction(() => restoreUserActivityInternal(userId, data, mode)));
}

function restoreUserActivityInternal(
  userId: string,
  data: Record<string, any[]>,
  mode: 'merge' | 'replace',
): { completions: number; notifications: number; dailyReports: number; aiImports: number } {
  // Validate before touching any legacy rows; an old backup cannot erase V3 records.
  digestV3Store.validateRestore(userId, data, mode);
  digestResearchStore.validateRestore(userId, data, mode);
  if (mode === 'replace') {
    db.run('DELETE FROM digest_v2_artifacts WHERE user_id = ?', [userId]);
    db.run('DELETE FROM digest_v2_runs WHERE user_id = ?', [userId]);
    db.run('DELETE FROM attachments WHERE user_id = ?', [userId]);
    db.run('DELETE FROM completion_records WHERE user_id = ?', [userId]);
    db.run('DELETE FROM notification_deliveries WHERE user_id = ?', [userId]);
    db.run('DELETE FROM daily_reports WHERE user_id = ?', [userId]);
    db.run('DELETE FROM ai_imports WHERE user_id = ?', [userId]);
    db.run('DELETE FROM email_import_settings WHERE user_id = ?', [userId]);
  }
  let completions = 0;
  for (const row of data.digestV2Runs || []) {
    if (!row?.id || !isValidDateOnly(row.report_date) || typeof row.manifest_json !== 'string') throw new Error('新版日报运行备份无效');
    db.run('INSERT OR IGNORE INTO digest_v2_runs VALUES (?, ?, ?, ?, ?, ?, ?)', [row.id, userId, row.report_date, row.expires_at > nowIso() ? row.snapshot_json : null, row.manifest_json, row.created_at, row.expires_at]);
  }
  for (const row of data.digestV2Artifacts || []) {
    if (!row?.id || !isValidDateOnly(row.report_date) || !['shadow', 'production'].includes(row.mode) || typeof row.payload_json !== 'string') throw new Error('新版日报产物备份无效');
    if (!queryOne('SELECT id FROM digest_v2_runs WHERE id = ? AND user_id = ?', [row.run_id, userId])) continue;
    db.run('INSERT OR IGNORE INTO digest_v2_artifacts VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [row.id, userId, row.run_id, row.report_date, row.mode, row.content_hash, row.payload_json, row.created_at]);
  }
  let notifications = 0;
  let dailyReports = 0;
  let aiImports = 0;
  for (const row of data.completions || []) {
    if (!row?.id || queryOne('SELECT id FROM completion_records WHERE id = ?', [row.id])) continue;
    db.run(
      `INSERT INTO completion_records (id, user_id, source_type, source_id, instance_id, completed_at, note, amount_cents, currency,
       bill_date, reopened_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, userId, row.source_type, row.source_id, row.instance_id || null, row.completed_at, row.note || null,
        row.amount_cents ?? null, row.currency || 'CNY', row.bill_date || null, row.reopened_at || null,
        row.created_at || nowIso(), row.updated_at || nowIso()],
    );
    completions++;
  }
  for (const row of data.notifications || []) {
    if (!row?.id || queryOne('SELECT id FROM notification_deliveries WHERE id = ? OR dedupe_key = ?', [row.id, row.dedupe_key])) continue;
    const archivedBrowser = row.channel === 'browser' &&
      (row.status === 'sent' || (row.status === 'suppressed' && row.archived_status === 'sent'));
    db.run(
      `INSERT INTO notification_deliveries (id, user_id, source_type, source_id, instance_id, channel, kind, title, body,
       scheduled_at, status, attempts, max_attempts, next_retry_at, last_error, sent_at, read_at, dedupe_key, created_at, updated_at, weekly_insights,
       attempt_gate, receipt_archive)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, userId, row.source_type, row.source_id, row.instance_id || null, row.channel, row.kind, row.title, row.body,
        row.scheduled_at, !archivedBrowser && row.status === 'sent' ? 'sent' : 'suppressed',
        row.attempts || 0, row.max_attempts || 4, null, ['sent','suppressed'].includes(row.status) ? row.last_error || null : '从备份恢复，不重新投递',
        row.sent_at || null, row.read_at || null, row.dedupe_key, row.created_at || nowIso(), row.updated_at || nowIso(),
        row.kind === 'weekly_report' && row.source_type === 'activity_report' && row.weekly_insights != null
          ? JSON.stringify(weeklyTexts(JSON.parse(row.weekly_insights))) : null,
        archivedBrowser ? 'imported_browser' : 'imported', archivedAttempts(row)],
    );
    notifications++;
  }
  for (const row of data.dailyReports || []) {
    if (!row?.id || !isValidDateOnly(String(row.report_date || '')) || typeof row.markdown !== 'string') continue;
    const source: DailyReportSource = row.source === 'cloud' ? 'cloud' : 'local';
    const knownSource = !Object.hasOwn(row, 'source') || row.source === 'local' || row.source === 'cloud';
    const received = !Object.hasOwn(row, 'delivery_status') || row.delivery_status === 'received';
    const deliveryStatus: DailyReportDeliveryStatus = knownSource && received ? 'received' : 'candidate';
    const contentHash = String(row.content_hash || '');
    if (queryOne(
      'SELECT id FROM daily_reports WHERE id = ? OR (user_id = ? AND report_date = ? AND source = ? AND content_hash = ?)',
      [row.id, userId, row.report_date, source, contentHash],
    )) continue;
    const notificationId = row.email_notification_id && queryOne(
      'SELECT id FROM notification_deliveries WHERE id = ? AND user_id = ?',
      [row.email_notification_id, userId],
    ) ? row.email_notification_id : null;
    db.run(
      `INSERT INTO daily_reports
        (id, user_id, report_date, source, delivery_status, markdown, content_hash, published_at, updated_at, email_notification_id, media_receipt_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, userId, row.report_date, source, deliveryStatus, row.markdown, contentHash, row.published_at || nowIso(),
        row.updated_at || nowIso(), notificationId, JSON.stringify(parseMediaReceipt(row.media_receipt_json))],
    );
    dailyReports++;
  }
  for (const row of data.aiImports || []) {
    if (!row?.id || queryOne('SELECT id FROM ai_imports WHERE id = ?', [row.id])) continue;
    db.run(
      `INSERT INTO ai_imports (id, user_id, source_type, status, input_text, draft_json, expires_at, confirmed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      [row.id, userId, row.source_type, row.status, row.draft_json || '{}', row.expires_at || nowIso(), row.confirmed_at || null,
        row.created_at || nowIso(), row.updated_at || nowIso()],
    );
    aiImports++;
  }
  const setting = (data.emailImportSettings || [])[0];
  if (setting) {
    const token = setting.import_token || uuidv4().replace(/-/g, '');
    if (queryOne('SELECT 1 FROM email_import_settings WHERE import_token=? AND user_id<>?', [token, userId])) {
      throw new Error('邮箱导入标记冲突，已停止恢复');
    }
    db.run(
      `INSERT INTO email_import_settings (user_id, enabled, import_token, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled, import_token=excluded.import_token, updated_at=excluded.updated_at`,
      [userId, setting.enabled ? 1 : 0, token, nowIso()],
    );
  }
  // Research may reference exact V3 revisions; clear dependents before V3 replacement.
  if (mode === 'replace') digestResearchStore.deleteUserData(userId);
  digestV3Store.restoreUserData(userId, data, mode);
  digestResearchStore.restoreUserData(userId, data, mode);
  persist();
  return { completions, notifications, dailyReports, aiImports };
}
