import {
  claimDelivery,
  getDueReminders,
  markDeliveryFailed,
  markDeliverySent,
} from './reminder-store.js';
import { enqueueUserNotificationDetailed, type NotificationLogger } from './notification-service.js';
import { cycleNotice } from './cycle-notification.js';
import { withPersistenceTransaction } from './persistence.js';

function reportLogFailure() {
  console.warn('周期提醒日志记录失败');
}

export async function processCycleReminders(log?: NotificationLogger, now = new Date()): Promise<void> {
  const reports: Parameters<NotificationLogger>[] = [];
  try {
    for (const reminder of getDueReminders(now)) {
      if (!claimDelivery(reminder.id, reminder.attempts)) continue;
      const attempt = reminder.attempts + 1;
      const identity = {
        userId: reminder.task.userId,
        taskId: reminder.task.id,
        cycleId: reminder.cycle.id,
        reminderType: reminder.reminderType,
        scheduledDate: reminder.scheduledDate,
        delayed: reminder.delayed,
      };
      const staged: Parameters<NotificationLogger>[] = [];
      try {
        const notifications = withPersistenceTransaction(() => {
          const queued = enqueueUserNotificationDetailed({
            userId: reminder.task.userId,
            sourceType: 'reminder',
            sourceId: reminder.task.id,
            instanceId: reminder.cycle.id,
            ...cycleNotice(reminder.task, reminder.cycle, reminder.reminderType, reminder.scheduledDate, reminder.delayed),
            log: log ? (...args) => { staged.push(args); } : undefined,
          });
          if (queued.some(item => !item.notification)) throw new Error('周期通知入队不完整');
          if (!markDeliverySent(reminder.id, attempt)) throw new Error('保存周期提醒入队状态失败');
          return queued;
        });
        if (log) reports.push(...staged, ['周期提醒已进入通知队列', undefined, {
          event: 'cycle_reminder_enqueue', ...identity,
          queuedCount: notifications.length,
          createdCount: notifications.filter(item => item.created).length,
          deduplicatedCount: notifications.filter(item => !item.created).length,
          notificationIds: notifications.map(item => item.notification.id),
        }]);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (!markDeliveryFailed(reminder.id, detail, attempt)) throw error;
        if (log) reports.push(['周期提醒入队失败', error, { event: 'cycle_reminder_enqueue_failed', ...identity }]);
      }
    }
  } finally {
    // Observers run after the scan, never between claim, enqueue and commit.
    if (log) for (const args of reports) {
      try { void Promise.resolve(log(...args)).catch(reportLogFailure); }
      catch { reportLogFailure(); }
    }
  }
}
