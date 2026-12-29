import { createHash, randomUUID } from 'node:crypto';
import type { NotificationAttemptRow as Row } from './notification-attempts.js';

export const maxNotificationAttempts = 12;

type Action = 'pause' | 'resume' | 'review';
type Review = { result: 'observed' | 'stop'; at: string };
type Command = {
  revision: string;
  confirm: true;
  action: Action;
  acceptDuplicate?: boolean;
  result?: Review['result'];
};
interface Decision {
  change: string;
  missingOccurrence?: boolean;
  pausedAt?: string;
  resumedAt?: string;
  prior?: 'pending' | 'failed' | 'retry' | 'requested' | 'uncertain';
  review?: Review;
}

export function validControl(value: unknown): value is Command {
  if (typeof value !== 'object' || !value || Array.isArray(value)) return false;
  const { revision, confirm, action, result } = value as Partial<Command>;
  if (confirm !== true || typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision)) return false;
  if (action === 'review') return result === 'observed' || result === 'stop';
  return (action === 'pause' || action === 'resume') && result === undefined;
}

function decision(row: Row): Decision | null {
  return row.attempt_control ? JSON.parse(row.attempt_control) : null;
}

export function heldOccurrenceMissing(row: Row): boolean {
  return Boolean(decision(row)?.missingOccurrence);
}

export function changeHeldOccurrence(row: Row, missing: boolean): string {
  const captured = decision(row);
  if (!captured?.prior) throw new Error('通知缺少暂停状态');
  return JSON.stringify({ ...captured, missingOccurrence: missing, change: randomUUID() });
}

function revision(row: Row) {
  // An optimistic revision, never an authorization credential. Include the
  // control change ID to distinguish a pause/resume at one clock instant.
  return createHash('sha256').update(JSON.stringify([row.user_id, row.id, row.status, row.attempt_gate,
    row.attempt_log, row.attempt_control, row.attempts, row.max_attempts, row.updated_at, row.scheduled_at,
    row.next_retry_at, row.quiet_until, row.attempt_deadline, row.retry_requested_at,
    row.read_at, row.popup_due_at, row.lease_until])).digest('hex');
}

function actions(row: Row, now: string): Action[] {
  if (row.sent_at || row.channel === 'push') return [];
  const gate = row.attempt_gate;
  const exhausted = row.attempts >= row.max_attempts || row.attempts >= maxNotificationAttempts ||
    (row.attempt_deadline !== null && row.attempt_deadline <= now);
  if (gate === 'review') return ['review'];
  if ((gate === 'paused_uncertain' || gate === 'paused') && heldOccurrenceMissing(row)) {
    return gate === 'paused_uncertain' ? ['review'] : [];
  }
  if (gate === 'paused_uncertain') return exhausted ? ['review'] : ['resume', 'review'];
  if (gate === 'uncertain') return exhausted ? ['review'] : ['pause', 'review'];
  if (exhausted) return [];
  if (gate === 'paused') return ['resume'];
  if (gate === 'retry' || gate === 'requested') return ['pause'];
  if (gate === null && (row.status === 'pending' || row.status === 'failed')) return ['pause'];
  return [];
}

export function controlView(row: Row, now: string) {
  const previous = decision(row);
  const available = actions(row, now);
  const imported = row.attempt_gate === 'imported' || row.attempt_gate === 'imported_browser';
  return {
    revision: revision(row), actions: available,
    missingOccurrence: previous?.missingOccurrence === true,
    requiresDuplicateConsent: row.attempt_gate === 'paused_uncertain' && available.includes('resume'),
    state: imported ? 'imported' : row.attempt_gate === 'paused_uncertain' ? 'paused'
      : row.attempt_gate === 'browser_held' ? 'sent' : row.attempt_gate ?? row.status,
    pausedAt: previous?.pausedAt ?? null, resumedAt: previous?.resumedAt ?? null,
    review: previous?.review ?? null, nextRetryAt: row.next_retry_at, quietUntil: row.quiet_until,
    importedHistory: imported ? readHistory(row.receipt_archive) : null,
  };
}

