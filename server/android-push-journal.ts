import { randomInt, randomUUID } from 'node:crypto';
import { mayDispatch, ownerReview, ownerStopped } from './android-push-controls.js';

export interface PushDelivery {
  id: string; user_id: string; device_id: string; generation: string; schedule_id: string | null;
  expected_state: string | null; trigger_at: string; expires_at: string; kind: string;
  title: string; body: string; target_path: string; status: string; attempts: number;
  next_retry_at: string | null; error: string | null; receipt: string | null; created_at: string; sent_at: string | null;
  attempt_log: string | null; lease_until: string | null; attempt_control: string | null;
}

export const maxPushAttempts = 4;
const backoff = [15_000, 30_000, 60_000];
const leaseDuration = 120_000;
const runningFinalRetry = 'last_retry_active';
type Outcome = 'accepted' | 'not_submitted' | 'rejected' | 'unknown';
type Result = { outcome: 'accepted'; receipt: string } | { outcome: Exclude<Outcome, 'accepted'>; code: string };
interface Attempt {
  number: number;
  attemptId: string;
  fingerprint: string;
  limited: boolean;
  startedAt: string;
  leaseUntil: string;
  submittedAt: string | null;
  endedAt: string | null;
  lateAcceptedAt?: string;
  outcome: 'active' | Outcome;
  nextRetryAt: string | null;
  error: string | null;
}
export type PushLease = {
  id: string; userId: string; generation: string; attemptId: string; leaseUntil: string;
};

const invalidRegistration = new Set([
  'messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/installation-not-found',
]);
const rejected = new Set([
  ...invalidRegistration, 'messaging/server-unavailable', 'messaging/invalid-argument', 'messaging/invalid-payload',
  'messaging/invalid-options', 'messaging/payload-size-limit-exceeded', 'messaging/mismatched-credential',
  'messaging/authentication-error', 'messaging/message-rate-exceeded', 'messaging/device-message-rate-exceeded',
]);

// Only known categories, never arbitrary provider strings or payload fragments.
export function pushFailure(error: unknown) {
  const code = (error as { code?: unknown })?.code;
  if (code === 'configuration_missing' || code === 'configuration_invalid') {
    return { outcome: 'not_submitted', code, revoke: false } as const;
  }
  if (typeof code === 'string' && rejected.has(code)) {
    return { outcome: 'rejected', code, revoke: invalidRegistration.has(code) } as const;
  }
  return { outcome: 'unknown', code: 'transport_failure', revoke: false } as const;
}

const instant = (value: unknown) => typeof value === 'string' && value.length === 24 &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validReceipt = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const acceptedTime = (row: PushDelivery) =>
  row.status === 'sent' && validReceipt(row.receipt) && instant(row.sent_at) ? row.sent_at : null;

function consistentOutcome(a: Attempt) {
  switch (a.outcome) {
    case 'accepted':
    case 'active':
      return a.error === null && a.nextRetryAt === null;
    case 'rejected':
      return a.error !== null && rejected.has(a.error);
    case 'unknown':
      return a.error === 'transport_failure' || a.error === 'process_interrupted' || a.error === 'provider_timeout';
    case 'not_submitted':
      return a.error === 'configuration_missing' || a.error === 'configuration_invalid' ||
        a.error === 'expired' || a.error === 'quiet_hours' || a.error === 'process_interrupted';
    default:
      return false;
  }
}

