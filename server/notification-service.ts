import { canDeliverDot } from './dot-daily.js';
import { prepareDot, stillClaimed } from './dot-prepare.js';
import { checkDotReceipt } from './user-mail-service.js';
import { setTimeout as delay } from 'node:timers/promises';
import { canStartWriter, runAdmittedContinuation } from './runtime/maintenance.js';
import * as activityStore from './activity-store.js';
import * as db from './db.js';
import { getActivityReport } from './activity-reports.js';
import { checkDueNotification, notificationTiming, refreshQuietHolds, stillEligibleForEmail } from './notification-policy.js';
import { prepareDailyAction, deliverInApp, isDailyAction } from './notification-chat.js';
import {
  prepareDailyReminderEmail,
  sendDailyReportEmail,
  sendDotEdition,
  sendQueuedNotificationEmail,
  sendWeeklyActivityEmail,
  summarizeEmailSendResult,
  assertSmtpRecipient,
  classifyMailFailure,
} from './email-service.js';

export type NotificationLogger = (
  message: string,
  error?: unknown,
  data?: Record<string, unknown>,
) => void;

export { quietAdjustedDate } from './notification-policy.js';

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
  const timing = notificationTiming(input.userId, input.scheduledAt);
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
    ...timing,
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

async function deliverQueuedNotifications(logger?: NotificationLogger): Promise<NotificationQueueResult> {
  // Diagnostics cannot undo an accepted delivery or create a new retry.
  const log: NotificationLogger | undefined = logger && ((...args) => {
    try { logger(...args); }
    catch { console.warn('通知队列日志写入失败'); }
  });
  const startedAt = Date.now();
  // Push has its own durable per-device queue and provider consumer.
  const scanTime = new Date();
  if (canStartWriter()) refreshQuietHolds(scanTime);
  const dueItems = activityStore.listDueNotifications(scanTime.toISOString());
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
    const check = () => {
      const status = checkDueNotification(item, new Date());
      if (status === 'changed') {
        result.claimSkipped++;
        log?.('待处理通知已变更，跳过旧记录', undefined, notificationLogData(item, { event: 'notification_claim_skipped' }));
      }
      return typeof status === 'string' ? null : status;
    };
    let ready = check();
    if (!ready) continue;
    let dailyEmail: Awaited<ReturnType<typeof prepareDailyReminderEmail>> | undefined;
    let dailyAction: Awaited<ReturnType<typeof prepareDailyAction>>;
    let preparationFailure: { error: unknown } | undefined;
    if (isDailyAction(item) && item.channel !== 'browser') {
      const target = item.channel === 'email' ? db.getReminderEmail(item.userId) : null;
      try {
        if (target) dailyEmail = await prepareDailyReminderEmail(target, item.userId, item.sourceId, item.createdAt);
        else if (item.channel === 'in_app') dailyAction = await prepareDailyAction(item);
      } catch (error) {
        // A preparation failure follows the same bounded retry policy as other local failures.
        preparationFailure = { error };
      }
      if (!canStartWriter()) break;
      ready = check();
      if (!ready) continue;
      if (item.channel === 'email' && db.getReminderEmail(item.userId) !== target) {
        activityStore.suppressNotification(item.id);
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
    const recipient = item.channel === 'email' ? db.getReminderEmail(item.userId) : null;
    const lease = activityStore.leaseNotification(item.id, item.userId, ready.at, ready.revision);
    if (!lease) {
      result.claimSkipped += 1;
      log?.('通知未能领取，可能已被其他任务处理', undefined, notificationLogData(item, {
        event: 'notification_claim_skipped',
      }));
      continue;
    }
    result.claimed += 1;
    const claimedItem = activityStore.getNotification(item.id, item.userId) || item;
    log?.('通知已领取，准备处理', undefined, notificationLogData(claimedItem, {
      event: 'notification_claimed',
      attemptsAfterClaim: claimedItem.attempts,
    }));
    let externalAccepted = false;
    let submitted = false;
    let receipt: {recipient:string; id:string} | undefined;
    try {
      if (preparationFailure) throw preparationFailure.error;
      if (item.channel === 'email') {
        const email = recipient;
        log?.('邮件发送开始', undefined, notificationLogData(claimedItem, {
          event: 'email_send_started',
          recipient: item.sourceType === 'dot_daily' ? undefined : email || null,
        }));
        if (!email) throw new Error('用户没有可用的提醒邮箱');
        const beforeSubmission = (content: string) => {
          if (db.getReminderEmail(item.userId) !== email || !stillEligibleForEmail(claimedItem, new Date()) ||
              (item.sourceType === 'dot_daily' && !canDeliverDot(item.userId, item.sourceId, email))) {
            throw new Error('邮件提交前投递条件已变更');
          }
          const messageId = activityStore.startNotificationSubmission(lease, content);
          if (!messageId) throw new Error('邮件投递需重新核对');
          submitted = true;
          return messageId;
        };
        const emailStartedAt = Date.now();
        const sendResult = item.sourceType === 'dot_daily'
          ? await sendDotEdition(item.userId, email, item.sourceId, item.body, () => stillClaimed(item), beforeSubmission)
          : dailyEmail
          ? await dailyEmail(beforeSubmission)
          : ready.reportDate
            ? await sendDailyReportEmail(email, ready.reportDate, item.body, beforeSubmission)
            : item.kind === 'weekly_report' && item.sourceType === 'activity_report'
              ? await sendWeeklyActivityEmail(email, getActivityReport(item.userId, item.sourceId), beforeSubmission)
              : await sendQueuedNotificationEmail(email, claimedItem.title, claimedItem.body, beforeSubmission);
        assertSmtpRecipient(sendResult, email, item.sourceType === 'dot_daily');
        externalAccepted = true;
        if (item.sourceType==='dot_daily' && sendResult.messageId) receipt={recipient:email,id:sendResult.messageId};
        log?.('SMTP 已接受收件人', undefined, notificationLogData(claimedItem, {
          event: 'email_smtp_accepted',
          recipient: item.sourceType === 'dot_daily' ? undefined : email,
          durationMs: Date.now() - emailStartedAt,
          ...(item.sourceType==='dot_daily' ? {acceptedCount:1} : summarizeEmailSendResult(sendResult)),
        }));
      } else if(item.channel==='in_app') {
        const message = isDailyAction(item) ? dailyAction?.(lease) : deliverInApp(claimedItem, undefined, false, undefined, lease);
        if (!message) { activityStore.finishNotification(lease, 'suppressed'); continue; }
      } else {
        log?.('非邮件通知直接进入已发送状态', undefined, notificationLogData(claimedItem, {
          event: 'non_email_notification_marked_sent',
        }));
      }
      // The in-app producer commits the message and sent state together.
      if ((item.channel === 'email' && !activityStore.recordSmtpAcceptance(lease)) ||
          (item.channel === 'browser' && !activityStore.finishNotification(lease, 'accepted'))) {
        throw new Error('本次领取已结束，请核对回执');
      }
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
        // Only the local acknowledgement may be retried by this worker.
        result.failed++;
        log?.('SMTP 已接受，投递状态需核对', item.sourceType==='dot_daily'?undefined:error, { event: 'notification_delivery_unconfirmed', notificationId: item.id });
        break;
      }
      const dot = item.sourceType==='dot_daily';
      const failureMessage = dot ? (/^DOT_(MAIL_UNKNOWN|BINDING_CHANGED|INVALID_EDITION|REPORT_MISMATCH|UNPREPARED)$/.test(errorMessage(error))
        ? errorMessage(error) : 'DOT_DELIVERY_FAILED') : errorMessage(error);
      const failure = classifyMailFailure(error, recipient, submitted);
      const { outcome } = failure;
      const failureCode = dot ? null : failure.code;
      const errorEmailResult = dot ? null : failure.result;
      const recorded = activityStore.finishNotification(lease, outcome, failureMessage);
      result.failed += 1;
      const failedItem = activityStore.getNotification(item.id, item.userId) || claimedItem;
      if (!recorded || outcome === 'unknown') {
        log?.('邮件提交结果需核对', undefined, notificationLogData(failedItem, {
          event: 'notification_delivery_unconfirmed', retryScheduled: recorded && !!failedItem.nextRetryAt,
        }));
        continue;
      }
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
        retryScheduled: !!failedItem.nextRetryAt,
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
