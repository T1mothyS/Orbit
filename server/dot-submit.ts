import { withPersistenceTransaction } from './persistence.js';
import * as store from './activity-store.js';
import * as db from './db.js';
import { validateDailyReportInput } from './daily-report-service.js';
import { canDeliverDot, canSubmitDot } from './dot-daily.js';
import { inspectEdition, parseEdition } from './dot-edition.js';
import { enqueueUserEmailNotificationDetailed } from './notification-service.js';

export function submitDot(userId: string, input: unknown) {
  if (!canSubmitDot(userId)) throw new Error('DOT_DISABLED');
  let report: ReturnType<typeof inspectEdition>;
  try {
    report = inspectEdition(input,date=>Array.from({length:7},(_,i)=>
      new Date(Date.parse(date)-(i+1)*86400000).toISOString().slice(0,10))
      .flatMap(day=>store.receivedCloudEditions(userId,day))
      .flatMap(record=>parseEdition(record.markdown)?.items ?? []));
    validateDailyReportInput(report.date, report.body);
  } catch {
    throw new Error('DOT_INVALID_EDITION');
  }
  return withPersistenceTransaction(() => reserveEdition(userId, report));
}

function reserveEdition(userId: string, report: ReturnType<typeof inspectEdition>) {
  const { date, body, contentHash, count, number } = report;
  const deliver = canDeliverDot(userId, date, db.getReminderEmail(userId));
  const dedupeKey = number ? `dot-update:${userId}:${date}:${number}` : `daily-report-v2:${userId}:${date}:email`;
  const reserved = store.editionReservation(userId, dedupeKey);
  if (number && reserved && reserved.body !== body) throw new Error('DOT_UPDATE_CONFLICT');
  let record = store.getDailyReportCandidate(userId, date, 'cloud', contentHash);
  if (!record) {
    record = store.createDailyReport({
      userId, reportDate: date, source: 'cloud', deliveryStatus: 'candidate',
      markdown: body, contentHash,
    });
  }
  const receipt = { date, count, contentHash, ...(number ? { update: number } : {}) };
  if (!deliver) return { ...receipt, status: 'SAVED' };
  const sameReservation = reserved?.sourceType === 'dot_daily' && reserved.body === body;
  if (record.emailNotificationId || (!number && !sameReservation && store.dailyReportHasAutomaticDelivery(userId, date, record.id))) {
    return { ...receipt, status: 'ALREADY_RESERVED' };
  }
  const queued = enqueueUserEmailNotificationDetailed({
    userId, sourceType: 'dot_daily', sourceId: date, kind: 'daily_report',
    title: body.split('\n', 1)[0].slice(2), body, maxAttempts: 1,
    dedupeKey,
  });
  if (!queued.created && (queued.notification.sourceType !== 'dot_daily' || queued.notification.body !== body)) {
    return { ...receipt, status: 'ALREADY_RESERVED' };
  }
  if (record.deliveryStatus === 'candidate' && !store.promoteDailyReportCandidate(record.id, userId)) {
    throw new Error('DOT_ALREADY_QUEUED');
  }
  if (!store.attachDailyReportNotification(record.id, userId, queued.notification.id)) throw new Error('DOT_ATTACH_FAILED');
  return { ...receipt, status: queued.created ? 'QUEUED' : 'ALREADY_RESERVED' };
}
