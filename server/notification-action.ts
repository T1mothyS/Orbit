import { queryAll, queryOne, run } from './database/connection.js';
import * as activity from './activity-store.js';
import { getSchedule } from './schedule-store.js';
import { readCurrentReminderSource, readReminderProjectionSources } from './reminder-store.js';
import { isReminderLinkedSchedule, reminderScheduleId } from './reminder-calendar-sync.js';
import { scheduleFingerprint } from './ai-plan.js';
import { withPersistenceTransaction } from './persistence.js';

export interface ProactiveEvent {
  id: string; user_id: string; schedule_id: string; instance_id: string | null;
  expected_state: string; trigger_at: string; state: string; message_id: string | null;
  handled_action?: string; handled_at?: string; next_reminder_at?: string;
}
type Message = { message_id: string; role: string; orbit_meta: string; schedule_items: string | null; delivery_key?: string };
type Target = { scheduleId: string; taskId?: string; instanceId: string | null; expected: string };

function card(row?: Message) {
  if (!row) return;
  try {
    const meta = JSON.parse(row.orbit_meta);
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      return { messageId: row.message_id, role: row.role, meta, items: row.schedule_items, key: row.delivery_key };
    }
  } catch { /* A damaged link cannot confer actions or observations. */ }
}

export function linkedCard(userId: string, id: string) {
  return card(queryOne<Message>(
    `SELECT n.message_id, n.delivery_key, m.orbit_meta, m.role, m.schedule_items FROM orbit_notification_messages n
       JOIN ai_schedule_messages m ON m.id=n.message_id AND m.user_id=n.user_id
      WHERE n.user_id=? AND n.notification_id=?`, [userId, id]));
}

export function matchesCard(message: ReturnType<typeof linkedCard>, id: string, messageId: string) {
  return message?.messageId === messageId && message.role === 'assistant' &&
    message.meta.origin === 'notification' && message.meta.notificationId === id;
}

function snapshotMatches(items: string | null, expected: string) {
  try {
    const list = items && JSON.parse(items);
    return Array.isArray(list) && list.length === 1 && scheduleFingerprint(list[0]) === expected;
  } catch { return false; }
}

function target(userId: string, scheduleId: string, instanceId: string | null, expected: string, taskId?: string): Target | undefined {
  const schedule = getSchedule(scheduleId);
  if (!schedule || schedule.user_id !== userId || schedule.is_completed || scheduleFingerprint(schedule) !== expected) return;
  if (taskId) {
    const current = readCurrentReminderSource(userId, taskId);
    if (!instanceId || reminderScheduleId(instanceId) !== scheduleId || !current?.task.enabled ||
        current.cycle.id !== instanceId || !['pending', 'expired'].includes(current.cycle.status)) return;
  } else if (instanceId !== null || isReminderLinkedSchedule(scheduleId)) return;
  const proofs = activity.listCompletions(userId, { sourceType: taskId ? 'reminder' : 'schedule', sourceId: taskId ?? scheduleId });
  if (proofs.some(row => !row.reopenedAt && (!taskId || row.instanceId === instanceId))) return;
  return { scheduleId, taskId, instanceId, expected };
}

function untouched(event: ProactiveEvent) {
  return event.handled_action == null && event.handled_at == null && event.next_reminder_at == null;
}

export function awaitingMessage(event: ProactiveEvent) {
  return (event.state === 'pending' || event.state === 'discarded') && event.message_id === null && untouched(event);
}

function triggerTime(value: string) {
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN;
}

// Older records can spell the same instant with different offsets. The database key compares raw text.
export function occurrence(userId: string, scheduleId: string, trigger: string) {
  const at = triggerTime(trigger);
  if (!Number.isFinite(at)) return { conflict: true } as const;
  const rows = queryAll<ProactiveEvent>(
    'SELECT * FROM orbit_proactive_events WHERE user_id=? AND schedule_id=?', [userId, scheduleId],
  ).filter(event => triggerTime(event.trigger_at) === at);
  return { conflict: rows.length > 1, event: rows[0], trigger: new Date(at).toISOString() };
}

