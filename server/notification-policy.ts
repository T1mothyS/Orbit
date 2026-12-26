import * as activity from './activity-store.js';
import * as db from './db.js';
import { cycleNotice, cycleOccurrence, cycleScheduledAt } from './cycle-notification.js';
import { cycleReminderDates, readCurrentReminderSource, todayInTimezone } from './reminder-store.js';
import { getSchedule, type Schedule } from './schedule-store.js';
import { adjustQuietTime, quietDeadline } from './notification-quiet.js';
import { parseScheduleStart } from './schedule-time.js';
import { reportEmailDate } from './report-delivery.js';

export function quietAdjustedDate(userId: string, scheduledAt: string): string {
  return adjustQuietTime(db.getReminder(userId), scheduledAt);
}

export function notificationTiming(userId: string, scheduledAt = new Date().toISOString()) {
  const until = currentQuietEnd(userId, scheduledAt);
  return { scheduledAt, quietUntil: until && until !== scheduledAt ? until : undefined };
}

function currentQuietEnd(userId: string, at: string): string | null {
  return quietDeadline(db.getReminder(userId), at);
}

export function refreshQuietHolds(now: Date, foreground = false) {
  activity.refreshQuietHolds(now.toISOString(), currentQuietEnd, foreground);
}

/** The exception applies only to the original timed occurrence in the fifteen minutes before it starts. */
export function priorityWindow(schedule: Schedule, timezone: string, now: Date): { remaining: number } | { excluded: string } {
  if (schedule.type !== 'event' && schedule.type !== 'todo') return { excluded: 'notEventOrTodo' };
  if (schedule.priority !== 'high') return { excluded: 'notHighPriority' };
  if (schedule.is_completed) return { excluded: 'completed' };
  if (schedule.all_day) return { excluded: 'allDay' };
  if (schedule.is_unscheduled) return { excluded: 'unscheduled' };
  if (!/[T ]\d{2}:\d{2}/.test(schedule.start_time)) return { excluded: 'missingExplicitStart' };
  const start = parseScheduleStart(schedule.start_time, timezone);
  if (!start) return { excluded: 'invalidStart' };
  const remaining = start.getTime() - now.getTime();
  return remaining > 0 && remaining <= 15 * 60_000 ? { remaining } : { excluded: 'outsideWindow' };
}

export function priorityOccurrence(schedule: Schedule): string {
  return `high-priority:${schedule.id}:${schedule.start_time}`;
}

type Eligible = { at: string; revision?: activity.CycleRevision; reportDate?: string };
type Disposition = Eligible | 'suppressed' | 'invalidZone' | { until: string; reason: 'schedule' | 'quiet' };

function disposition(item: activity.NotificationDelivery, now: Date): Disposition {
  // An immediate send is tied to its live authenticated request.
  if (item.sourceType === 'manual_digest' || item.kind === 'manual_daily_digest') return 'suppressed';
  const user = db.getUserById(item.userId);
  if (!user || user.disabled || (item.sourceType === 'system_event' && user.role !== 'admin')) return 'suppressed';
  const at = now.toISOString();
  const preference = db.getReminder(item.userId);
  if (item.kind === 'high_priority_schedule') {
    if (item.channel !== 'email' || item.sourceType !== 'schedule') return 'suppressed';
    const task = getSchedule(item.sourceId);
    const timezone = preference?.timezone || process.env.APP_TIMEZONE || 'Asia/Shanghai';
    return task && task.user_id === item.userId && item.dedupeKey === priorityOccurrence(task)
      && 'remaining' in priorityWindow(task, timezone, now) ? { at } : 'suppressed';
  }
  if (item.channel === 'browser' && preference?.browser_enabled === 0) return 'suppressed';
  if (item.channel === 'in_app' && preference?.in_app_enabled !== 1) return 'suppressed';
  if (item.sourceType === 'digest' && preference?.enabled !== 1) return 'suppressed';
  // Reports and owner mail have separate opt-ins. A personal weekly report uses the ordinary channels.
  if (item.channel === 'email' && ['reminder', 'schedule', 'digest', 'activity_report'].includes(item.sourceType)
    && preference?.email_enabled === 0) return 'suppressed';
  let revision: activity.CycleRevision | undefined;
  let reportDate: string | undefined;
  if (item.sourceType === 'daily_report' || item.sourceType === 'dot_daily' || item.kind === 'daily_report') {
    reportDate = reportEmailDate(item) ?? undefined;
    if (!reportDate) return 'suppressed';
  }
  if (item.sourceType === 'schedule') {
    const task = getSchedule(item.sourceId);
    if (!task || task.user_id !== item.userId || task.is_completed) return 'suppressed';
  }
  if (item.sourceType === 'reminder' && (item.instanceId || item.dedupeKey.startsWith('cycle:'))) {
    const current = readCurrentReminderSource(item.userId, item.sourceId);
    if (!current?.task.enabled || current.cycle.id !== item.instanceId
      || !['pending', 'expired'].includes(current.cycle.status)) return 'suppressed';
    if (item.dedupeKey.startsWith('cycle:')) {
      const { task, cycle } = current;
      const occurrence = cycleReminderDates(task, cycle).find(({ type, date }) => type === item.kind
        && item.dedupeKey === cycleOccurrence(cycle.id, type, date) + ':' + item.channel);
      if (!occurrence) return 'suppressed';
      // Reconfiguring the hour reuses this key. Keep the pending delivery for its new time.
      const scheduled = cycleScheduledAt(task, occurrence.date);
      if (!scheduled) return 'suppressed';
      if (scheduled > at) return { until: scheduled, reason: 'schedule' };
      // Edits during an in-flight attempt cannot change its snapshot. If it fails,
      // bind the new claim to the current text and clock of this exact occurrence.
      if (item.status !== 'sent') {
        const { title, body } = cycleNotice(task, cycle, occurrence.type, occurrence.date,
          occurrence.date < todayInTimezone(task.timezone, now));
        if (item.scheduledAt !== scheduled || item.title !== title || item.body !== body) {
          revision = { scheduledAt: scheduled, title, body };
        }
      }
    }
  }
  const until = currentQuietEnd(item.userId, at);
  if (until === null) return 'invalidZone';
  return until > at ? { until, reason: 'quiet' } : { at, revision, reportDate };
}

// A synchronous callback between claim and SMTP may have changed the account,
// occurrence or cutoff. Never send a different rendered message under the claim.
export function stillEligibleForEmail(item: activity.NotificationDelivery, now: Date): boolean {
  const result = disposition(item, now);
  return typeof result === 'object' && 'at' in result && !result.revision;
}

/** Run synchronously, immediately before claiming. Async preparation must recheck the original snapshot. */
export function checkDueNotification(item: activity.NotificationDelivery, now: Date): 'changed' | 'blocked' | Eligible {
  if (!activity.isCurrentDueNotification(item, now.toISOString())) return 'changed';
  const decision = disposition(item, now);
  if (typeof decision === 'object' && 'at' in decision) return decision;
  if (decision === 'suppressed') activity.suppressNotification(item.id);
  else if (decision === 'invalidZone') activity.suppressNotification(item.id, '提醒时区或静默时间无效，请检查设置');
  else activity.deferNotification(item.id, decision.until, decision.reason, now.toISOString());
  return 'blocked';
}

/** Visibility is read-only. A preference change cannot retract a recorded delivery. */
export function availableBrowserPopups(userId: string, now = new Date()): activity.NotificationDelivery[] {
  return activity.listBrowserPopups(userId, now, item => {
    const decision = disposition(item, now);
    return typeof decision === 'object' && 'at' in decision;
  });
}