function history(row: PushDelivery): Attempt[] | null {
  if (!Number.isInteger(row.attempts) || row.attempts < 0 || row.attempts > maxPushAttempts) return null;
  if (row.error === 'journal_invalid') return null;
  if (row.attempt_log === null) return row.lease_until === null ? [] : null;
  let log: Attempt[];
  try { log = JSON.parse(row.attempt_log); } catch { return null; }
  if (!Array.isArray(log) || !log.length || log.length > row.attempts) return null;
  const seen = new Set<string>();
  let needsLimit = log.length < row.attempts;
  for (const [index, a] of log.entries()) {
    const active = a?.outcome === 'active';
    if (!a || typeof a.attemptId !== 'string' || !a.attemptId || seen.has(a.attemptId) ||
        a.number !== row.attempts - log.length + index + 1 || !digest(a.fingerprint) ||
        a.limited !== needsLimit || (a.limited && index !== log.length - 1) ||
        (a.limited && index > 0 && a.fingerprint !== log[index - 1].fingerprint) ||
        !consistentOutcome(a) ||
        !instant(a.startedAt) || !instant(a.leaseUntil) || a.leaseUntil <= a.startedAt ||
        Date.parse(a.leaseUntil) - Date.parse(a.startedAt) > leaseDuration ||
        (a.submittedAt !== null && (!instant(a.submittedAt) || a.submittedAt < a.startedAt || a.submittedAt >= a.leaseUntil)) ||
        (a.nextRetryAt !== null && !instant(a.nextRetryAt)) ||
        (active ? index !== log.length - 1 || a.endedAt !== null : !instant(a.endedAt)) ||
        (!active && (a.submittedAt === null) !== (a.outcome === 'not_submitted')) ||
        (a.outcome === 'accepted' && (index !== log.length - 1 || !row.sent_at)) ||
        (a.lateAcceptedAt != null && (a.outcome !== 'unknown' || !instant(a.lateAcceptedAt) ||
          a.lateAcceptedAt !== row.sent_at || index !== log.length - 1))) return null;
    seen.add(a.attemptId);
    if (a.outcome === 'unknown') needsLimit = true;
  }
  const last = log.at(-1)!;
  if ((row.status === 'failed' || row.status === 'pending' || row.error === 'owner_paused') &&
      row.next_retry_at !== last.nextRetryAt) return null;
  return (last.outcome === 'active' ? last.leaseUntil : null) === row.lease_until ? log : null;
}

// Pre-journal failures may have reached a provider. Never give a new binding
// an old uncertain submission or another automatic retry allowance.
function unresolved(row: PushDelivery, log: Attempt[]) {
  return !acceptedTime(row) && (row.attempts > log.length || log.some(a => a.outcome === 'unknown'));
}

export function canRetargetPush(row: PushDelivery) {
  const log = history(row);
  return row.attempt_control === null && !!log && !row.lease_until && !unresolved(row, log) && !log.some(a => a.limited);
}

// Do not turn a missing log, a terminal attempt, or a changed payload into a new retry.
function incompleteReceipt(row: PushDelivery) {
  return !acceptedTime(row) && (row.status === 'sent' || row.receipt !== null || row.sent_at !== null);
}

export function pushControlFacts(row: PushDelivery) {
  const log = history(row);
  const unknown = !!log && unresolved(row, log);
  const sameMessage = log?.find(a => a.outcome === 'unknown')?.fingerprint;
  const idle = !!log && !row.lease_until && row.status !== 'sending' && row.receipt === null && row.sent_at === null
    && row.status !== 'sent' && log.every(a => a.outcome !== 'active' && a.outcome !== 'accepted' && !a.lateAcceptedAt);
  return {
    valid: !!log && !incompleteReceipt(row), uncertain: idle && unknown, sameMessage,
    retryable: idle && row.attempts < maxPushAttempts && (row.kind === 'test' || row.attempts === log.length)
      && log.every(a => !a.limited && a.error !== 'provider_timeout'),
  };
}

export type PushStatusRow = Pick<PushDelivery, 'status' | 'error' | 'lease_until' | 'attempts' | 'next_retry_at'>;

export function publicPushState(row: PushStatusRow) {
  const finalAttempt = row.error === runningFinalRetry;
  const status = finalAttempt && row.lease_until ? 'sending' : row.status;
  const retry = (status === 'failed' || status === 'pending') && row.attempts < maxPushAttempts;
  return { status, error: finalAttempt ? null : row.error, nextRetryAt: retry ? row.next_retry_at : null };
}

export function projectPushReceipt(row: PushDelivery) {
  const log = history(row);
  const acceptedAt = acceptedTime(row);
  const incomplete = incompleteReceipt(row);
  const review = ownerReview(row);
  const uncertain = !acceptedAt && (!log || unresolved(row, log));
  const state = publicPushState(row);
  return {
    ...state,
    deliveryId: row.id, createdAt: row.created_at, queuedAt: row.created_at, deadline: row.expires_at,
    acceptedAt, acceptedBy: acceptedAt ? 'fcm' : null,
    deviceReceiptAt: null, displayedAt: null, viewedAt: null,
    previousAttempts: log ? row.attempts - log.length : null,
    attemptHistory: (log ?? []).map(({ number, startedAt, submittedAt, endedAt, outcome, nextRetryAt, lateAcceptedAt }) =>
      ({ number, startedAt, submittedAt, endedAt, outcome, nextRetryAt, lateAcceptedAt: lateAcceptedAt ?? null })),
    uncertain: uncertain || incomplete,
    needsReview: !log || incomplete || !review.valid ||
      (!review.closed && uncertain && (state.status === 'suppressed' || row.attempts >= maxPushAttempts)),
  };
}

