import { createHash } from 'node:crypto';
import * as db from './db.js';
import { getDailyReportDeliveryPolicy } from './daily-report-delivery-policy.js';
import { localDate } from './dot-once.js';

export const DOT_DAILY_SCOPE = 'daily_report:dot_submit';
export const DOT_PREFLIGHT_TOOL = 'daily_report.dot_preflight';
export const DOT_DAILY_TOOL = 'daily_report.dot_submit';

export function dotDailyEnabled() {
  return process.env.ORBIT_DOT_DAILY === 'true' && !!process.env.ORBIT_DOT_USER
    && process.env.ORBIT_DOT_OWNER_ONCE !== 'true' && process.env.ORBIT_DOT_VALIDATE !== 'true'
    && process.env.ORBIT_DOT_LOCAL !== 'true' && process.env.DIGEST_SHADOW_ONLY !== 'true';
}

export function canSubmitDot(userId: string) {
  return dotDailyEnabled() && userId === process.env.ORBIT_DOT_USER && db.getUserById(userId)?.disabled === 0;
}

// Check again when the worker picks up a deferred edition. Never take a recipient from the draft.
export function canDeliverDot(userId: string, date: string, email: string | null) {
  return canSubmitDot(userId) && date === localDate(Date.now())
    && db.getReminder(userId)?.report_email_enabled === 1
    && getDailyReportDeliveryPolicy(userId).sources.includes('cloud')
    && !!email && email.length <= 254 && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)
    && createHash('sha256').update(email).digest('hex') === process.env.DOT_OWNER_MAIL_HASH;
}
