import { createHash, randomUUID } from 'node:crypto';
import type { DeliveryReceipt } from '../src/utils/notification-receipt.js';
import { inAppEvidence } from './notification-in-app.js';
import { browserEvidence } from './notification-browser.js';
import { applyControl, controlView, maxNotificationAttempts } from './notification-controls.js';
import type { NotificationChannel, NotificationStatus, CycleRevision } from './activity-store.js';

// One conditional row update per boundary. The complete, capped history and
// decision move with the parent, including when persisted by the legacy engine.
const maximum = maxNotificationAttempts;
const minute = 60_000;
const leaseDuration = 2 * minute;
const retryHorizon = 24 * 60 * minute;
const after = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();

type Gate = 'claimed' | 'submitting' | 'retry' | 'requested' | 'uncertain' | 'review' | 'expired'
  | 'browser_held' | 'paused' | 'paused_uncertain' | 'reviewed' | 'imported' | 'imported_browser';
type Final = 'accepted' | 'not_submitted' | 'rejected' | 'unknown' | 'suppressed';
interface Attempt {
  attemptId: string;
  number: number;
  startedAt: string;
  leaseUntil: string;
  submittedAt: string | null;
  endedAt: string | null;
  outcome: 'active' | Final;
  nextRetryAt: string | null;
  lateAcceptedAt?: string;
  fingerprint?: string;
  direct?: true;
}
export interface NotificationLease {
  readonly deliveryId: string;
  readonly userId: string;
  readonly attemptId: string;
}
export interface NotificationAttemptRow {
  updated_at: string; scheduled_at: string; quiet_until: string | null; retry_requested_at: string | null;
  attempt_control: string | null; receipt_archive: string | null;
  read_at?: string | null; popup_due_at?: string | null; archived_status?: string | null;
  id: string; user_id: string; channel: NotificationChannel; status: NotificationStatus;
  kind: string; source_type: string; attempts: number; max_attempts: number;
  next_retry_at: string | null; created_at: string; sent_at: string | null;
  attempt_log: string | null; attempt_gate: Gate | null;
  attempt_deadline: string | null; lease_until: string | null;
}

type Row = NotificationAttemptRow;
type Query = (sql: string, params: unknown[]) => Row[];
type Update = (sql: string, params: unknown[]) => number;
const active = (row: Row) => row.attempt_gate === 'claimed' || row.attempt_gate === 'submitting';
const messageId = (row: Row) => '<' + createHash('sha256').update(JSON.stringify([row.user_id, row.id])).digest('hex') + '@notify.orbit.invalid>';

// A downgraded consumer must see no claimable work, even after a crash. Only
// this module may interpret a suppressed row as in flight or ready to retry.
export const readyForClaim = `((status IN ('pending','failed') AND attempt_gate IS NULL) OR
  (status='suppressed' AND attempt_gate IN ('retry','requested','uncertain')))`;
export const statusProjection = `CASE WHEN status<>'suppressed' THEN status
  WHEN attempt_gate IN ('claimed','submitting') THEN 'sending'
  WHEN attempt_gate IN ('retry','uncertain') THEN 'failed'
  WHEN attempt_gate IN ('browser_held','imported_browser') THEN 'sent'
  WHEN attempt_gate='requested' THEN 'pending' ELSE status END`;

export function projectedStatus(row: Row): NotificationStatus {
  if (row.status !== 'suppressed') return row.status;
  if (row.attempt_gate === 'imported_browser' || row.attempt_gate === 'browser_held') return 'sent';
  if (active(row)) return 'sending';
  if (row.attempt_gate === 'retry' || row.attempt_gate === 'uncertain') return 'failed';
  return row.attempt_gate === 'requested' ? 'pending' : row.status;
}

function attempts(row: Row): Attempt[] {
  if (row.attempt_log === null) return [];
  const log: Attempt[] = JSON.parse(row.attempt_log);
  if (!Array.isArray(log) || log.length > maximum || log.length > row.attempts ||
      log.some((a, i) => !a?.attemptId || a.number !== row.attempts - log.length + 1 + i ||
        (a.outcome === 'active') !== (i === log.length - 1 && active(row)))) {
    throw new Error('通知投递历史与当前记录不一致');
  }
  return log;
}