type Query = <T>(sql: string, params: unknown[]) => T[];
type Update = (sql: string, params: unknown[]) => number;
const current = 'id=? AND user_id=? AND device_id=? AND generation=? AND status=? AND attempts=? AND attempt_log IS ? AND attempt_control IS ? AND lease_until IS ? AND error IS ? AND next_retry_at IS ?';
const keys = (row: PushDelivery) =>
  [row.id, row.user_id, row.device_id, row.generation, row.status, row.attempts, row.attempt_log,
    row.attempt_control, row.lease_until, row.error, row.next_retry_at];

function identity(row: PushDelivery, attempt: Attempt): PushLease {
  return { id: row.id, userId: row.user_id, generation: row.generation,
    attemptId: attempt.attemptId, leaseUntil: attempt.leaseUntil };
}

export class PushJournal {
  constructor(private readonly query: Query, private readonly update: Update) {}

  private stop(row: PushDelivery, code: string) {
    this.update(`UPDATE android_push_deliveries SET status='suppressed',error=?,next_retry_at=NULL,lease_until=NULL
      WHERE ${current} AND sent_at IS NULL AND receipt IS NULL`, [code, ...keys(row)]);
    return null;
  }

  claim(row: PushDelivery, fingerprint: string, at: string, deadline: number) {
    const log = history(row);
    if (!log) return this.stop(row, 'journal_invalid');
    if (!instant(at) || !digest(fingerprint) || row.lease_until || row.attempts >= maxPushAttempts ||
        row.receipt !== null || row.sent_at !== null ||
        !['failed', 'pending'].includes(row.status) || !instant(row.expires_at) ||
        !(Math.min(deadline, Date.parse(row.expires_at)) > Date.parse(at))) return null;
    if (!mayDispatch(row, fingerprint)) return this.stop(row, 'control_invalid');
    const limited = unresolved(row, log);
    // Legacy reminders do not record the submitted tier, revision, time zone
    // or notification format. Only the old fixed test message is reconstructible.
    if ((row.kind !== 'test' && row.attempts > log.length) ||
        log.some(a => a.limited || (a.outcome === 'unknown' && a.fingerprint !== fingerprint))) {
      return this.stop(row, 'delivery_unconfirmed');
    }
    const attempt: Attempt = {
      attemptId: randomUUID(), number: row.attempts + 1, fingerprint, limited, startedAt: at,
      leaseUntil: new Date(Math.min(Date.parse(at) + leaseDuration, deadline, Date.parse(row.expires_at))).toISOString(),
      submittedAt: null, endedAt: null, outcome: 'active', nextRetryAt: null, error: null,
    };
    // Hide the one permitted follow-up from an older worker that treats all
    // interrupted 'sending' records as freely retryable.
    const count = this.update(`UPDATE android_push_deliveries SET status=?,error=?,attempts=attempts+1,
      attempt_log=?,lease_until=? WHERE ${current} AND sent_at IS NULL AND receipt IS NULL AND lease_until IS NULL
      AND trigger_at=? AND expires_at=? AND schedule_id IS ? AND expected_state IS ?
      AND kind=? AND title=? AND body=? AND target_path=?
      AND trigger_at<=? AND expires_at>? AND (next_retry_at IS NULL OR next_retry_at<=?)`,
      [limited ? 'suppressed' : 'sending', limited ? runningFinalRetry : null, JSON.stringify([...log, attempt]),
        attempt.leaseUntil, ...keys(row), row.trigger_at, row.expires_at, row.schedule_id, row.expected_state,
        row.kind, row.title, row.body, row.target_path, at, at, at]);
    return count ? identity(row, attempt) : null;
  }

  private owned(lease: PushLease) {
    const [row] = this.query<PushDelivery>('SELECT * FROM android_push_deliveries WHERE id=? AND user_id=? AND generation=?',
      [lease.id, lease.userId, lease.generation]);
    if (!row || row.receipt || row.sent_at) return;
    const log = history(row);
    const attempt = log?.at(-1);
    if (!log || !attempt || attempt.attemptId !== lease.attemptId || attempt.leaseUntil !== lease.leaseUntil) return;
    return { row, log, attempt };
  }

