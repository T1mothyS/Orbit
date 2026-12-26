import { createHash, randomUUID } from 'node:crypto';
import type { PushDelivery, pushControlFacts } from './android-push-journal.js';
import { validControl } from './notification-controls.js';

type Action = 'pause' | 'resume' | 'review';
type Decision = {
  change: string;
  target: string;
  fingerprint?: string;
  prior?: 'pending' | 'failed';
  attempts?: number;
  budget?: string;
  pausedAt?: string;
  resumedAt?: string;
  review?: { result: 'observed' | 'stop'; at: string };
};
type Facts = ReturnType<typeof pushControlFacts>;
const hash = (values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const instant = (v: unknown) => typeof v === 'string' && v.length === 24 && Number.isFinite(Date.parse(v))
  && new Date(v).toISOString() === v;
const target = (r: PushDelivery) => hash([r.id, r.user_id, r.device_id, r.generation, r.kind, r.trigger_at, r.expires_at,
  r.schedule_id, r.expected_state, r.title, r.body, r.target_path]);

const budget = (r: PushDelivery) => hash([r.attempts, r.attempt_log, r.next_retry_at]);

// Never restore eligibility by ignoring a corrupt decision or by moving it to
// a new binding. A reviewed result is an owner annotation, not a transport event.
function decision(row: PushDelivery): Decision | undefined | 'invalid' {
  if (row.error === 'control_invalid') return 'invalid';
  if (row.attempt_control === null) {
    return row.error === 'owner_paused' || row.error === 'owner_reviewed' ? 'invalid' : undefined;
  }
  if (typeof row.attempt_control !== 'string' || row.attempt_control.length > 1024) return 'invalid';
  let d: Decision;
  try { d = JSON.parse(row.attempt_control); } catch { return 'invalid'; }
  if (!d || typeof d.change !== 'string' || !/^[a-f0-9-]{36}$/.test(d.change) || d.target !== target(row)
      || (d.pausedAt !== undefined && !instant(d.pausedAt))
      || (d.resumedAt !== undefined && (!d.pausedAt || !instant(d.resumedAt)))) return 'invalid';
  if (row.error === 'owner_reviewed' && (row.status !== 'suppressed' || !d.review)) return 'invalid';
  if (row.error === 'owner_paused' && (row.status !== 'suppressed' || !d.prior)) return 'invalid';
  if (d.review !== undefined) {
    if (!d.review || !instant(d.review.at) || !['stop', 'observed'].includes(d.review.result) || d.prior
        || (row.error !== 'owner_reviewed' && row.status !== 'sent')) return 'invalid';
  } else {
    if (!d.pausedAt || !digest(d.fingerprint) || !digest(d.budget) ||
        typeof d.attempts !== 'number' || !Number.isInteger(d.attempts) || d.attempts < 0 || d.attempts > row.attempts) return 'invalid';
    // Before a new claim the original floor and complete log must still match.
    // A late acceptance may have closed the held attempt without a new claim.
    const held = row.error === 'owner_paused' || row.status === 'pending' || row.status === 'failed';
    if (held && ((d.prior && d.attempts !== row.attempts) ||
        (d.attempts === row.attempts && d.budget !== budget(row)))) return 'invalid';
    if (d.prior && row.status !== 'suppressed' && row.status !== 'sent') return 'invalid';
    if (d.resumedAt ? d.prior !== undefined : d.prior !== 'pending' && d.prior !== 'failed') return 'invalid';
  }
  return d;
}

export function ownerReview(row: PushDelivery) {
  const d = decision(row);
  return { valid: d !== 'invalid', closed: d !== 'invalid' && !!d?.review };
}

export function ownerStopped(row: PushDelivery) {
  const d = decision(row);
  return d === 'invalid' || !!d?.prior || !!d?.review;
}

export function mayDispatch(row: PushDelivery, fingerprint: string) {
  const d = decision(row);
  if (d === undefined) return true;
  return d !== 'invalid' && !d.review && !!d.resumedAt && d.fingerprint === fingerprint;
}

export function pushControl(row: PushDelivery, now: string, facts: Facts, liveTarget: () => string | undefined) {
  const d = decision(row);
  const valid = facts.valid && d !== 'invalid';
  const previous = d === 'invalid' ? undefined : d;
  const paused = row.status === 'suppressed' && row.error === 'owner_paused' && !!previous?.prior;
  const reviewed = !!previous?.review;
  const waiting = row.status === 'pending' || row.status === 'failed';
  const timely = instant(row.trigger_at) && instant(row.expires_at) && row.trigger_at < row.expires_at && now < row.expires_at &&
    (row.next_retry_at === null || (instant(row.next_retry_at) && row.next_retry_at < row.expires_at));
  const fingerprint = valid && !reviewed && timely && facts.retryable && (paused || waiting) ? liveTarget() : undefined;
  const actions: Action[] = [];
  if (fingerprint && (!facts.sameMessage || facts.sameMessage === fingerprint)) {
    if (paused && previous?.fingerprint === fingerprint) actions.push('resume');
    if (waiting && mayDispatch(row, fingerprint)) actions.push('pause');
  }
  if (valid && !reviewed && facts.uncertain) actions.push('review');
  const revision = hash([target(row), row.created_at, row.status, row.error, row.sent_at, row.receipt,
    row.attempts, row.attempt_log, row.lease_until, row.next_retry_at, row.attempt_control, fingerprint]);
  const view = {
    unavailable: paused && timely && !actions.includes('resume'),
    revision, actions, requiresDuplicateConsent: facts.uncertain && actions.includes('resume'),
    pausedAt: previous?.pausedAt ?? null, resumedAt: previous?.resumedAt ?? null,
    review: previous?.review ? { at: previous.review.at, result: previous.review.result } : null,
    state: !valid ? 'invalid' : row.status === 'sent' ? 'sent' : reviewed ? 'reviewed'
      : paused && timely ? 'paused' : facts.uncertain ? (waiting && timely ? 'uncertain' : 'review')
      : (waiting || paused) && !timely ? 'expired' : row.lease_until ? 'sending' : row.status,
  };
  function change(command: unknown) {
    if (!validControl(command) || command.revision !== revision || !actions.includes(command.action)) return;
    const next: Decision = { change: randomUUID(), target: target(row) };
    if (command.action === 'pause' || command.action === 'resume') {
      next.attempts = row.attempts;
      next.budget = budget(row);
    }
    if (command.action === 'pause' && waiting) {
      Object.assign(next, { pausedAt: now, prior: row.status, fingerprint });
      return { status: 'suppressed', error: 'owner_paused', control: JSON.stringify(next), retry: row.next_retry_at };
    }
    if (command.action === 'resume' && previous?.prior) {
      if (facts.uncertain && command.acceptDuplicate !== true) return;
      Object.assign(next, { pausedAt: previous.pausedAt, resumedAt: now, fingerprint });
      return { status: previous.prior, error: null, control: JSON.stringify(next), retry: row.next_retry_at };
    }
    if (command.action === 'review' && command.result) {
      next.pausedAt = previous?.pausedAt;
      next.resumedAt = previous?.resumedAt;
      next.review = { result: command.result, at: now };
      return { status: 'suppressed', error: 'owner_reviewed', control: JSON.stringify(next), retry: null };
    }
  }
  return { view, change };
}