function uncertainRetry(row: Row, log: Attempt[], at: string, deadline: string) {
  // Never automatically repeat report/owner mail or a legacy submission
  // without the original recipient and content binding.
  if (row.channel !== 'email' || !log.at(-1)?.fingerprint || row.kind === 'daily_report' ||
      ['daily_report', 'dot_daily', 'manual_digest'].includes(row.source_type) ||
      row.attempts >= row.max_attempts || row.attempts >= maximum || log.some(a => a.outcome === 'unknown')) return null;
  const jitter = createHash('sha256').update(row.id).digest().readUInt32BE() % 30_001;
  const due = after(at, 5 * minute + jitter);
  return due < deadline ? due : null;
}

function knownRetry(row: Row, at: string, deadline: string) {
  if (row.attempts >= row.max_attempts || row.attempts >= maximum) return null;
  const due = after(at, [5, 30, 120][Math.min(row.attempts - 1, 2)] * minute);
  return due < deadline ? due : null;
}

export function projectReceipt(row: Row, now: string) {
  if (row.channel === 'push') throw new Error('手机推送使用设备回执');
  const history = attempts(row);
  const accepted = history.find(a => a.outcome === 'accepted' || a.lateAcceptedAt);
  return {
    deliveryId: row.id, channel: row.channel, ...controlView(row, now),
    createdAt: row.created_at, queuedAt: row.attempt_gate === 'imported' || row.attempt_gate === 'imported_browser' ? null : row.created_at,
    deadline: row.attempt_deadline,
    acceptedAt: accepted?.lateAcceptedAt ?? accepted?.endedAt ?? null,
    acceptedBy: accepted ? (row.channel === 'email' ? 'smtp' : row.channel) : null,
    ...browserEvidence(row),
    ...(row.channel === 'in_app' ? inAppEvidence(row) : {}),
    previousAttempts: row.attempts - history.length,
    attempts: history.map(({ number, startedAt, leaseUntil, submittedAt, endedAt, outcome, nextRetryAt, lateAcceptedAt }) =>
      ({ number, startedAt, leaseUntil, submittedAt, endedAt, outcome, nextRetryAt, lateAcceptedAt: lateAcceptedAt ?? null })),
  } satisfies DeliveryReceipt;
}

export class NotificationAttempts {
  constructor(private readonly query: Query, private readonly update: Update) {}

  private get(id: string, userId: string) {
    return this.query("SELECT * FROM notification_deliveries WHERE id=? AND user_id=? AND channel IN ('email','in_app','browser')",
      [id, userId])[0];
  }

  control(id: string, userId: string, command: unknown, at: string) {
    const row = this.get(id, userId);
    return !!row && applyControl(row, command, at, this.update);
  }

  receipt(id: string, userId: string) {
    const row = this.get(id, userId);
    return row ? projectReceipt(row, new Date().toISOString()) : null;
  }

  claim(id: string, userId: string, at: string, due: string, revision?: CycleRevision, direct = false): NotificationLease | null {
    const row = this.get(id, userId);
    if (!row || row.sent_at !== null || row.attempts >= maximum ||
        !['pending','failed'].includes(projectedStatus(row)) || row.attempts >= row.max_attempts) return null;
    const deadline = row.attempt_deadline ?? after(at, retryHorizon);
    if (at >= deadline || (revision && revision.scheduledAt > at)) return null;
    const log = attempts(row);
    const entry: Attempt = { attemptId: randomUUID(), number: row.attempts + 1,
      startedAt: at, leaseUntil: after(at, leaseDuration), submittedAt: null, endedAt: null,
      outcome: 'active', nextRetryAt: null, ...(direct ? { direct: true } : {}) };
    const changed = this.update(
      `UPDATE notification_deliveries SET status='suppressed', attempts=attempts+1, quiet_until=NULL, updated_at=?,
         scheduled_at=COALESCE(?,scheduled_at), title=COALESCE(?,title), body=COALESCE(?,body),
         attempt_log=?, attempt_deadline=?, attempt_gate='claimed', lease_until=?, cycle_superseded_at=NULL
       WHERE id=? AND user_id=? AND attempts=? AND attempt_log IS ? AND ${due}`,
      [at, revision?.scheduledAt ?? null, revision?.title ?? null, revision?.body ?? null,
        JSON.stringify([...log, entry]), deadline, entry.leaseUntil, id, userId, row.attempts, row.attempt_log, at, at, at]);
    return changed === 1 ? { deliveryId: id, userId, attemptId: entry.attemptId } : null;
  }

