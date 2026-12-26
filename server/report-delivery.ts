import { createHash } from 'node:crypto';
import * as activity from './activity-store.js';
import { getDailyReportDeliveryPolicy } from './daily-report-delivery-policy.js';
import { isValidDateKey } from './date-key.js';
import { getReminder } from './db.js';

export function hashDailyReport(markdown: string): string {
  return createHash('sha256').update(markdown, 'utf8').digest('hex');
}

type ReportReference = {
  date: string;
  source: activity.DailyReportSource;
  manual: boolean;
};

const manualKey = /^manual:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}:email$/;

// The first versions keyed by calendar day. Both automatic and confirmed
// manual keys written before source selection belong to Local only.
// Later revisions or explicit resends can replace the report's last notification
// pointer. The immutable owned copy must still match, even when it is not latest.
function dayReference(item: activity.NotificationDelivery): ReportReference | null {
  const { userId, sourceId: date, dedupeKey, body } = item;
  const prefix = `daily-report:${userId}:${date}:`;
  if (!dedupeKey.startsWith(prefix)) return null;
  const suffix = dedupeKey.slice(prefix.length);
  const source = suffix.startsWith('cloud:') ? 'cloud' : 'local';
  const qualified = suffix.startsWith(source + ':');
  const key = qualified ? suffix.slice(source.length + 1) : suffix;
  const manual = manualKey.test(key);
  if (manual || (!qualified && key === 'email')) {
    if (!activity.hasReceivedReportSnapshot(userId, date, source, body)) return null;
  } else {
    const hash = hashDailyReport(body);
    if (key !== `content:${hash}:email`) return null;
    const row = activity.getDailyReportCandidate(userId, date, source, hash);
    if (row?.deliveryStatus !== 'received' || row.markdown !== body) return null;
  }
  return { date, source, manual };
}

function editionReference(item: activity.NotificationDelivery): ReportReference | null {
  // V2 stores the edition ID as source_id. Its content hash covers the canonical
  // digest, not the encoded publication, so compare the actual frozen body.
  const row = activity.getDailyReportById(item.sourceId, item.userId);
  if (!row || row.source !== 'cloud' || row.deliveryStatus !== 'received' || row.markdown !== item.body
    || !isValidDateKey(row.reportDate) || item.dedupeKey !== `daily-report-v2:${item.userId}:${row.reportDate}:email`) return null;
  return { date: row.reportDate, source: 'cloud', manual: false };
}

export function reportEmailDate(item: activity.NotificationDelivery): string | null {
  if (!item.userId || item.channel !== 'email' || item.kind !== 'daily_report' || item.instanceId !== null) return null;
  if (item.sourceType === 'dot_daily') {
    // The caller must also enforce the separate Dot account, date and recipient checks.
    return isValidDateKey(item.sourceId) && item.dedupeKey === `daily-report-v2:${item.userId}:${item.sourceId}:email`
      && activity.hasReceivedReportSnapshot(item.userId, item.sourceId, 'cloud', item.body) ? item.sourceId : null;
  }
  if (item.sourceType !== 'daily_report') return null;
  const ref = isValidDateKey(item.sourceId) ? dayReference(item) : editionReference(item);
  if (!ref) return null;
  if (ref.manual || activity.isConfirmedReportRetry(item.id, item.userId)) return ref.date;
  return getReminder(item.userId)?.report_email_enabled === 1
    && getDailyReportDeliveryPolicy(item.userId).sources.includes(ref.source) ? ref.date : null;
}