type Update = (sql: string, params: unknown[]) => number;
export function applyControl(row: Row, command: unknown, now: string, update: Update): boolean {
  if (!validControl(command) || revision(row) !== command.revision || !actions(row, now).includes(command.action)) return false;
  const previous = decision(row);
  const change: Decision = { ...previous, change: randomUUID() };
  let status = row.status;
  let gate = row.attempt_gate;
  if (command.action === 'pause') {
    const prior = row.attempt_gate ?? row.status;
    if (prior !== 'pending' && prior !== 'failed' && prior !== 'uncertain' && prior !== 'retry' && prior !== 'requested') return false;
    change.prior = prior;
    change.pausedAt = now;
    delete change.resumedAt;
    gate = prior === 'uncertain' ? 'paused_uncertain' : 'paused';
    status = 'suppressed';
  } else if (command.action === 'resume') {
    const prior = previous?.prior;
    if (!prior || status !== 'suppressed' || (gate === 'paused_uncertain') !== (prior === 'uncertain')) return false;
    if (prior === 'uncertain' && command.acceptDuplicate !== true) return false;
    if (prior === 'pending' || prior === 'failed') {
      gate = null;
      status = prior;
    } else {
      gate = prior;
    }
    change.resumedAt = now;
    delete change.prior;
  } else {
    // The owner can close an unresolved case. This is never a transport fact.
    gate = 'reviewed';
    status = 'suppressed';
    change.review = { result: command.result!, at: now };
    delete change.prior;
  }
  const reviewed = command.action === 'review' ? 1 : 0;
  return update(`UPDATE notification_deliveries SET status=?, attempt_gate=?, attempt_control=?, updated_at=?,
      next_retry_at=CASE WHEN ? THEN NULL ELSE next_retry_at END,
      quiet_until=CASE WHEN ? THEN NULL ELSE quiet_until END,
      last_error=CASE WHEN ? THEN '已由本人结束核对，不再补投' ELSE last_error END
    WHERE id=? AND user_id=? AND status=? AND attempt_gate IS ? AND attempt_control IS ? AND attempt_log IS ?
      AND updated_at=? AND sent_at IS NULL`, [status, gate, JSON.stringify(change), now, reviewed, reviewed, reviewed,
    row.id, row.user_id, row.status, row.attempt_gate, row.attempt_control, row.attempt_log, row.updated_at]) === 1;
}

// Account-level files are editable. Keep display-only history apart from the
// authoritative worker log, with no lease, binding, confirmation or control ID.
const validOutcomes = new Set(['active','not_submitted','rejected','unknown','accepted','suppressed']);
function instant(value: unknown): string | null {
  if (typeof value !== 'string' || value.length !== 24 || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString() === value ? value : null;
}
function readHistory(raw: unknown) {
  let rows = raw;
  if (typeof rows === 'string') {
    if (rows.length > 65536) return [];
    try { rows = JSON.parse(rows); } catch { return []; }
  }
  if (!Array.isArray(rows) || rows.length > maxNotificationAttempts) return [];
  return rows.flatMap(row => {
    if (!row || !Number.isInteger(row.number) || row.number < 1 || row.number > maxNotificationAttempts ||
        !validOutcomes.has(row.outcome) || !instant(row.startedAt)) return [];
    return [{ number: row.number, startedAt: instant(row.startedAt), leaseUntil: instant(row.leaseUntil),
      submittedAt: instant(row.submittedAt), endedAt: instant(row.endedAt), outcome: row.outcome,
      nextRetryAt: instant(row.nextRetryAt), lateAcceptedAt: instant(row.lateAcceptedAt) }];
  });
}

export function archivedAttempts(input: { receipt_archive?: unknown; attempt_log?: unknown }) {
  return JSON.stringify(readHistory(input.receipt_archive ?? input.attempt_log));
}

export function notificationForBackup(row: Row) {
  const { attempt_log, attempt_control, attempt_gate, retry_requested_at, lease_until, attempt_deadline,
    archived_status, receipt_archive, ...historical } = row;
  // Older importers and popup readers use only status and read_at. Preserve
  // the recorded handoff separately, without fabricating a user's read.
  const archived = row.channel === 'browser' && (row.status === 'sent' || attempt_gate === 'imported_browser' || attempt_gate === 'browser_held');
  return { ...historical, ...(archived ? { status: 'suppressed', archived_status: 'sent' } : {}),
    receipt_archive: archivedAttempts(row) };
}
