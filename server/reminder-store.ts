import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertTestDataFile } from './runtime/test-data-directory.js';
import { assertWritable, runAdmittedContinuation } from './runtime/maintenance.js';
import { openStore, readRows, writeRows, type StoreConnection } from './database/store-connection.js';
import { recordActivityEvent,activityOrigin } from './activity-events.js';
import { withPersistenceTransaction } from './persistence.js';
import { cycleNotice, recordCycleEdit } from './cycle-notification.js';
import { scheduleDateInTimezone } from './schedule-time.js';
import { DEFAULT_CYCLE_REMINDER_TIMEZONE } from '../src/reminder-types.js';
import { isValidDateKey } from './date-key.js';
import { recoverPersistence, assertPersistenceReady } from './persistence.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'reminder.db');

export type ReminderTaskType = 'credit_card' | 'sim' | 'generic';
export type ReminderCycleStatus = 'pending' | 'completed' | 'expired' | 'cancelled';

export interface CreditCardConfig {
  statementDay: number;
  paymentDay: number;
  paymentMonthOffset: 0 | 1;
  reminderOffsets: number[];
  reminderTime: string;
  priority: 'high' | 'medium' | 'low';
}

export interface SimConfig {
  provider: string;
  numberMasked: string;
  region: string;
  intervalDays: number;
  lastOperationDate: string;
  actionGuide: string;
  reminderOffsets: number[];
  reminderTime: string;
  priority: 'high' | 'medium' | 'low';
}

export type RecurrenceRule =
  | { frequency: 'once'; anchorDate: string; advancePolicy: 'calendar' }
  | { frequency: 'monthly'; anchorDate: string; dayOfMonth: number; interval: number; advancePolicy: 'calendar' | 'completion' }
  | { frequency: 'yearly'; anchorDate: string; month: number; dayOfMonth: number; interval: number; advancePolicy: 'calendar' | 'completion' }
  | { frequency: 'interval'; anchorDate: string; unit: 'day' | 'month' | 'year'; interval: number; advancePolicy: 'calendar' | 'completion' };

export interface GenericReminderConfig {
  templateKey: 'subscription' | 'insurance' | 'document' | 'membership' | 'rent' | 'utilities' | 'vehicle_inspection' | 'custom';
  rule: RecurrenceRule;
  reminderOffsets: number[];
  reminderTime: string;
  actionGuide: string;
  priority: 'high' | 'medium' | 'low';
}

export type ReminderConfig = CreditCardConfig | SimConfig | GenericReminderConfig;

export const DEFAULT_CYCLE_REMINDER_TIME = '12:00';
export { DEFAULT_CYCLE_REMINDER_TIMEZONE };
export const CYCLE_REMINDER_DEFAULTS_MIGRATION = 'cycle-reminder-defaults-asia-shanghai-12-v1';

