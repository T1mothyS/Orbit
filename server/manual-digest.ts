import * as db from './db.js';
import * as store from './activity-store.js';
import { manualMailReserved, reserveManualMail } from './database/queries/operations.js';
import type { JwtPayload } from './auth.js';
import { assertSmtpRecipient, classifyMailFailure, dateInTimezone, prepareDailyReminderEmail } from './email-service.js';
import { withPersistenceTransaction } from './persistence.js';
import { canStartWriter } from './runtime/maintenance.js';

type Actor = Pick<JwtPayload, 'userId' | 'authVersion'>;
type State = 'accepted' | 'changed' | 'missing' | 'sending' | 'rejected' | 'unknown' | 'not_submitted';
function answer(state: State, deliveryId: string | null, replayed = false) {
  return { state, deliveryId, replayed };
}

function current(actor: Actor) {
  const owner = db.getUserById(actor.userId);
  return !!owner && !owner.disabled && (owner.auth_version ?? 0) === actor.authVersion;
}

function previousState(id: string, userId: string): State {
  const receipt = store.notificationReceipt(id, userId);
  if (receipt?.acceptedBy === 'smtp') return 'accepted';
  if (receipt?.state === 'claimed' || receipt?.state === 'submitting') return 'sending';
  const outcome = receipt?.attempts.at(-1)?.outcome;
  if (outcome === 'rejected' || outcome === 'not_submitted') return outcome;
  if (outcome === 'suppressed') return 'changed';
  // Restored history, even if it contains an accepted row, is not transport evidence.
  return 'unknown';
}

/** One explicit operation, including its weather wait. Never schedule an automatic resend. */
export async function sendManualDigest(actor: Actor, operationId: string, connected: () => boolean) {
  const { userId } = actor;
  const ready = () => connected() && canStartWriter() && current(actor);
  if (!ready()) return answer('changed', null);
  const existing = store.manualDigestByOperation(userId, operationId);
  if (existing) return answer(previousState(existing.id, userId), existing.id, true);

  if (manualMailReserved(userId, operationId)) return answer('unknown', null, true);
  const recipient = db.getReminderEmail(userId);
  if (!recipient) return answer('missing', null);
  const zone = () => db.getReminder(userId)?.timezone || 'Asia/Shanghai';
  const timezone = zone();
  const start = new Date();
  const at = start.toISOString();
  // Commit the claim with the new row. Even an old worker must never observe
  // a pending manual command if this process dies just before preparation.
  const lease = withPersistenceTransaction(() => {
    const { notification, created } = store.enqueueNotificationDetailed({
      userId, sourceType: 'manual_digest', sourceId: operationId, channel: 'email',
      kind: 'manual_daily_digest', title: '今日安排邮件', body: '本人手动发起', scheduledAt: at,
      dedupeKey: `manual-digest:${userId}:${operationId}`, maxAttempts: 1,
    });
    const claimed = created && store.leaseNotification(notification.id, userId, at);
    if (!claimed) throw new Error('无法登记手动邮件');
    reserveManualMail(userId, operationId);
    return claimed;
  });
  const { deliveryId } = lease;
  let submitted = false;
  let changed = false;
  try {
    const day = dateInTimezone(start, timezone);
    const send = await prepareDailyReminderEmail(recipient, userId, day, at);
    const result = await send(content => {
      const valid = ready() && db.getReminderEmail(userId) === recipient &&
        zone() === timezone && dateInTimezone(new Date(), timezone) === day;
      const messageId = valid && store.startNotificationSubmission(lease, content);
      if (!messageId) {
        changed = true;
        throw new Error('手动邮件发送条件已变化');
      }
      submitted = true;
      return messageId;
    });
    assertSmtpRecipient(result, recipient);
  } catch (error) {
    if (changed) {
      store.finishNotification(lease, 'suppressed', '发送条件已变化，未提交邮件');
      return answer('changed', deliveryId);
    }
    const { outcome } = classifyMailFailure(error, recipient, submitted);
    store.finishNotification(lease, outcome, submitted ? '邮件服务未确认接受' : '未提交邮件');
    return answer(outcome, deliveryId);
  }
  // Never translate a local write failure after SMTP acceptance into rejection.
  return answer(store.recordSmtpAcceptance(lease) ? 'accepted' : 'unknown', deliveryId);
}