// A card can originate from the ordinary queue or the proactive worker. The
// same occurrence can use either path, but only its exact message may act.
export function notificationAction(item: activity.NotificationDelivery, message: ReturnType<typeof linkedCard>, messageId?: string) {
  if (!message || !matchesCard(message, item.id, messageId ?? message.messageId) ||
      item.channel !== 'in_app' || item.status !== 'sent' || !item.sentAt ||
      (item.sourceType !== 'schedule' && item.sourceType !== 'reminder')) return;
  const { userId, sourceId, instanceId, sourceType } = item;
  const { object, expectedState, eventId } = message.meta;
  if (!object || object.type !== sourceType || object.id !== sourceId || (object.instanceId ?? null) !== instanceId ||
      !expectedState || !snapshotMatches(message.items, expectedState) ||
      activity.notificationReceipt(item.id, userId)?.state !== 'sent') return;
  const at = triggerTime(item.scheduledAt);
  if (!Number.isFinite(at) || message.key !== `${sourceType}:${sourceId}:${instanceId || ''}:${new Date(at).toISOString()}`) return;
  const scheduleId = sourceType === 'schedule' ? sourceId : instanceId && reminderScheduleId(instanceId);
  if (!scheduleId) return;
  const current = target(userId, scheduleId, instanceId, expectedState, sourceType === 'reminder' ? sourceId : undefined);
  if (!current) return;
  if (eventId !== undefined && (typeof eventId !== 'string' || !eventId)) return;
  const point = occurrence(userId, scheduleId, item.scheduledAt);
  if (point.conflict) return;
  const { event, trigger } = point;
  if (eventId && eventId !== event?.id) return;
  if (event) {
    if (event.instance_id !== instanceId || event.expected_state !== expectedState) return;
    // The normal queue may deliver before proactive generation finishes or after it stopped.
    const unused = !eventId && awaitingMessage(event);
    if (!unused && (event.state !== 'sent' || !untouched(event) || event.message_id !== message.messageId)) return;
  }
  return { ...current, event, trigger };
}

export function eventForNotification(userId: string, id: string) {
  return withPersistenceTransaction(() => {
    const item = activity.getNotification(id, userId);
    const message = linkedCard(userId, id);
    const ready = item && notificationAction(item, message);
    if (!item || !message || !ready) throw new Error('通知已失效或不支持事项操作');
    if (ready.event && message.meta.eventId === ready.event.id) return ready.event.id;
    const eventId = ready.event?.id ?? `notification:${id}`;
    if (!ready.event) {
      if (queryOne('SELECT id FROM orbit_proactive_events WHERE id=?', [eventId])) throw new Error('提醒关联已失效');
      run(`INSERT INTO orbit_proactive_events (id,user_id,schedule_id,instance_id,expected_state,trigger_at,state,message_id,created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`, [eventId, userId, ready.scheduleId, ready.instanceId, ready.expected, ready.trigger,
        'sent', message.messageId, new Date().toISOString()]);
    } else if (ready.event.state !== 'sent') {
      const linked = run(`UPDATE orbit_proactive_events SET state='sent',message_id=?
        WHERE user_id=? AND id=? AND message_id IS NULL AND state IN ('pending','discarded')
          AND handled_action IS NULL AND handled_at IS NULL AND next_reminder_at IS NULL`,
        [message.messageId, userId, eventId]);
      if (linked.changes !== 1) throw new Error('提醒关联已失效');
    }
    run('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=? AND user_id=?',
      [JSON.stringify({ ...message.meta, eventId }), message.messageId, userId]);
    return eventId;
  });
}

export function eventTarget(event: ProactiveEvent) {
  if (event.state !== 'sent' || !event.message_id || !untouched(event)) return;
  const { user_id: userId, schedule_id: scheduleId, instance_id: instanceId } = event;
  const message = card(queryOne<Message>(
    'SELECT id AS message_id, role, orbit_meta, schedule_items FROM ai_schedule_messages WHERE user_id=? AND id=?',
    [userId, event.message_id]));
  if (!message || message.role !== 'assistant' || message.meta.eventId !== event.id) return;
  if (message.meta.origin === 'notification') {
    const id = message.meta.notificationId;
    if (typeof id !== 'string' || !id) return;
    const item = activity.getNotification(id, userId);
    const ready = item && notificationAction(item, linkedCard(userId, id), event.message_id);
    return ready?.event?.id === event.id ? ready : undefined;
  }
  // Older installations stored a proactive message before the notification queue existed.
  if (message.meta.origin !== 'proactive' || message.meta.notificationId !== undefined ||
      message.meta.scheduleId !== scheduleId || message.meta.triggerAt !== event.trigger_at ||
      !snapshotMatches(message.items, event.expected_state) ||
      queryOne('SELECT notification_id FROM orbit_notification_messages WHERE user_id=? AND message_id=?', [userId, event.message_id])) return;
  const point = occurrence(userId, scheduleId, event.trigger_at);
  if (point.conflict || point.event?.id !== event.id) return;
  const taskId = instanceId ? readReminderProjectionSources(userId, true).find(p => p.cycle?.id === instanceId)?.task.id : undefined;
  return target(userId, scheduleId, instanceId, event.expected_state, taskId);
}
