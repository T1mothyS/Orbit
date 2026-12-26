import type { NotificationAttemptRow as Row } from './notification-attempts.js';
import { maxInAppBatch, type InAppEvent, type InAppObservation } from '../src/utils/in-app-observation.js';

const fields = { received: 'deviceReceiptAt', displayed: 'displayedAt', viewed: 'viewedAt' } as const;
type Evidence = Record<typeof fields[InAppEvent], string | null>;

export function validInAppBatch(batch: unknown): batch is InAppObservation[] {
  return Array.isArray(batch) && batch.length > 0 && batch.length <= maxInAppBatch &&
    batch.every(item => item && [item.id, item.messageId].every(id => typeof id === 'string' && id.length > 0 && id.length <= 200) &&
      Array.isArray(item.events) && item.events.length >= 1 && item.events.length <= 3 &&
      new Set(item.events).size === item.events.length &&
      item.events.every((event: unknown) => typeof event === 'string' && Object.hasOwn(fields, event)));
}

function eligible(row: Row) {
  return row.channel === 'in_app' && row.status === 'sent' && !!row.sent_at && row.attempt_gate === null;
}

export function inAppEvidence(row: Row): Evidence {
  const state = eligible(row) && row.attempt_control ? JSON.parse(row.attempt_control).inApp : null;
  return {
    deviceReceiptAt: state?.deviceReceiptAt ?? null,
    displayedAt: state?.displayedAt ?? null,
    viewedAt: state?.viewedAt ?? null,
  };
}

// The chat service has checked the exact card. Do not infer one client event
// from another, the server-side creation of a message, or an older read flag.
export function recordInAppEvents(row: Row, events: InAppEvent[], now: string,
  update: (sql: string, params: unknown[]) => number) {
  if (!eligible(row)) return false;
  const inApp = inAppEvidence(row);
  if (events.every(event => inApp[fields[event]] !== null)) return true;
  for (const event of events) inApp[fields[event]] ??= now;
  const control = { ...(row.attempt_control ? JSON.parse(row.attempt_control) : {}), inApp };
  const read = row.read_at ?? (inApp.displayedAt || inApp.viewedAt ? now : null);
  return update(`UPDATE notification_deliveries SET attempt_control=?,read_at=?,updated_at=?
    WHERE id=? AND user_id=? AND channel='in_app' AND status='sent' AND sent_at=? AND attempt_gate IS NULL
      AND attempt_control IS ? AND read_at IS ?`,
    [JSON.stringify(control), read, now, row.id, row.user_id, row.sent_at, row.attempt_control, row.read_at ?? null]) === 1;
}