  private current(lease: NotificationLease) {
    const row = this.get(lease.deliveryId, lease.userId);
    if (!row || !active(row) || row.status !== 'suppressed' || row.sent_at !== null) return null;
    const log = attempts(row);
    const last = log.at(-1);
    if (!last || lease.attemptId !== last.attemptId || last.outcome !== 'active') return null;
    return { row, log, last };
  }

  // The old synchronous helper is only valid for a claim it created itself.
  directClaim(id: string): NotificationLease | null {
    const row = this.query("SELECT * FROM notification_deliveries WHERE id=? AND attempt_gate='claimed'", [id])[0];
    if (!row) return null;
    const last = attempts(row).at(-1);
    return last?.direct ? { deliveryId: id, userId: row.user_id, attemptId: last.attemptId } : null;
  }

  begin(lease: NotificationLease, fingerprint: string, at: string): string | null {
    const current = this.current(lease);
    if (!current) return null;
    const { row, log, last } = current;
    if (row.channel !== 'email' || row.attempt_gate !== 'claimed' || last.direct || at >= last.leaseUntil ||
        !row.attempt_deadline || at >= row.attempt_deadline || !fingerprint) return null;
    const previous = log.find(a => a.outcome === 'unknown');
    const binding = createHash('sha256').update(fingerprint).digest('hex');
    if (previous && previous.fingerprint !== binding) {
      this.finish(lease, 'not_submitted', at, '投递目标或内容已变化，请核对上次结果');
      return null;
    }
    last.submittedAt = at;
    last.fingerprint = binding;
    const changed = this.update(`UPDATE notification_deliveries SET attempt_gate='submitting',attempt_log=?,updated_at=?
       WHERE id=? AND user_id=? AND status='suppressed' AND attempt_gate='claimed' AND attempt_log IS ? AND sent_at IS NULL`,
      [JSON.stringify(log), at, row.id, row.user_id, row.attempt_log]);
    return changed === 1 ? messageId(row) : null;
  }

  // Expiry alone does not invalidate proof of acceptance. Only the same
  // submission, still last and unresolved, can cancel an unsent replay.
  private lateAcceptance(lease: NotificationLease, at: string) {
    const row = this.get(lease.deliveryId, lease.userId);
    if (!row || row.channel !== 'email' || row.status !== 'suppressed' || row.sent_at !== null ||
        (row.attempt_gate !== 'uncertain' && row.attempt_gate !== 'review' &&
         row.attempt_gate !== 'paused_uncertain' && row.attempt_gate !== 'reviewed')) return false;
    const log = attempts(row);
    const last = log.at(-1);
    if (!last || last.attemptId !== lease.attemptId || last.outcome !== 'unknown' ||
        !last.submittedAt || last.lateAcceptedAt) return false;
    last.lateAcceptedAt = at;
    return this.update(`UPDATE notification_deliveries SET status='sent', sent_at=?, attempt_gate=NULL, attempt_log=?,
        next_retry_at=NULL, quiet_until=NULL, last_error=NULL, updated_at=?
      WHERE id=? AND user_id=? AND status='suppressed' AND sent_at IS NULL AND attempt_gate=? AND attempt_log IS ?`,
      [at, JSON.stringify(log), at, row.id, row.user_id, row.attempt_gate, row.attempt_log]) === 1;
  }

  finish(lease: NotificationLease, outcome: Final, at: string, reason?: string, interrupted = false): boolean {
    const current = this.current(lease);
    if (!current) return outcome === 'accepted' && this.lateAcceptance(lease, at);
    const { row, last, log } = current;
    const deadline = row.attempt_deadline;
    if (!deadline) return false;
    const submitted = row.attempt_gate === 'submitting';
    if (outcome === 'accepted') {
      if (row.channel === 'email' && !submitted) return false;
    } else if (submitted !== (outcome === 'rejected' || outcome === 'unknown')) return false;
    const sent = outcome === 'accepted';
    let gate: Gate | null = null;
    let next: string | null = null;
    if (!sent) {
      if (log.some(a => a.outcome === 'unknown')) {
        gate = 'review';
      } else if (outcome === 'unknown') {
        next = uncertainRetry(row, log, at, deadline);
        gate = next ? 'uncertain' : 'review';
      } else if (outcome !== 'suppressed' && row.source_type !== 'manual_digest' && row.kind !== 'manual_daily_digest') {
        gate = at < deadline ? 'retry' : 'expired';
        if (gate === 'retry') {
          next = interrupted ? row.next_retry_at : knownRetry(row, at, deadline);
          // NULL on a claimable row means "due now", never "outside the horizon".
          if (!interrupted && !next && row.attempts < row.max_attempts && row.attempts < maximum) gate = 'expired';
        }
      }
    }
    last.outcome = outcome;
    last.endedAt = at;
    last.nextRetryAt = next;
    const error = sent ? null : gate === 'review' ? '上次提交结果不明，请核对'
      : gate === 'uncertain' ? '上次提交结果不明，等待有限重试'
      : gate === 'expired' ? '已超过投递截止时间' : reason?.slice(0, 800) || '投递未完成';
    return this.update(`UPDATE notification_deliveries SET status=?,attempt_gate=?,attempt_log=?,lease_until=NULL,
          sent_at=?, next_retry_at=?, quiet_until=NULL, last_error=?, updated_at=?
        WHERE id=? AND user_id=? AND status='suppressed' AND attempt_gate=? AND attempt_log IS ? AND sent_at IS NULL`,
      [sent ? 'sent' : 'suppressed', gate, JSON.stringify(log), sent ? at : null, next, error,
        at, row.id, row.user_id, row.attempt_gate, row.attempt_log]) === 1;
  }