export interface ReminderTask {
  id: string;
  userId: string;
  type: ReminderTaskType;
  name: string;
  enabled: boolean;
  timezone: string;
  config: ReminderConfig;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderCycle {
  id: string;
  taskId: string;
  cycleKey: string;
  periodStart: string;
  dueDate: string;
  plannedDate?: string | null;
  status: ReminderCycleStatus;
  completedAt: string | null;
  completedNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderDelivery {
  id: string;
  cycleId: string;
  taskId: string;
  reminderType: string;
  scheduledDate: string;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  nextRetryAt: string | null;
}

export interface ReminderTaskSummary extends ReminderTask {
  revision: string;
  currentCycle: ReminderCycle | null;
  nextReminderDate: string | null;
  lastReminderDate: string | null;
  sentReminderTypes: string[];
}

export interface DueReminder extends ReminderDelivery {
  task: ReminderTask;
  cycle: ReminderCycle;
  delayed: boolean;
}

let db: StoreConnection;

function nowIso(): string {
  return new Date().toISOString();
}

function dateFromParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// Date.UTC treats years from 0 through 99 as 1900 through 1999.
function utcDay(year: number, monthIndex: number, day: number): Date {
  const result = new Date(0);
  result.setUTCFullYear(year, monthIndex, day);
  return result;
}

function parseDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  return utcDay(year, month - 1, day);
}

function formatDate(date: Date): string {
  return dateFromParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function addDays(date: string, days: number): string {
  const result = parseDate(date);
  result.setUTCDate(result.getUTCDate() + days);
  return formatDate(result);
}

function addMonths(date: string, months: number): string {
  const source = parseDate(date);
  const year = source.getUTCFullYear();
  const month = source.getUTCMonth() + months;
  const day = source.getUTCDate();
  const target = utcDay(year, month + 1, 0);
  const lastDay = target.getUTCDate();
  return dateFromParts(
    Math.floor(target.getUTCFullYear()),
    target.getUTCMonth() + 1,
    Math.min(day, lastDay),
  );
}

function advanceDate(date: string, unit: 'day' | 'month' | 'year', amount: number): string {
  if (unit === 'day') return addDays(date, amount);
  return addMonths(date, unit === 'year' ? amount * 12 : amount);
}

function monthDate(year: number, monthIndex: number, day: number): string {
  const lastDay = utcDay(year, monthIndex + 1, 0).getUTCDate();
  return dateFromParts(year, monthIndex + 1, Math.min(Math.max(day, 1), lastDay));
}

function creditCardCycleDates(year: number, monthIndex: number, config: CreditCardConfig): { periodStart: string; dueDate: string } {
  const periodStart = monthDate(year, monthIndex, config.statementDay);
  const dueMonth = monthIndex + config.paymentMonthOffset;
  const dueDate = monthDate(year + Math.floor(dueMonth / 12), dueMonth % 12, config.paymentDay);
  return { periodStart, dueDate };
}

export function clampDateForMonth(year: number, month: number, day: number): string {
  return monthDate(year, month - 1, day);
}

export function todayInTimezone(timezone = process.env.APP_TIMEZONE || 'Asia/Shanghai', date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return dateFromParts(Number(values.year), Number(values.month), Number(values.day));
}

export function timeInTimezone(timezone = DEFAULT_CYCLE_REMINDER_TIMEZONE, date = new Date()): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return { hour: Number(values.hour), minute: Number(values.minute) };
}

function reminderTimeMinutes(value: unknown): number {
  const text = String(value || '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) {
    return 12 * 60;
  }
  const [hour, minute] = text.split(':').map(Number);
  return hour * 60 + minute;
}

function isReminderTimeDue(task: ReminderTask, date: Date): boolean {
  const current = timeInTimezone(task.timezone, date);
  return current.hour * 60 + current.minute >= reminderTimeMinutes((task.config as { reminderTime?: string }).reminderTime);
}

function queryAll<T>(sql: string, params: unknown[] = []): T[] {
  return readRows<T>(db, sql, params.map(value => value === undefined ? null : value));
}

function queryOne<T>(sql: string, params: unknown[] = []): T | undefined {
  return queryAll<T>(sql, params)[0];
}

function persist(): void {
  db.persist();
}

function run(sql: string, params: unknown[] = []): number {
  return writeRows(db, sql, params);
}

export function applyCycleReminderDefaultsMigration(): boolean {
  const marker = queryOne<{ migration_id: string }>(
    'SELECT migration_id FROM reminder_migrations WHERE migration_id = ?',
    [CYCLE_REMINDER_DEFAULTS_MIGRATION],
  );
  if (marker) return false;

  const taskRows = queryAll<{ id: string; timezone: string; config: string }>(
    'SELECT id, timezone, config FROM reminder_tasks',
  );
  const updates: Array<{ id: string; timezone: string; config: string }> = [];
  for (const row of taskRows) {
    let parsedConfig: unknown;
    try {
      parsedConfig = JSON.parse(row.config);
    } catch (error) {
      throw new Error(`周期提醒 ${row.id} 配置无法迁移：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!parsedConfig || typeof parsedConfig !== 'object' || Array.isArray(parsedConfig)) {
      throw new Error(`周期提醒 ${row.id} 配置无法迁移：配置不是对象`);
    }
    const config = { ...(parsedConfig as Record<string, unknown>), reminderTime: DEFAULT_CYCLE_REMINDER_TIME };
    if (row.timezone !== DEFAULT_CYCLE_REMINDER_TIMEZONE || JSON.stringify(config) !== row.config) {
      updates.push({ id: row.id, timezone: DEFAULT_CYCLE_REMINDER_TIMEZONE, config: JSON.stringify(config) });
    }
  }

  return runAdmittedContinuation(() => {
    if (fs.existsSync(DB_PATH)) {
      const backupDir = path.join(DATA_DIR, 'migration-backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const backupName = `reminder-cycle-defaults-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
      fs.copyFileSync(DB_PATH, path.join(backupDir, backupName));
    }

    const updatedAt = nowIso();
    db.run('BEGIN TRANSACTION');
    try {
      for (const update of updates) {
        db.run(
          'UPDATE reminder_tasks SET timezone = ?, config = ?, updated_at = ? WHERE id = ?',
          [update.timezone, update.config, updatedAt, update.id],
        );
      }
      db.run(
        'INSERT INTO reminder_migrations (migration_id, applied_at) VALUES (?, ?)',
        [CYCLE_REMINDER_DEFAULTS_MIGRATION, updatedAt],
      );
      db.run('COMMIT');
    } catch (error) {
      try { db.run('ROLLBACK'); } catch {}
      throw error;
    }
    persist();
    return true;
  });
}

function rowToTask(row: any): ReminderTask {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    name: row.name,
    enabled: row.enabled === 1,
    timezone: row.timezone || 'Asia/Shanghai',
    config: JSON.parse(row.config),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToCycle(row: any): ReminderCycle {
  return {
    id: row.id,
    taskId: row.task_id,
    cycleKey: row.cycle_key,
    periodStart: row.period_start,
    dueDate: row.due_date,
    plannedDate: row.planned_date || null,
    status: row.status,
    completedAt: row.completed_at,
    completedNote: row.completed_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToDelivery(row: any): ReminderDelivery {
  return {
    id: row.id,
    cycleId: row.cycle_id,
    taskId: row.task_id,
    reminderType: row.reminder_type,
    scheduledDate: row.scheduled_date,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    sentAt: row.sent_at,
    nextRetryAt: row.next_retry_at,
  };
}

export async function initReminderDb(): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal']) assertTestDataFile(DATA_DIR, DB_PATH + suffix);
  assertWritable();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  recoverPersistence(DATA_DIR);
  db = await openStore(DB_PATH);

  const taskSql = queryOne<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reminder_tasks'");
  // 只有旧表仍带不包含 generic 的 CHECK 约束时才迁移。新版表不再依赖
  // sqlite_master 字符串作为版本哨兵，避免每次启动重复备份和重建。
  if (taskSql?.sql && /\bCHECK\b/i.test(taskSql.sql) && !taskSql.sql.includes("'generic'")) {
    const backupDir = path.join(DATA_DIR, 'migration-backups');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(DB_PATH, path.join(backupDir, 'reminder-generic-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db'));
    db.run(`
      CREATE TABLE reminder_tasks_v2 (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('credit_card', 'sim', 'generic')),
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
        config TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO reminder_tasks_v2 SELECT id, user_id, type, name, enabled, timezone, config, created_at, updated_at FROM reminder_tasks;
      DROP TABLE reminder_tasks;
      ALTER TABLE reminder_tasks_v2 RENAME TO reminder_tasks;
    `);
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS reminder_tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('credit_card', 'sim', 'generic')),
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      config TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminder_cycles (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      cycle_key TEXT NOT NULL,
      period_start TEXT NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      completed_at TEXT,
      completed_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(task_id, cycle_key)
    );
    CREATE TABLE IF NOT EXISTS reminder_deliveries (
      id TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      reminder_type TEXT NOT NULL,
      scheduled_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      sent_at TEXT,
      next_retry_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(cycle_id, reminder_type, scheduled_date)
    );
    CREATE TABLE IF NOT EXISTS reminder_migrations (
      migration_id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminder_audit_logs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      cycle_id TEXT,
      action TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reminder_tasks_user ON reminder_tasks(user_id);
    CREATE INDEX IF NOT EXISTS idx_reminder_cycles_task ON reminder_cycles(task_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_reminder_deliveries_due ON reminder_deliveries(status, scheduled_date);
  `);

  if (!queryAll<any>('PRAGMA table_info(reminder_cycles)').some(row => row.name === 'planned_date')) db.run('ALTER TABLE reminder_cycles ADD COLUMN planned_date TEXT');

  applyCycleReminderDefaultsMigration();

  db.run(`UPDATE reminder_deliveries SET status = 'failed', last_error = 'process_interrupted', updated_at = ?
    WHERE status = 'sending'`, [nowIso()]);
  persist();
}

function getTaskInternal(id: string): ReminderTask | null {
  const row = queryOne<any>('SELECT * FROM reminder_tasks WHERE id = ?', [id]);
  return row ? rowToTask(row) : null;
}

function getCycleInternal(id: string): ReminderCycle | null {
  const row = queryOne<any>('SELECT * FROM reminder_cycles WHERE id = ?', [id]);
  return row ? rowToCycle(row) : null;
}

function writeCycleRow(sql: string, params: unknown[]) {
  if (run(sql, params) !== 1) throw new Error('写入周期任务失败');
}

function createDelivery(task: ReminderTask, cycle: ReminderCycle, reminderType: string, scheduledDate: string): void {
  const written = run(
    `INSERT OR IGNORE INTO reminder_deliveries
      (id, cycle_id, task_id, reminder_type, scheduled_date, status, attempts, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
    [uuidv4(), cycle.id, task.id, reminderType, scheduledDate, nowIso(), nowIso()],
  );
  if (written !== 1 && !queryOne(
    'SELECT id FROM reminder_deliveries WHERE task_id=? AND cycle_id=? AND reminder_type=? AND scheduled_date=?',
    [task.id, cycle.id, reminderType, scheduledDate],
  )) throw new Error('创建周期提醒失败');
}

function canonicalDeliveryTime(value: string) {
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString() === value;
}

// A fresh row cannot inherit an earlier attempt. A failed handoff can lack a
// retry deadline on restart, but never has a successful handoff timestamp.
function consistentDelivery(row: ReminderDelivery) {
  if (row.status === 'pending') {
    return row.attempts === 0 && row.sentAt === null && row.nextRetryAt === null && row.lastError === null;
  }
  if (!Number.isInteger(row.attempts) || row.attempts < 1 || row.attempts > 3) return false;
  if (row.nextRetryAt !== null && !canonicalDeliveryTime(row.nextRetryAt)) return false;
  if (row.status === 'sent') return row.sentAt !== null && canonicalDeliveryTime(row.sentAt);
  if (row.status !== 'failed' || row.sentAt !== null) return false;
  // An exhausted row can never be retried, even if its last claim was interrupted.
  return row.attempts === 3 || row.nextRetryAt !== null || row.lastError === 'process_interrupted';
}

function canAttemptDelivery(row: ReminderDelivery) {
  return (row.status === 'pending' || row.status === 'failed') && row.attempts < 3 && consistentDelivery(row);
}

function occurrenceKey(type: string, day: string) {
  return JSON.stringify([type, day]);
}

function currentOccurrences(task: ReminderTask, cycle: ReminderCycle) {
  return new Set(cycleReminderDates(task, cycle).map(item => occurrenceKey(item.type, item.date)));
}

export function cycleReminderDates(task: ReminderTask, cycle: ReminderCycle): Array<{ type: string; date: string }> {
  const config = task.config;
  if (task.type === 'sim') {
    const sim = config as SimConfig;
    return sim.reminderOffsets.map(offset => ({
      type: `due_minus_${offset}`,
      date: addDays(cycle.dueDate, -offset),
    }));
  }

  if (task.type === 'generic') {
    const generic = config as GenericReminderConfig;
    return generic.reminderOffsets.map(offset => ({ type: `due_minus_${offset}`, date: addDays(cycle.dueDate, -offset) }));
  }

  const card = config as CreditCardConfig;
  const statementReminder = addDays(cycle.periodStart, 1);
  const paymentReminders = card.reminderOffsets.map(offset => ({
    type: `payment_minus_${offset}`,
    date: addDays(cycle.dueDate, -offset),
  }));
  return [{ type: 'statement_issued', date: statementReminder }, ...paymentReminders];
}

function genericInitialCycle(config: GenericReminderConfig): { key: string; start: string; due: string } {
  const rule = config.rule;
  return { key: rule.anchorDate, start: rule.anchorDate, due: rule.anchorDate };
}

function nextGenericCycle(config: GenericReminderConfig, cycle: ReminderCycle, completedDate: string): { key: string; start: string; due: string } | null {
  const rule = config.rule;
  if (rule.frequency === 'once') return null;
  const base = rule.advancePolicy === 'completion' ? completedDate : cycle.dueDate;
  let due: string;
  if (rule.frequency === 'monthly') due = addMonths(base, rule.interval);
  else if (rule.frequency === 'yearly') due = addMonths(base, rule.interval * 12);
  else due = advanceDate(base, rule.unit, rule.interval);
  return { key: due, start: base, due };
}

function createCycle(
  task: ReminderTask,
  cycleKey: string,
  periodStart: string,
  dueDate: string,
  today = todayInTimezone(task.timezone),
  now = nowIso(),
): ReminderCycle {
  const status: ReminderCycleStatus = dueDate < today ? 'expired' : 'pending';
  const cycle: ReminderCycle = {
    id: uuidv4(),
    taskId: task.id,
    cycleKey,
    periodStart,
    dueDate,
    status,
    completedAt: null,
    completedNote: null,
    createdAt: now,
    updatedAt: now,
  };

  writeCycleRow(
    `INSERT INTO reminder_cycles
      (id, task_id, cycle_key, period_start, due_date, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [cycle.id, task.id, cycle.cycleKey, cycle.periodStart, cycle.dueDate, cycle.status, now, now],
  );
  for (const item of cycleReminderDates(task, cycle)) createDelivery(task, cycle, item.type, item.date);
  return cycle;
}

function resetOpenGenericCycle(task: ReminderTask, cycle: ReminderCycle, dueDate: string): ReminderCycle {
  const status: ReminderCycleStatus = dueDate < todayInTimezone(task.timezone) ? 'expired' : 'pending';
  const updatedAt = nowIso();
  writeCycleRow(
    'UPDATE reminder_cycles SET cycle_key=?, period_start=?, due_date=?, status=?, updated_at=? WHERE id=? AND task_id=?',
    [dueDate, dueDate, dueDate, status, updatedAt, cycle.id, task.id],
  );
  const updated = { ...cycle, cycleKey: dueDate, periodStart: dueDate, dueDate, status, updatedAt };
  refreshOpenCycleDeliveries(task, updated);
  return updated;
}

function refreshOpenCycleDeliveries(task: ReminderTask, cycle: ReminderCycle): void {
  if (cycle.status === 'completed' || cycle.status === 'cancelled') return;
  const wanted = currentOccurrences(task, cycle);
  // Keep every attempted occurrence, even during a temporary change of date.
  // A later return to that date must retain its receipt, backoff and attempt cap.
  const fresh = queryAll<{ id: string; reminder_type: string; scheduled_date: string }>(
    `SELECT id,reminder_type,scheduled_date FROM reminder_deliveries
     WHERE task_id=? AND cycle_id=? AND status='pending' AND attempts=0 AND sent_at IS NULL
       AND next_retry_at IS NULL AND last_error IS NULL`, [task.id, cycle.id]);
  for (const row of fresh) {
    if (wanted.has(occurrenceKey(row.reminder_type, row.scheduled_date))) continue;
    const deleted = run('DELETE FROM reminder_deliveries WHERE task_id=? AND cycle_id=? AND id=?',
      [task.id, cycle.id, row.id]);
    if (deleted !== 1) throw new Error('无法更新周期提醒');
  }
  for (const item of cycleReminderDates(task, cycle)) createDelivery(task, cycle, item.type, item.date);
}

function resetOpenCreditCardCycle(task: ReminderTask, cycle: ReminderCycle, config: CreditCardConfig): ReminderCycle {
  const [year, month] = cycle.periodStart.split('-').map(Number);
  const dates = creditCardCycleDates(year, month - 1, config);
  const status: ReminderCycleStatus = dates.dueDate < todayInTimezone(task.timezone) ? 'expired' : 'pending';
  const updatedAt = nowIso();
  writeCycleRow(
    'UPDATE reminder_cycles SET period_start = ?, due_date = ?, status = ?, updated_at = ? WHERE id = ?',
    [dates.periodStart, dates.dueDate, status, updatedAt, cycle.id],
  );
  const updated = { ...cycle, periodStart: dates.periodStart, dueDate: dates.dueDate, status, updatedAt };
  refreshOpenCycleDeliveries(task, updated);
  return updated;
}

function ensureCurrentCycle(task: ReminderTask, today = todayInTimezone(task.timezone)): ReminderCycle {
  const latest = queryOne<any>(
    `SELECT * FROM reminder_cycles WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    [task.id],
  );
  if (latest) {
    let cycle = rowToCycle(latest);
    if (task.type === 'generic' && (cycle.status === 'pending' || cycle.status === 'expired')) {
      const completedCount = queryOne<{ count: number }>(
        "SELECT COUNT(*) AS count FROM reminder_cycles WHERE task_id = ? AND status = 'completed'",
        [task.id],
      )?.count || 0;
      const anchorDate = (task.config as GenericReminderConfig).rule.anchorDate;
      if (completedCount === 0 && cycle.dueDate !== anchorDate) {
        cycle = withPersistenceTransaction(() => resetOpenGenericCycle(task, cycle, anchorDate));
      }
    }
    if (cycle.status === 'pending' && cycle.dueDate < today) {
      writeCycleRow('UPDATE reminder_cycles SET status = \'expired\', updated_at = ? WHERE id = ?', [nowIso(), cycle.id]);
      cycle.status = 'expired';
    }
    return cycle;
  }

  // Legacy tasks without a cycle may be discovered by a scanner outside a write command.
  return withPersistenceTransaction(() => createFirstCycle(task, today));
}

function createFirstCycle(task: ReminderTask, today: string): ReminderCycle {
  if (task.type === 'sim') {
    const sim = task.config as SimConfig;
    const dueDate = addDays(sim.lastOperationDate, sim.intervalDays);
    return createCycle(task, `${sim.lastOperationDate}:${dueDate}`, sim.lastOperationDate, dueDate, today);
  }


  if (task.type === 'generic') {
    const generic = task.config as GenericReminderConfig;
    const next = genericInitialCycle(generic);
    return createCycle(task, next.key, next.start, next.due, today);
  }

  const card = task.config as CreditCardConfig;
  const [year, month] = today.split('-').map(Number);
  const dates = creditCardCycleDates(year, month - 1, card);
  return createCycle(task, `${year}-${String(month).padStart(2, '0')}`, dates.periodStart, dates.dueDate, today);
}

export function reminderOwners(): string[] {
  return queryAll<{ user_id: string }>('SELECT DISTINCT user_id FROM reminder_tasks').map(row => row.user_id);
}

function readCurrentCycle(task: ReminderTask): ReminderCycle {
  const row = queryOne('SELECT * FROM reminder_cycles WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', [task.id]);
  if (!row) throw new Error('周期未初始化，请先修复周期数据');
  const cycle = rowToCycle(row);
  if (cycle.status === 'pending' && cycle.dueDate < todayInTimezone(task.timezone)) cycle.status = 'expired';
  return cycle;
}

export class ReminderChanged extends Error {
  constructor(message = '周期事务已变化，请刷新后核对本期再操作') { super(message); }
}

function cycleMarkers(userId: string) {
  // Reopening or restoring can reproduce the entire previous state, including
  // IDs and timestamps. Fetch local markers once per account for the list.
  const rows = queryAll<{ cycle_id: string; id: string }>(
    `SELECT a.cycle_id, a.id FROM reminder_audit_logs a
     JOIN reminder_tasks t ON t.id=a.task_id
     JOIN reminder_cycles c ON c.id=a.cycle_id AND c.task_id=t.id
     WHERE t.user_id=? AND a.action IN ('reopened','restored') ORDER BY a.rowid`, [userId]);
  return new Map(rows.map(row => [row.cycle_id, row.id]));
}

// Compare the account, editable fields and actual period, even when two
// commands share a timestamp. Expiry and notification attempts alone do
// not change the edit target.
export function reminderRevision(task: ReminderTask, cycle: ReminderCycle, markers = cycleMarkers(task.userId)): string {
  return createHash('sha256').update(JSON.stringify([
    task.userId, task.id, task.type, task.name, task.enabled, task.timezone, task.config, task.createdAt, task.updatedAt,
    cycle.id, cycle.cycleKey, cycle.periodStart, cycle.dueDate, cycle.plannedDate ?? null, markers.get(cycle.id) ?? null,
    cycle.status === 'expired' ? 'pending' : cycle.status, cycle.completedAt, cycle.completedNote,
  ])).digest('hex');
}

export function listReminderTasks(userId: string, mode: 'ensure' | 'read' = 'ensure'): ReminderTaskSummary[] {
  const rows = queryAll<any>('SELECT * FROM reminder_tasks WHERE user_id = ? ORDER BY enabled DESC, name ASC', [userId]);
  const markers = cycleMarkers(userId);
  return rows.map(row => {
    const task = rowToTask(row);
    const cycle = mode === 'read' ? readCurrentCycle(task) : ensureCurrentCycle(task);
    const wanted = currentOccurrences(task, cycle);
    const deliveries = queryAll<any>(
      `SELECT * FROM reminder_deliveries WHERE task_id=? AND cycle_id=? ORDER BY scheduled_date ASC`,
      [task.id, cycle.id],
    ).map(rowToDelivery).filter(row => wanted.has(occurrenceKey(row.reminderType, row.scheduledDate)));
    const today = todayInTimezone(task.timezone);
    const next = deliveries.find(row => row.scheduledDate >= today && canAttemptDelivery(row));
    const last = queryOne<{ scheduled_date: string; sent_at: string | null }>(
      `SELECT d.scheduled_date, d.sent_at FROM reminder_deliveries d
       JOIN reminder_cycles c ON c.id=d.cycle_id AND c.task_id=d.task_id
       WHERE d.task_id = ? AND d.status = 'sent'
       ORDER BY COALESCE(sent_at, scheduled_date) DESC LIMIT 1`,
      [task.id],
    );
    return {
      ...task,
      currentCycle: cycle,
      revision: reminderRevision(task, cycle, markers),
      nextReminderDate: next?.scheduledDate || null,
      lastReminderDate: (last?.sent_at && scheduleDateInTimezone(last.sent_at, task.timezone)) || last?.scheduled_date || null,
      sentReminderTypes: deliveries.filter(item => item.status === 'sent').map(item => item.reminderType),
    };
  });
}

export function getReminderTask(id: string, userId: string): ReminderTaskSummary | null {
  const task = getTaskInternal(id);
  if (!task || task.userId !== userId) return null;
  return listReminderTasks(userId).find(item => item.id === id) || null;
}

export function createReminderTask(input: Parameters<typeof createReminderTaskRecord>[0]):ReminderTaskSummary {return withPersistenceTransaction(()=>createReminderTaskRecord(input));}
function createReminderTaskRecord(input: {
  userId: string;
  type: ReminderTaskType;
  name: string;
  timezone?: string;
  config: ReminderConfig;
}): ReminderTaskSummary {
  const now = nowIso();
  const inputConfig = input.config as ReminderConfig & { reminderTime?: string };
  const config = {
    ...inputConfig,
    reminderTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(inputConfig.reminderTime || '')
      ? inputConfig.reminderTime
      : DEFAULT_CYCLE_REMINDER_TIME,
  } as ReminderConfig;
  const task: ReminderTask = {
    id: uuidv4(),
    userId: input.userId,
    type: input.type,
    name: input.name.trim(),
    enabled: true,
    timezone: input.timezone || DEFAULT_CYCLE_REMINDER_TIMEZONE,
    config,
    createdAt: now,
    updatedAt: now,
  };
  if (!task.name) throw new Error('任务名称不能为空');
  writeCycleRow(
    `INSERT INTO reminder_tasks (id, user_id, type, name, enabled, timezone, config, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    [task.id, task.userId, task.type, task.name, task.timezone, JSON.stringify(task.config), now, now],
  );
  recordActivityEvent(task.userId,'task_created',task.id,{origin:activityOrigin.getStore()||'manual',type:'reminder'},task.id);
  return getReminderTask(task.id, task.userId)!;
}

export type ReminderUpdates = Partial<Pick<ReminderTask, 'name' | 'enabled' | 'timezone' | 'config'>> & {
  currentDueDate?: string;
};

function cycleNotices(task: ReminderTask, cycle: ReminderCycle) {
  const today = todayInTimezone(task.timezone);
  return cycleReminderDates(task, cycle).map(({ type, date }) => cycleNotice(task, cycle, type, date, date < today));
}

export function updateReminderTask(id: string, userId: string, updates: ReminderUpdates): ReminderTaskSummary | null {
  return withPersistenceTransaction(() => updateReminderTaskRecord(id, userId, updates));
}

function refreshGenericEdit(task: ReminderTask, cycle: ReminderCycle, previous: RecurrenceRule, requested?: string) {
  const config = task.config as GenericReminderConfig;
  const rule = config.rule;
  // An advanced task still carries its original rule anchor. Older clients
  // echo it even when only changing the notification clock.
  const target = requested ?? (rule.anchorDate === previous.anchorDate ? cycle.dueDate : rule.anchorDate);
  const confirmLegacyKey = requested !== undefined && target !== cycle.cycleKey;
  if (target !== cycle.dueDate || confirmLegacyKey || !isDeepStrictEqual(previous, rule)) {
    const next = rule.advancePolicy === 'calendar'
      ? nextGenericCycle(config, { ...cycle, dueDate: target }, target) : null;
    if (next && !isValidDateKey(next.due)) throw new Error('下一期日期超出范围');
    if (queryOne(
      `SELECT 1 FROM reminder_cycles WHERE task_id=? AND id<>?
       AND (cycle_key IN (?,?) OR due_date IN (?,?))`,
      [task.id, cycle.id, target, next?.key ?? null, target, next?.due ?? null],
    )) throw new ReminderChanged('本期或下一期与已有周期重复，请核对到期日和间隔');
    // Keep the cycle ID and receipts. A previous date key must not prevent a
    // future cycle from using that date once the open period has moved.
    if (target === cycle.dueDate && cycle.cycleKey !== target) writeCycleRow(
      'UPDATE reminder_cycles SET cycle_key=? WHERE id=? AND task_id=?', [target, cycle.id, task.id],
    );
  }
  if (target === cycle.dueDate) refreshOpenCycleDeliveries(task, cycle);
  else resetOpenGenericCycle(task, cycle, target);
}

function updateReminderTaskRecord(id: string, userId: string, updates: ReminderUpdates): ReminderTaskSummary | null {
  const previous = readCurrentReminderSource(userId, id);
  const task = previous?.task ?? getTaskInternal(id);
  if (!task || task.userId !== userId) return null;
  const open = previous && (previous.cycle.status === 'pending' || previous.cycle.status === 'expired')
    ? previous.cycle : null;
  const { currentDueDate, ...fields } = updates;
  if (currentDueDate !== undefined) {
    if (!open) throw new ReminderChanged('只可调整未完成期次的到期日');
    if (task.type !== 'generic' || !fields.config || !('rule' in fields.config) ||
        !isValidDateKey(currentDueDate) || fields.config.rule.anchorDate !== currentDueDate) {
      throw new Error('请核对本期到期日');
    }
  }
  if (open && 'rule' in task.config && fields.config && 'rule' in fields.config &&
      fields.config.rule.anchorDate === open.dueDate && open.dueDate !== task.config.rule.anchorDate) {
    // The editor displays the current due date. Echoing that display value
    // does not rewrite the initial anchor of the series.
    fields.config = { ...fields.config, rule: { ...fields.config.rule, anchorDate: task.config.rule.anchorDate } };
  }
  const next = {
    ...task,
    ...fields,
    name: updates.name?.trim() || task.name,
    updatedAt: nowIso(),
  };
  writeCycleRow(
    `UPDATE reminder_tasks SET name = ?, enabled = ?, timezone = ?, config = ?, updated_at = ? WHERE id = ?`,
    [next.name, next.enabled ? 1 : 0, next.timezone, JSON.stringify(next.config), next.updatedAt, id],
  );
  if (updates.config && open) {
    if (next.type === 'generic') refreshGenericEdit(next, open, (task.config as GenericReminderConfig).rule, currentDueDate);
    else if (next.type === 'credit_card') resetOpenCreditCardCycle(next, open, next.config as CreditCardConfig);
    else refreshOpenCycleDeliveries(next, open);
  }
  const saved = getReminderTask(id, userId);
  const cycle = saved?.currentCycle;
  if (saved && previous && cycle && cycle.id === previous.cycle.id
    && (cycle.status === 'pending' || cycle.status === 'expired')
    && (updates.config || updates.name || updates.timezone || updates.enabled === true)) {
    recordCycleEdit({ userId, taskId: id, cycleId: cycle.id, enabled: saved.enabled,
      before: cycleNotices(task, previous.cycle), after: cycleNotices(saved, cycle) });
  }
  return saved;
}

function deleteReminderTaskRecord(id: string, userId: string): boolean {
  const task = getTaskInternal(id);
  if (!task || task.userId !== userId) return false;
  run('DELETE FROM reminder_deliveries WHERE task_id = ?', [id]);
  run('DELETE FROM reminder_audit_logs WHERE task_id = ?', [id]);
  run('DELETE FROM reminder_cycles WHERE task_id = ?', [id]);
  writeCycleRow('DELETE FROM reminder_tasks WHERE id = ? AND user_id = ?', [id, userId]);
  if (queryOne(
    `SELECT 1 FROM reminder_deliveries WHERE task_id = ?
     UNION ALL SELECT 1 FROM reminder_audit_logs WHERE task_id = ?
     UNION ALL SELECT 1 FROM reminder_cycles WHERE task_id = ?
     LIMIT 1`, [id, id, id],
  )) throw new Error('周期记录未完整删除');
  return true;
}

export function deleteReminderTask(id: string, userId: string): boolean {
  return withPersistenceTransaction(() => deleteReminderTaskRecord(id, userId));
}

export function deleteReminderTasksByUser(userId: string): number {
  return withPersistenceTransaction(() => {
    const ids = queryAll<{ id: string }>('SELECT id FROM reminder_tasks WHERE user_id = ?', [userId]);
    for (const item of ids) {
      if (!deleteReminderTaskRecord(item.id, userId)) throw new Error('周期任务未完整删除');
    }
    return ids.length;
  });
}

function followingCycle(task: ReminderTask, cycle: ReminderCycle, completedDate: string) {
  if (task.type === 'generic') return nextGenericCycle(task.config as GenericReminderConfig, cycle, completedDate);
  if (task.type === 'sim') {
    const due = addDays(completedDate, (task.config as SimConfig).intervalDays);
    return { key: completedDate + ':' + due, start: completedDate, due };
  }
  const card = task.config as CreditCardConfig;
  const start = addMonths(cycle.periodStart, 1);
  const date = parseDate(start);
  const month = date.getUTCMonth() + card.paymentMonthOffset;
  const due = monthDate(date.getUTCFullYear() + Math.floor(month / 12), month % 12, card.paymentDay);
  return { key: start.slice(0, 7), start, due };
}

export function completeReminderCycle(
  taskId: string,
  userId: string,
  cycleId: string,
  completedDate: string,
  note?: string,
): ReminderTaskSummary | null {
  const task = getTaskInternal(taskId);
  const cycle = getCycleInternal(cycleId);
  if (!task || task.userId !== userId || !cycle || cycle.taskId !== taskId) return null;
  if (!isValidDateKey(completedDate)) throw new Error('完成日期格式不正确');
  if (cycle.status !== 'completed') {
    const next = followingCycle(task, cycle, completedDate);
    const now = nowIso();
    if (next) {
      // The current-cycle query sorts by created_at, then insertion order.
      if (now < cycle.createdAt) throw new Error('系统时间早于本期创建时间，请校准后重试');
      if (!isValidDateKey(next.start) || !isValidDateKey(next.due)) throw new Error('下一期日期超出范围');
      // A changed anchor can leave an old key. Reusing a row would stop the series.
      if (queryOne('SELECT 1 FROM reminder_cycles WHERE task_id = ? AND (cycle_key = ? OR due_date = ?)', [taskId, next.key, next.due])) {
        throw new Error('下一期与已有周期重复，请核对实际完成日期');
      }
    }
    const completedAt = new Date(`${completedDate}T12:00:00+08:00`).toISOString();
    writeCycleRow(
      `UPDATE reminder_cycles SET status = 'completed', completed_at = ?, completed_note = ?, updated_at = ? WHERE id = ?`,
      [completedAt, note?.trim() || null, nowIso(), cycle.id],
    );
    writeCycleRow(
      `INSERT INTO reminder_audit_logs (id, task_id, cycle_id, action, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [uuidv4(), task.id, cycle.id, 'completed', note?.trim() || null, nowIso()],
    );

    if (next) createCycle(task, next.key, next.start, next.due, undefined, now);
  }
  return getReminderTask(taskId, userId);
}

export function reopenReminderCycle(taskId: string, userId: string, cycleId: string): ReminderTaskSummary | null {
  const task = getTaskInternal(taskId);
  const cycle = getCycleInternal(cycleId);
  if (!task || task.userId !== userId || !cycle || cycle.taskId !== taskId) return null;
  if (cycle.status !== 'completed' || readCurrentReminderSource(userId, taskId)?.cycle.id !== cycleId) return null;
  const status: ReminderCycleStatus = cycle.dueDate < todayInTimezone(task.timezone) ? 'expired' : 'pending';
  writeCycleRow(
    `UPDATE reminder_cycles SET status = ?, completed_at = NULL, completed_note = NULL, updated_at = ? WHERE id = ?`,
    [status, nowIso(), cycleId],
  );
  writeCycleRow(
    `INSERT INTO reminder_audit_logs (id, task_id, cycle_id, action, note, created_at) VALUES (?, ?, ?, 'reopened', NULL, ?)`,
    [uuidv4(), taskId, cycleId, nowIso()],
  );
  // A one-off task can change offsets, date, or clock between completion and
  // reopening. The previous configuration is no longer the source of truth.
  const previous = queryAll<{ reminder_type: string; scheduled_date: string }>(
    'SELECT reminder_type, scheduled_date FROM reminder_deliveries WHERE task_id=? AND cycle_id=?',
    [taskId, cycleId],
  );
  const open = ensureCurrentCycle(task);
  if (open.id !== cycleId || (open.status !== 'pending' && open.status !== 'expired')) {
    throw new Error('恢复周期状态失败');
  }
  refreshOpenCycleDeliveries(task, open);
  recordCycleEdit({
    userId, taskId, cycleId, enabled: task.enabled,
    before: previous.map(row => cycleNotice(task, cycle, row.reminder_type, row.scheduled_date, false)),
    after: cycleNotices(task, open),
  });
  return getReminderTask(taskId, userId);
}

export function getReminderHistory(taskId: string, userId: string): ReminderCycle[] {
  const task = getTaskInternal(taskId);
  if (!task || task.userId !== userId) return [];
  return queryAll<any>('SELECT * FROM reminder_cycles WHERE task_id = ? ORDER BY period_start DESC', [taskId]).map(rowToCycle);
}

export function getDueReminders(now = new Date()): DueReminder[] {
  const tasks = queryAll<any>(`SELECT * FROM reminder_tasks WHERE enabled = 1`).map(rowToTask);
  const result: DueReminder[] = [];
  for (const task of tasks) {
    const today = todayInTimezone(task.timezone, now);
    const cycle = ensureCurrentCycle(task, today);
    if (cycle.status !== 'pending' && cycle.status !== 'expired') continue;
    const wanted = currentOccurrences(task, cycle);
    const rows = queryAll<any>(
      `SELECT * FROM reminder_deliveries
       WHERE task_id = ? AND cycle_id = ? AND scheduled_date <= ? AND sent_at IS NULL
       AND status IN ('pending', 'failed') AND (next_retry_at IS NULL OR next_retry_at <= ?)
       AND attempts IN (0, 1, 2) ORDER BY scheduled_date ASC`,
      [task.id, cycle.id, today, now.toISOString()],
    );
    for (const row of rows) {
      const delivery = rowToDelivery(row);
      if (!canAttemptDelivery(delivery) || !wanted.has(occurrenceKey(delivery.reminderType, delivery.scheduledDate))) continue;
      const scheduledToday = delivery.scheduledDate === today;
      if (scheduledToday && !isReminderTimeDue(task, now)) continue;
      result.push({ ...delivery, task, cycle, delayed: delivery.scheduledDate < today });
    }
  }
  return result;
}

/** Targeted, read-only lookup for an already queued occurrence. Never advances a cycle. */
export function readCurrentReminderSource(userId: string, taskId: string) {
  const task = queryOne('SELECT * FROM reminder_tasks WHERE id = ? AND user_id = ?', [taskId, userId]);
  if (!task) return null;
  const cycle = queryOne('SELECT * FROM reminder_cycles WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', [taskId]);
  return cycle ? { task: rowToTask(task), cycle: rowToCycle(cycle) } : null;
}

// All saved cycles, with the same latest-cycle ordering; never creates cycles or deliveries.
export function readReminderProjectionSources(userId: string, currentOnly = false): Array<{ task: ReminderTask; cycle: ReminderCycle | null; current: boolean }> {
  return queryAll<any>('SELECT * FROM reminder_tasks WHERE user_id = ? ORDER BY id', [userId]).flatMap<{ task: ReminderTask; cycle: ReminderCycle | null; current: boolean }>(row => {
    const task = rowToTask(row);
    const cycles = queryAll<any>(`SELECT * FROM reminder_cycles WHERE task_id = ? ORDER BY created_at DESC, rowid DESC${currentOnly ? ' LIMIT 1' : ''}`, [task.id]);
    return cycles.length ? cycles.map((cycle, index) => ({ task, cycle: rowToCycle(cycle), current: index === 0 })) : [{ task, cycle: null, current: true }];
  });
}

export function claimDelivery(id: string, previousAttempts?: number): boolean {
  const row = queryOne<any>('SELECT * FROM reminder_deliveries WHERE id=?', [id]);
  if (!row || !canAttemptDelivery(rowToDelivery(row))) return false;
  const task = getTaskInternal(row.task_id);
  if (!task?.enabled) return false;
  const cycle = readCurrentCycle(task);
  if (cycle.id !== row.cycle_id || (cycle.status !== 'pending' && cycle.status !== 'expired')) return false;
  if (!currentOccurrences(task, cycle).has(occurrenceKey(row.reminder_type, row.scheduled_date))) return false;
  const changed = run(
    `UPDATE reminder_deliveries SET status = 'sending', attempts = attempts + 1, updated_at = ?
     WHERE id = ? AND status IN ('pending', 'failed') AND attempts IN (0, 1, 2) AND sent_at IS NULL
       AND (? IS NULL OR attempts=?)`,
    [nowIso(), id, previousAttempts ?? null, previousAttempts ?? null],
  );
  return changed > 0;
}

/** Pure, owner-scoped diagnostic read; never creates cycles or delivery records. */
export function readReminderDeliveries(userId: string, taskId: string | undefined, limit = 20) {
  return queryAll<any>(
    `SELECT d.id,d.task_id,d.cycle_id,d.status,d.attempts,d.scheduled_date,d.next_retry_at,d.sent_at,d.last_error
     FROM reminder_deliveries d
       JOIN reminder_tasks t ON t.id=d.task_id
       JOIN reminder_cycles c ON c.id=d.cycle_id AND c.task_id=t.id
     WHERE t.user_id=? AND (? IS NULL OR d.task_id=?) ORDER BY d.created_at DESC LIMIT ?`,
    [userId, taskId || null, taskId || null, Math.min(Math.max(limit, 1), 100)],
  );
}

export function markDeliverySent(id: string, attempt?: number): boolean {
  return run(`UPDATE reminder_deliveries SET status = 'sent', sent_at = ?, updated_at = ?
    WHERE id = ? AND status = 'sending' AND sent_at IS NULL AND (? IS NULL OR attempts=?)`,
  [nowIso(), nowIso(), id, attempt ?? null, attempt ?? null]) === 1;
}

export function markDeliveryFailed(id: string, error: string, attempt?: number): boolean {
  const retryAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  return run(
    `UPDATE reminder_deliveries SET status = 'failed', last_error = ?, next_retry_at = ?, updated_at = ?
     WHERE id = ? AND status = 'sending' AND sent_at IS NULL AND (? IS NULL OR attempts=?)`,
    [error.slice(0, 500), retryAt, nowIso(), id, attempt ?? null, attempt ?? null],
  ) === 1;
}

// Use a stopped, isolated copy. Older scans and summaries select by cycle ID
// alone. Even a disabled task can be re-enabled after a rollback.
export function inspectCycleDeliveryRollback() {
  const rows = queryAll<any>(
    `SELECT d.*,c.task_id AS owner FROM reminder_deliveries d LEFT JOIN reminder_cycles c ON c.id=d.cycle_id`);
  let changed = 0, uncertain = 0;
  const current = new Map<string, { id: string; points: Set<string> }>();
  for (const row of rows) {
    if (row.task_id !== row.owner || !consistentDelivery(rowToDelivery(row))) {
      uncertain++;
      continue;
    }
    let open = current.get(row.task_id);
    if (!open) {
      const task = getTaskInternal(row.task_id);
      if (!task) { uncertain++; continue; }
      const cycle = readCurrentCycle(task);
      open = { id: cycle.id, points: currentOccurrences(task, cycle) };
      current.set(task.id, open);
    }
    if (open.id === row.cycle_id && !open.points.has(occurrenceKey(row.reminder_type, row.scheduled_date))) changed++;
  }
  return { compatible: changed + uncertain === 0, changed, uncertain };
}

export function getReminderStats(userId: string, items = listReminderTasks(userId, 'read')): { total: number; active: number; dueSoon: number; expired: number } {
  const now = new Date();
  const windows = new Map<string, { today: string; soon: string }>();
  function dueSoon(item: ReminderTaskSummary): boolean {
    if (!item.enabled || item.currentCycle?.status !== 'pending') return false;
    let range = windows.get(item.timezone);
    if (!range) {
      const today = todayInTimezone(item.timezone, now);
      range = { today, soon: addDays(today, 7) };
      windows.set(item.timezone, range);
    }
    return item.currentCycle.dueDate >= range.today && item.currentCycle.dueDate <= range.soon;
  }
  return {
    total: items.length,
    active: items.filter(item => item.enabled && item.currentCycle?.status === 'pending').length,
    dueSoon: items.filter(dueSoon).length,
    expired: items.filter(item => item.currentCycle?.status === 'expired').length,
  };
}

export function exportUserReminderData(userId: string): { tasks: ReminderTask[]; cycles: ReminderCycle[] } {
  const tasks = queryAll<any>('SELECT * FROM reminder_tasks WHERE user_id = ?', [userId]).map(rowToTask);
  const taskIds = new Set(tasks.map(task => task.id));
  const cycles = queryAll<any>('SELECT * FROM reminder_cycles ORDER BY created_at, rowid').map(rowToCycle).filter(cycle => taskIds.has(cycle.taskId));
  return { tasks, cycles };
}

export function exportReminderDb(): Buffer {
  assertPersistenceReady();
  return Buffer.from(db.export());
}

export function restoreUserReminderData(
  userId: string,
  data: { tasks?: ReminderTask[]; cycles?: ReminderCycle[] },
  mode: 'merge' | 'replace',
): { tasks: number; cycles: number } {
  return runAdmittedContinuation(() => withPersistenceTransaction(() => {
    if (mode === 'replace') deleteReminderTasksByUser(userId);
    const acceptedTaskIds = new Set<string>();
    const changedTaskIds = new Set<string>();
    let tasks = 0;
    let cycles = 0;
    for (const task of data.tasks || []) {
      const id = String(task.id);
      if (!id) continue;
      const existing = getTaskInternal(id);
      if (existing) {
        if (existing.userId === userId) acceptedTaskIds.add(id);
        continue;
      }
      writeCycleRow(
        `INSERT INTO reminder_tasks (id, user_id, type, name, enabled, timezone, config, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, userId, task.type, task.name, task.enabled ? 1 : 0, task.timezone || 'Asia/Shanghai',
          JSON.stringify(task.config), task.createdAt || nowIso(), task.updatedAt || nowIso()],
      );
      acceptedTaskIds.add(id);
      changedTaskIds.add(id);
      tasks++;
    }
    for (const cycle of data.cycles || []) {
      if (!acceptedTaskIds.has(cycle.taskId) || queryOne('SELECT id FROM reminder_cycles WHERE id = ?', [cycle.id])) continue;
      writeCycleRow(
        `INSERT INTO reminder_cycles (id, task_id, cycle_key, period_start, due_date, status, completed_at, completed_note, created_at, updated_at, planned_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [cycle.id, cycle.taskId, cycle.cycleKey, cycle.periodStart, cycle.dueDate, cycle.status, cycle.completedAt,
          cycle.completedNote, cycle.createdAt || nowIso(), cycle.updatedAt || nowIso(), cycle.plannedDate && isValidDateKey(cycle.plannedDate) ? cycle.plannedDate : null],
      );
      changedTaskIds.add(cycle.taskId);
      cycles++;
    }
    for (const taskId of acceptedTaskIds) {
      const task = getTaskInternal(taskId);
      if (!task || task.userId !== userId) throw new Error('恢复周期任务失败');
      const current = ensureCurrentCycle(task);
      // Personal exports intentionally omit the local journal. Bind only the
      // affected tasks to this restore, without trusting any imported marker.
      if (changedTaskIds.has(taskId)) writeCycleRow(
        `INSERT INTO reminder_audit_logs (id, task_id, cycle_id, action, note, created_at)
         VALUES (?, ?, ?, 'restored', NULL, ?)`, [uuidv4(), taskId, current.id, nowIso()],
      );
      for (const item of cycleReminderDates(task, current)) createDelivery(task, current, item.type, item.date);
    }
    return { tasks, cycles };
  }));
}

/** Changes this cycle's working date without moving its deadline or future rule. */
export function setCyclePlannedDate(cycleId: string, userId: string, date: string | null): ReminderTaskSummary {
  return withPersistenceTransaction(()=>setCyclePlannedDateRecord(cycleId,userId,date));
}
function setCyclePlannedDateRecord(cycleId:string,userId:string,date:string|null):ReminderTaskSummary {
  if (date !== null && !isValidDateKey(date)) throw new Error('安排日期格式不正确');
  const cycle = getCycleInternal(cycleId);
  const task = cycle && getTaskInternal(cycle.taskId);
  if (!cycle || !task || task.userId !== userId) throw new Error('周期事项不存在或无权访问');
  if (!['pending', 'expired'].includes(cycle.status)) throw new Error('只能调整尚未完成周期的安排日期');
  run('UPDATE reminder_cycles SET planned_date = ?, updated_at = ? WHERE id = ?', [date, nowIso(), cycleId]);
  if((cycle.plannedDate||null)!==date)recordActivityEvent(userId,'task_rescheduled',task.id,{from:cycle.plannedDate||cycle.dueDate,to:date||cycle.dueDate,instanceId:cycle.id,type:'reminder',origin:activityOrigin.getStore()||'manual'});
  return getReminderTask(task.id, userId)!;
}