  begin(lease: PushLease, at: string) {
    const owned = this.owned(lease);
    if (!owned) return false;
    const { row, attempt, log } = owned;
    if (!instant(at) || at < attempt.startedAt || attempt.outcome !== 'active' || attempt.submittedAt || at >= attempt.leaseUntil ||
        (row.status !== 'sending' && row.error !== runningFinalRetry)) return false;
    attempt.submittedAt = at;
    return !!this.update(`UPDATE android_push_deliveries SET attempt_log=? WHERE ${current}`, [JSON.stringify(log), ...keys(row)]);
  }

  finish(lease: PushLease, result: Result, at: string, interrupted = false) {
    const owned = this.owned(lease);
    if (!owned) return false;
    const { row, attempt, log } = owned;
    const accepted = result.outcome === 'accepted';
    if (!instant(at) || (accepted && !validReceipt(result.receipt))) return false;
    // Reopening the store while a timeout write is pending may already have
    // classified this exact attempt as interrupted. Retain its actual timeout.
    const deferredTimeout = result.outcome === 'unknown' && result.code === 'provider_timeout' &&
      attempt.error === 'process_interrupted';
    if (attempt.outcome !== 'active' && !(attempt.outcome === 'unknown' && (accepted || deferredTimeout))) return false;
    if (!attempt.submittedAt && result.outcome !== 'not_submitted') return false;
    if (attempt.outcome === 'unknown' && accepted) {
      // The original result at recovery and the later proof are independent.
      attempt.lateAcceptedAt = at;
    } else {
      attempt.outcome = result.outcome;
      attempt.endedAt = at;
      attempt.nextRetryAt = null;
      if (result.outcome === 'not_submitted') attempt.submittedAt = null;
      attempt.error = accepted ? null : result.code;
    }
    const disabled = row.error === 'push_disabled' || row.error === 'binding_invalid' ||
      row.error === 'binding_changed' || row.error === 'device_revoked' || ownerStopped(row);
    const uncertain = unresolved(row, log);
    let status = accepted ? 'sent' : 'failed';
    let error = accepted ? null : attempt.error;
    if (!accepted) {
      const delay = backoff[attempt.number - 1];
      const next = interrupted ? row.next_retry_at :
        delay ? new Date(Date.parse(at) + delay + (uncertain ? randomInt(1001) : 0)).toISOString() : null;
      const expired = at >= row.expires_at || (next !== null && next >= row.expires_at);
      const revoked = result.outcome === 'rejected' && invalidRegistration.has(result.code);
      if (disabled || revoked || error === 'provider_timeout' || attempt.limited || (uncertain && !delay) ||
          expired || error === 'quiet_hours' || error === 'expired') {
        status = 'suppressed';
        // The timeout is terminal. Retain the hold's timestamp, but retire
        // its retry budget before persisting the corrected attempt.
        if (deferredTimeout && row.error === 'owner_paused') error = 'delivery_unconfirmed';
        else if (disabled) error = row.error;
        else if (uncertain) error = 'delivery_unconfirmed';
        else if (revoked) error = 'binding_invalid';
        else if (expired) error = 'expired';
      } else if (delay) {
        // After restart preserve the previous retry floor and the immediate
        // recovery contract. Normal delays start at the actual failure.
        attempt.nextRetryAt = next;
      }
    }
    return !!this.update(`UPDATE android_push_deliveries SET status=?,error=?,next_retry_at=?,sent_at=?,receipt=?,
      attempt_log=?,lease_until=NULL WHERE ${current} AND sent_at IS NULL AND receipt IS NULL`,
      [status, error, accepted ? null : attempt.nextRetryAt, accepted ? at : null, accepted ? result.receipt : null,
        JSON.stringify(log), ...keys(row)]);
  }

  recover(at: string, restart = false, held?: ReadonlySet<string>) {
    const rows = this.query<PushDelivery>(`SELECT * FROM android_push_deliveries
      WHERE sent_at IS NULL AND receipt IS NULL
      AND ${restart ? "(lease_until IS NOT NULL OR status='sending')" : 'lease_until<=?'}`, restart ? [] : [at]);
    for (const row of rows) {
      if (held?.has(row.id)) continue;
      const attempt = history(row)?.at(-1);
      if (attempt?.outcome !== 'active') {
        this.stop(row, 'journal_invalid');
        continue;
      }
      this.finish(identity(row, attempt),
        { outcome: attempt.submittedAt ? 'unknown' : 'not_submitted', code: 'process_interrupted' }, at, true);
    }
  }
}