  recover(at: string, restart = false) {
    // This application owns a single writer. On a cold open there cannot be
    // any live leases from the prior process, even if the clock went back.
    if (restart) {
      this.update(`UPDATE notification_deliveries SET status='suppressed',attempt_gate='review',
        next_retry_at=NULL,last_error='旧版在途邮件缺少提交证据，请核对',updated_at=?
        WHERE status='sending' AND channel='email' AND attempt_gate IS NULL AND sent_at IS NULL`, [at]);
      this.update(`UPDATE notification_deliveries SET status='failed',next_retry_at=?
        WHERE status='sending' AND channel IN ('in_app','browser') AND attempt_gate IS NULL AND sent_at IS NULL`, [at]);
    }
    const rows = this.query(`SELECT * FROM notification_deliveries WHERE status='suppressed'
       AND attempt_gate IN ('claimed','submitting') AND sent_at IS NULL
       ${restart ? '' : 'AND lease_until <= ?'}`, restart ? [] : [at]);
    for (const row of rows) {
      const last = attempts(row).at(-1);
      if (!last) throw new Error('通知缺少领取记录');
      this.finish({ deliveryId: row.id, userId: row.user_id, attemptId: last.attemptId },
        row.attempt_gate === 'submitting' ? 'unknown' : 'not_submitted', at, 'process_interrupted', true);
    }
    this.update(`UPDATE notification_deliveries SET attempt_gate=CASE WHEN attempt_gate IN ('uncertain','paused_uncertain') THEN 'review' ELSE 'expired' END,
        next_retry_at=NULL,quiet_until=NULL,last_error=CASE WHEN attempt_gate IN ('uncertain','paused_uncertain')
          THEN '已超过重试截止时间，请核对上次提交' ELSE '已超过投递截止时间' END,updated_at=?
      WHERE status='suppressed' AND attempt_gate IN ('uncertain','retry','requested','paused','paused_uncertain') AND attempt_deadline<=? AND sent_at IS NULL`,
      [at, at]);
  }

  request(id: string, userId: string, at: string, confirmed: boolean) {
    const row = this.get(id, userId);
    if (!row || projectedStatus(row) !== 'failed' || row.sent_at || row.attempts >= maximum ||
        (row.attempt_deadline && at >= row.attempt_deadline) || row.attempt_gate === 'uncertain') return false;
    if (row.source_type === 'manual_digest' || row.kind === 'manual_daily_digest') return false;
    const report = row.kind === 'daily_report' || row.source_type === 'daily_report' || row.source_type === 'dot_daily';
    if (report && (confirmed !== true || row.kind !== 'daily_report' || row.channel !== 'email' ||
        !['daily_report','dot_daily'].includes(row.source_type))) return false;
    if (attempts(row).some(a => a.outcome === 'unknown')) return false;
    return this.update(`UPDATE notification_deliveries SET status='suppressed', attempt_gate='requested',
        max_attempts=MAX(max_attempts,attempts+1),next_retry_at=NULL,quiet_until=NULL,last_error=NULL,
        retry_requested_at=?,updated_at=? WHERE id=? AND user_id=? AND attempt_gate IS ? AND status=? AND sent_at IS NULL`,
      [report && row.source_type === 'daily_report' ? at : null, at, id, userId, row.attempt_gate, row.status]) === 1;
  }
}
