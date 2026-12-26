import * as store from './activity-store.js';
import * as db from './db.js';
import { validateDailyReportInput } from './daily-report-service.js';
import { canDeliverDot, canSubmitDot } from './dot-daily.js';
import { inspect } from './dot-once.js';
import { enqueueUserEmailNotificationDetailed } from './notification-service.js';

export function submitDot(userId: string, input: unknown) {
  if (!canSubmitDot(userId)) throw new Error('DOT_DISABLED');
  let report: ReturnType<typeof inspect>;
  try {
    report = inspect(input);
    validateDailyReportInput(report.date, report.body);
  } catch {
    throw new Error('DOT_INVALID_EDITION');
  }
  const { date, body, contentHash, count } = report;
  const deliver = canDeliverDot(userId, date, db.getReminderEmail(userId));
  let record = store.getDailyReportCandidate(userId, date, 'cloud', contentHash);
  if (!record) {
    record = store.createDailyReport({
      userId, reportDate: date, source: 'cloud', deliveryStatus: deliver ? 'received' : 'candidate',
      markdown: body, contentHash,
    });
  }
  const receipt = { date, count, contentHash };
  if (!deliver) return { ...receipt, status: 'SAVED' };
  if (record.emailNotificationId || store.dailyReportHasAutomaticDelivery(userId, date, record.id)) {
    return { ...receipt, status: 'ALREADY_RESERVED' };
  }
  if (record.deliveryStatus === 'candidate' && !store.promoteDailyReportCandidate(record.id, userId)) {
    throw new Error('DOT_SAVE_FAILED');
  }
  const queued = enqueueUserEmailNotificationDetailed({
    userId, sourceType: 'dot_daily', sourceId: date, kind: 'daily_report',
    title: 'AI 与科技日报 · ' + date, body, maxAttempts: 1,
    dedupeKey: 'daily-report-v2:' + userId + ':' + date + ':email',
  });
  if (!queued.created) return { ...receipt, status: 'ALREADY_RESERVED' };
  store.attachDailyReportNotification(record.id, userId, queued.notification.id);
  return { ...receipt, status: 'QUEUED' };
}
