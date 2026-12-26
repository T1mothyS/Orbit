import {
  claimDelivery,
  getDueReminders,
  markDeliveryFailed,
  markDeliverySent,
} from './reminder-store.js';
import { enqueueUserNotificationDetailed, type NotificationLogger } from './notification-service.js';
import { cycleNotice } from './cycle-notification.js';

export async function processCycleReminders(log?: NotificationLogger, now = new Date()): Promise<void> {
  const dueReminders = getDueReminders(now);
  for (const reminder of dueReminders) {
    if (!claimDelivery(reminder.id)) continue;

    try {
      const notifications = enqueueUserNotificationDetailed({
        userId: reminder.task.userId,
        sourceType: 'reminder',
        sourceId: reminder.task.id,
        instanceId: reminder.cycle.id,
        ...cycleNotice(reminder.task, reminder.cycle, reminder.reminderType, reminder.scheduledDate, reminder.delayed),
        log,
      });
      markDeliverySent(reminder.id);
      log?.('周期提醒已进入通知队列', undefined, {
        event: 'cycle_reminder_enqueue',
        userId: reminder.task.userId,
        taskId: reminder.task.id,
        cycleId: reminder.cycle.id,
        reminderType: reminder.reminderType,
        scheduledDate: reminder.scheduledDate,
        delayed: reminder.delayed,
        queuedCount: notifications.length,
        createdCount: notifications.filter(item => item.created).length,
        deduplicatedCount: notifications.filter(item => !item.created).length,
        notificationIds: notifications.map(item => item.notification.id),
      });
    } catch (error) {
      markDeliveryFailed(reminder.id, error instanceof Error ? error.message : String(error));
      log?.('周期提醒入队失败', error, {
        event: 'cycle_reminder_enqueue_failed',
        userId: reminder.task.userId,
        taskId: reminder.task.id,
        cycleId: reminder.cycle.id,
        reminderType: reminder.reminderType,
        scheduledDate: reminder.scheduledDate,
        delayed: reminder.delayed,
      });
    }
  }
}
