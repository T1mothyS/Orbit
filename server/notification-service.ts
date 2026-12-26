import { canDeliverDot } from './dot-daily.js';
import { prepareDot, stillClaimed } from './dot-prepare.js';
import { checkDotReceipt } from './user-mail-service.js';
import { setTimeout as delay } from 'node:timers/promises';
import { canStartWriter, runAdmittedContinuation } from './runtime/maintenance.js';
import * as activityStore from './activity-store.js';
import * as db from './db.js';
import { getActivityReport } from './activity-reports.js';
import { deliverDailyAction, deliverInApp, isDailyAction } from './notification-chat.js';
import {
  sendDailyReminderEmail,
  sendDailyReportEmail,
  sendDotEdition,
  sendQueuedNotificationEmail,
  sendWeeklyActivityEmail,
  summarizeEmailSendResult,
  type EmailSendResult,
} from './email-service.js';

export type NotificationLogger = (
  message: string,
  error?: unknown,
  data?: Record<string, unknown>,
) => void;

function timeInTimezone(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.hour}:${values.minute}`;
}

function inQuietHours(value: string, start: string, end: string): boolean {
  if (start === end) return false;
  return start < end ? value >= start && value < end : value >= start || value < end;
}

export function quietAdjustedDate(userId: string, scheduledAt: string): string {
  const preference = db.getReminder(userId);
  if (!preference?.quiet_hours_enabled) return scheduledAt;
  const timezone = preference.timezone || 'Asia/Shanghai';
  const date = new Date(scheduledAt);
  const localTime = timeInTimezone(date, timezone);
  const start = preference.quiet_start || '22:00';
  const end = preference.quiet_end || '08:00';
  if (!inQuietHours(localTime, start, end)) return scheduledAt;
  const [endHour, endMinute] = end.split(':').map(Number);
  const [hour, minute] = localTime.split(':').map(Number);
  let minutesUntilEnd = (endHour * 60 + endMinute) - (hour * 60 + minute);
  if (minutesUntilEnd <= 0) minutesUntilEnd += 24 * 60;
  return new Date(date.getTime() + minutesUntilEnd * 60_000).toISOString();
}

export function enqueueUserNotification(input: {
  userId: string;
  sourceType: string;
  sourceId: string;
  instanceId?: string | null;
  kind: string;
  title: string;
  body: string;
  scheduledAt?: string;
  dedupePrefix: string;
}): activityStore.NotificationDelivery[] {
  return enqueueUserNotificationDetailed(input).map(result => result.notification);
}

export function enqueueUserNotificationDetailed(input: {
  userId: string;
  sourceType: string;
  sourceId: string;
  instanceId?: string | null;
  kind: string;
  title: string;
  body: string;
  scheduledAt?: string;
  dedupePrefix: string;
  log?: NotificationLogger;
}): activityStore.EnqueueNotificationResult[] {
  const preference = db.getReminder(input.userId);
  const scheduledAt = quietAdjustedDate(input.userId, input.scheduledAt || new Date().toISOString());
  const channels: activityStore.NotificationChannel[] = [];
  if (preference?.email_enabled !== 0) channels.push('email');
  if (preference?.in_app_enabled !== 0) channels.push('in_app');
  if (preference?.browser_enabled !== 0) channels.push('browser');
  const results = channels.map(channel => activityStore.enqueueNotificationDetailed({
    userId: input.userId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    instanceId: input.instanceId,
    channel,
    kind: input.kind,
    title: input.title,
    body: input.body,
    scheduledAt,
    dedupeKey: `${input.dedupePrefix}:${channel}`,
  }));
  for (const result of results) {
    input.log?.(
      result.created ? '通知已创建并进入通知队列' : '通知入队命中已有记录',
      undefined,
      notificationLogData(result.notification, {
        event: result.created ? 'notification_created' : 'notification_deduplicated',
        created: result.created,
      }),
    );
  }
  return results;
}

/**
 * 入队一条只发送邮件的通知。
 *
 * 该入口刻意不读取提醒渠道开关，也不调整免打扰时间，供固定规则的高优先级邮件使用。
 * 仍然写入同一张持久化通知表，因此继续复用队列的发送、重试和状态记录能力。
 */
export function enqueueUserEmailNotification(input: {
  userId: string;
  sourceType: string;
  sourceId: string;
  instanceId?: string | null;
  kind: string;
  title: string;
  body: string;
  scheduledAt?: string;
  dedupeKey: string;
  maxAttempts?: number;
}): activityStore.NotificationDelivery {
  return enqueueUserEmailNotificationDetailed(input).notification;
}

export function enqueueUserEmailNotificationDetailed(input: {
  userId: string;
  sourceType: string;
  sourceId: string;
  instanceId?: string | null;
  kind: string;
  title: string;
  body: string;
  scheduledAt?: string;
  dedupeKey: string;
  maxAttempts?: number;
  log?: NotificationLogger;
}): activityStore.EnqueueNotificationResult {
  const result = activityStore.enqueueNotificationDetailed({
    userId: input.userId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    instanceId: input.instanceId,
    channel: 'email',
    kind: input.kind,
    title: input.title,
    body: input.body,
    scheduledAt: input.scheduledAt || new Date().toISOString(),
    dedupeKey: input.dedupeKey,
    maxAttempts: input.maxAttempts,
  });
  input.log?.(
    result.created ? '邮件通知已创建并进入通知队列' : '邮件通知入队命中已有记录',
    undefined,
    notificationLogData(result.notification, {
      event: result.created ? 'notification_created' : 'notification_deduplicated',
      created: result.created,
    }),
  );
  return result;
}

function notificationLogData(item: activityStore.NotificationDelivery, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    notificationId: item.id,
    userId: item.userId,
    sourceType: item.sourceType,
    sourceId: item.sourceId,
    kind: item.kind,
    channel: item.channel,
    scheduledAt: item.scheduledAt,
    status: item.status,
    attempts: item.attempts,
    maxAttempts: item.maxAttempts,
    nextRetryAt: item.nextRetryAt,
    ...extra,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || !error || !('code' in error)) return null;
  const code = String((error as { code?: unknown }).code || '').trim();
  return code || null;
}

function emailResultFromError(error: unknown): EmailSendResult | null {
  if (!error || typeof error !== 'object' || !('emailResult' in error)) return null;
  const result = (error as { emailResult?: unknown }).emailResult;
  return result && typeof result === 'object' ? result as EmailSendResult : null;
}

export interface NotificationQueueResult {
  scanned: number;
  claimed: number;
  claimSkipped: number;
  sent: number;
  failed: number;
}

export async function processNotificationQueue(log?: NotificationLogger): Promise<NotificationQueueResult> {
  return runAdmittedContinuation(() => deliverQueuedNotifications(log));
}

async function deliverQueuedNotifications(log?: NotificationLogger): Promise<NotificationQueueResult> {
  const startedAt = Date.now();
  // Push has its own durable per-device queue and provider consumer.
  const dueItems = activityStore.listDueNotifications().filter(item=>item.channel!=='push');
  const result: NotificationQueueResult = {
    scanned: dueItems.length,
    claimed: 0,
    claimSkipped: 0,
    sent: 0,
    failed: 0,
  };
  if (dueItems.length > 0) {
    log?.('通知队列扫描到待处理项', undefined, {
      event: 'notification_queue_scan_started',
      dueCount: dueItems.length,
    });
  }

  for (const item of dueItems) {
    if (!canStartWriter()) break;
    if(item.channel==='browser'&&(db.getReminder(item.userId)?.browser_enabled===0||!db.getUserById(item.userId)||db.getUserById(item.userId)?.disabled)){activityStore.suppressNotification(item.id);continue;}
    const fixedPriorityEmail = item.channel === 'email' && item.sourceType === 'schedule' && item.kind === 'high_priority_schedule';
    if (item.channel === 'email' && (item.sourceType === 'reminder' || item.sourceType === 'digest')) {
      const preference = db.getReminder(item.userId);
      if (preference?.email_enabled === 0 || (item.sourceType === 'digest' && preference?.enabled !== 1)) {
        activityStore.suppressNotification(item.id);
        continue;
      }
    }
    if (!fixedPriorityEmail) {
      const processingAt = new Date().toISOString();
      const quietUntil = quietAdjustedDate(item.userId, processingAt);
      if (quietUntil > processingAt) {
        activityStore.deferNotification(item.id, quietUntil);
        continue;
      }
    }
    if (item.sourceType === 'dot_daily' && !canDeliverDot(item.userId, item.sourceId, db.getReminderEmail(item.userId))) {
      activityStore.suppressNotification(item.id);
      continue;
    }
    if (item.sourceType === 'dot_daily') {
      const preparation = prepareDot(item,log);
      if (preparation==='failed') result.failed++;
      if (preparation!=='ready') continue;
    }
    if (!activityStore.claimNotification(item.id)) {
      result.claimSkipped += 1;
      log?.('通知未能领取，可能已被其他任务处理', undefined, notificationLogData(item, {
        event: 'notification_claim_skipped',
      }));
      continue;
    }
    result.claimed += 1;
    const claimedItem = activityStore.getNotification(item.id) || item;
    log?.('通知已领取，准备处理', undefined, notificationLogData(claimedItem, {
      event: 'notification_claimed',
      attemptsAfterClaim: claimedItem.attempts,
    }));
    let externalAccepted = false;
    let receipt: {recipient:string; id:string} | undefined;
    try {
      if (item.channel === 'email') {
        const email = db.getReminderEmail(item.userId);
        log?.('邮件发送开始', undefined, notificationLogData(claimedItem, {
          event: 'email_send_started',
          recipient: item.sourceType === 'dot_daily' ? undefined : email || null,
        }));
        if (!email) throw new Error('用户没有可用的提醒邮箱');
        const emailStartedAt = Date.now();
        const sendResult = item.sourceType === 'dot_daily'
          ? await sendDotEdition(item.userId, email, item.sourceId, item.body, () => stillClaimed(item))
          : item.kind === 'daily_digest'
          ? await sendDailyReminderEmail(email, item.userId, item.sourceId, item.createdAt)
          : item.kind === 'daily_report'
            ? await sendDailyReportEmail(email, item.sourceId, item.body)
            : item.kind === 'weekly_report' && item.sourceType === 'activity_report'
              ? await sendWeeklyActivityEmail(email, getActivityReport(item.userId, item.sourceId))
              : await sendQueuedNotificationEmail(email, item.title, item.body);
        if (item.sourceType === 'dot_daily' && (sendResult.accepted.length !== 1 || sendResult.accepted[0] !== email
          || sendResult.envelope?.to.length !== 1 || sendResult.envelope.to[0] !== email)) throw new Error('DOT_MAIL_UNKNOWN');
        externalAccepted = true;
        if (item.sourceType==='dot_daily' && sendResult.messageId) receipt={recipient:email,id:sendResult.messageId};
        log?.('SMTP 已接受收件人', undefined, notificationLogData(claimedItem, {
          event: 'email_smtp_accepted',
          recipient: item.sourceType === 'dot_daily' ? undefined : email,
          durationMs: Date.now() - emailStartedAt,
          ...(item.sourceType==='dot_daily' ? {acceptedCount:1} : summarizeEmailSendResult(sendResult)),
        }));
      } else if(item.channel==='in_app') {
        const message = isDailyAction(item) ? await deliverDailyAction(item) : deliverInApp(item);
        if(!message){activityStore.suppressNotification(item.id);continue;}
      } else {
        log?.('非邮件通知直接进入已发送状态', undefined, notificationLogData(claimedItem, {
          event: 'non_email_notification_marked_sent',
        }));
      }
      // The in-app producer commits the message and sent state together.
      if (item.channel !== 'in_app') activityStore.markNotificationSent(item.id);
      result.sent += 1;
      const sentItem = activityStore.getNotification(item.id) || claimedItem;
      log?.('通知状态已标记为 sent', undefined, notificationLogData(sentItem, {
        event: 'notification_sent',
        sentAt: sentItem.sentAt,
        durationMs: Date.now() - startedAt,
      }));
      if (receipt && log) observeDotReceipt(sentItem,receipt,log);
    } catch (error) {
      if (externalAccepted) {
        // Keep the durable claim if the local result could not be recorded.
        // Retrying an already accepted message would send it again.
        result.failed++;
        log?.('SMTP 已接受，投递状态需核对', item.sourceType==='dot_daily'?undefined:error, { event: 'notification_delivery_unconfirmed', notificationId: item.id });
        continue;
      }
      const dot = item.sourceType==='dot_daily';
      const failureMessage = dot ? (/^DOT_(MAIL_UNKNOWN|BINDING_CHANGED|INVALID_EDITION|REPORT_MISMATCH|UNPREPARED)$/.test(errorMessage(error))
        ? errorMessage(error) : 'DOT_DELIVERY_FAILED') : errorMessage(error);
      const failureCode = dot ? null : errorCode(error);
      const errorEmailResult = dot ? null : emailResultFromError(error);
      activityStore.markNotificationFailed(item.id, failureMessage);
      result.failed += 1;
      const failedItem = activityStore.getNotification(item.id) || claimedItem;
      if (errorEmailResult) {
        log?.('SMTP 未接受收件人，邮件已记录失败状态', error, notificationLogData(failedItem, {
          event: 'email_smtp_rejected',
          ...summarizeEmailSendResult(errorEmailResult),
        }));
      }
      log?.('通知发送失败，已记录队列状态', dot?undefined:error, notificationLogData(failedItem, {
        event: 'notification_failed',
        lastError: failureMessage,
        ...(failureCode ? { errorCode: failureCode } : {}),
        nextRetryAt: failedItem.nextRetryAt,
        statusAfterFailure: failedItem.status,
        retryScheduled: failedItem.attempts < failedItem.maxAttempts,
        durationMs: Date.now() - startedAt,
        ...(errorEmailResult ? summarizeEmailSendResult(errorEmailResult) : {}),
      }));
    }
  }

  if (dueItems.length > 0 || result.failed > 0) {
    log?.('通知队列处理完成', undefined, {
      event: 'notification_queue_completed',
      ...result,
      durationMs: Date.now() - startedAt,
    });
  }
  return result;
}

// Receipt evidence is independent of delivery. An IMAP failure must never
// change a sent notification, block subsequent messages or trigger a resend.
function observeDotReceipt(item:activityStore.NotificationDelivery, receipt:{recipient:string; id:string}, log:NotificationLogger) {
  const {id,userId,sourceId}=item;
  const allowed=()=>{
    if (!canStartWriter() || db.getReminderEmail(userId)!==receipt.recipient ||
        !canDeliverDot(userId,sourceId,receipt.recipient)) return false;
    const sent=activityStore.getNotification(id,userId);
    return sent?.sourceType==='dot_daily' && sent.sourceId===sourceId && sent.channel==='email' &&
      sent.status==='sent' && sent.attempts===1 && sent.sentAt===item.sentAt;
  };
  void runAdmittedContinuation(async()=>{
    if (!allowed() || !db.getUserMailAccount(userId)?.enabled) return;
    await delay(12000);
    const result=await checkDotReceipt(userId,receipt.recipient,receipt.id,allowed);
    log(result==='confirmed'?'本期已在绑定收件箱核实':'本期收件箱尚未核实',undefined,{
      event:'dot_inbox_check',notificationId:id,result,
    });
  }).catch(()=>{ /* The sent record remains authoritative for SMTP only. */ });
}
