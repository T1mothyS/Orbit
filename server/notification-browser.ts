import { createHash, randomUUID } from 'node:crypto';
import type { NotificationAttemptRow as Row } from './notification-attempts.js';

export const popupLifetime = 15 * 60_000;
const grantLifetime = 60_000;
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');

// These are client reports. A transport result, an old read acknowledgement
// and the API returning popup candidates are not observations from a browser.
const fields = { issued: 'issuedAt', displayed: 'displayedAt', viewed: 'viewedAt', error: 'errorAt' } as const;
type Observation = {
  hash: string;
  receivedAt: string;
  issuedAt: string | null;
  displayedAt: string | null;
  viewedAt: string | null;
  errorAt: string | null;
};
export type BrowserEvent = { event: 'received'; revision: string }
  | { event: keyof typeof fields; observationId: string };

export function validBrowserEvent(value: unknown): value is BrowserEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { event, revision, observationId } = value as Record<string, unknown>;
  if (event === 'received') return typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision);
  return typeof event === 'string' && Object.hasOwn(fields, event) && typeof observationId === 'string'
    && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(observationId);
}

function history(row: Row): Observation[] {
  if (row.channel !== 'browser' || !row.attempt_control || !row.sent_at ||
      (row.attempt_gate !== null && row.attempt_gate !== 'browser_held')) return [];
  const log: Observation[] = JSON.parse(row.attempt_control).browserObservations ?? [];
  if (!Array.isArray(log) || log.length > 2 || log.some(r => !/^[a-f0-9]{64}$/.test(r?.hash) || !r.receivedAt)) {
    throw new Error('浏览器通知记录无效');
  }
  return log;
}

export function browserEvidence(row: Row) {
  const log = history(row);
  const first = (key: Exclude<keyof Observation, 'hash'>) =>
    log.map(r => r[key]).filter((at): at is string => !!at).sort()[0] ?? null;
  return {
    deviceReceiptAt: first('receivedAt'), displayedAt: first('displayedAt'), viewedAt: first('viewedAt'),
    browserObservations: log.map(({ receivedAt, issuedAt, displayedAt, viewedAt, errorAt }) =>
      ({ receivedAt, issuedAt, displayedAt, viewedAt, errorAt })),
  };
}

type Update = (sql: string, params: unknown[]) => number;
export function recordBrowserEvent(row: Row, event: BrowserEvent, now: string, update: Update) {
  if (row.channel !== 'browser' || !row.sent_at ||
      !(row.status === 'sent' && row.attempt_gate === null ||
        row.status === 'suppressed' && row.attempt_gate === 'browser_held')) return null;

  const observations = history(row);
  let read = row.read_at ?? null;
  let retry = row.lease_until;
  let validForMs: number | undefined;
  let id: string | undefined;
  if (event.event === 'received') {
    // Current policy, the original display window and revision were checked
    // synchronously by the caller. Keep older readers from offering it again.
    if (read || observations.length >= 2 || (observations.length && (!retry || retry > now))) return null;
    const remaining = Date.parse(row.popup_due_at ?? row.scheduled_at) + popupLifetime - Date.parse(now);
    if (!Number.isFinite(remaining) || remaining <= 0 || remaining > popupLifetime) return null;
    validForMs = Math.min(remaining, grantLifetime);
    id = randomUUID();
    observations.push({ hash: fingerprint(id), receivedAt: now, issuedAt: null, displayedAt: null, viewedAt: null, errorAt: null });
    retry = observations.length === 1 && remaining > grantLifetime
      ? new Date(Date.parse(now) + grantLifetime).toISOString() : null;
  } else {
    const hash = fingerprint(event.observationId);
    const observation = observations.find(r => r.hash === hash);
    if (!observation) return null;
    const key = fields[event.event];
    if (observation[key]) return { recorded: true };
    observation[key] = now;
    // Keep the old foreground acknowledgement contract, never infer a view.
    if (event.event !== 'error') read ??= now;
    if (read) retry = null;
  }
  // Previous exporters remove private controls and lease_until but copy unknown
  // columns. Leave only the historical state in that public projection.
  const control = { ...(row.attempt_control ? JSON.parse(row.attempt_control) : {}), browserObservations: observations };
  const changed = update(`UPDATE notification_deliveries SET attempt_control=?, lease_until=?, archived_status='sent',
      read_at=?, status=?, attempt_gate=?, updated_at=?
    WHERE id=? AND user_id=? AND channel='browser' AND sent_at=? AND status=? AND attempt_gate IS ?
      AND attempt_control IS ? AND lease_until IS ? AND read_at IS ?`, [JSON.stringify(control), retry, read,
    read ? 'sent' : 'suppressed', read ? null : 'browser_held', now, row.id, row.user_id,
    row.sent_at, row.status, row.attempt_gate, row.attempt_control, row.lease_until, row.read_at ?? null]);
  if (!changed) return null;
  return id ? { recorded: true, observationId: id, validForMs } : { recorded: true };
}
