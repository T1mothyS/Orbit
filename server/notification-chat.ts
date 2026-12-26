import type { InAppObservation, InAppReceipt } from '../src/utils/in-app-observation.js';
import { activityReportChatText, activityReportChatCard } from './activity-report-chat.js';
import { dailyActionSummary, freezeDailyAction, getDailyActionSnapshot } from './daily-action.js';
import { randomUUID } from 'node:crypto';
import { queryAll, queryOne, run } from './database/connection.js';
import { getReminder, getUserById, upsertReminder } from './db.js';
import { getSchedule } from './schedule-store.js';
import { readReminderProjectionSources } from './reminder-store.js';
import { ensureDefaultConversation } from './orbit-store.js';
import { withPersistenceTransaction } from './persistence.js';
import { scheduleFingerprint } from './ai-plan.js';
import { orbitObjectPath, type OrbitObject } from '../src/utils/orbit-links.js';
import * as activity from './activity-store.js';
import { getDailyWeather, getWeatherErrorKind, reminderWeatherLocation } from './weather-service.js';
import { addLog } from './log-service.js';
import type { DailyActionMeta, DailyActionWeather } from '../src/utils/daily-action.js';
import { checkDueNotification, refreshQuietHolds } from './notification-policy.js';
import { listSystemEvents, systemEventRoleAllowed } from './system-events.js';

export function inAppEnabled(userId:string) {return getReminder(userId)?.in_app_enabled === 1;}
export function setInAppEnabled(userId:string,enabled:boolean) {
  const current=getReminder(userId);
  // The notifications preference is the single source of truth, including legacy API callers.
  run('UPDATE orbit_preferences SET proactive_enabled=0 WHERE user_id=?',[userId]);
  const now=new Date().toISOString();
  return upsertReminder({...current,id:current?.id||randomUUID(),user_id:userId,enabled:current?.enabled??0,hour:current?.hour??8,minute:current?.minute??0,in_app_enabled:enabled?1:0,created_at:current?.created_at||now,updated_at:now});
}
export function notificationObject(item:activity.NotificationDelivery):OrbitObject|undefined {
  if(item.sourceType==='schedule') {const s=getSchedule(item.sourceId);if(s?.user_id===item.userId)return {type:'schedule',id:s.id,date:s.start_time.slice(0,10)};}
  if(item.sourceType==='reminder') {const p=readReminderProjectionSources(item.userId).find(p=>p.task.id===item.sourceId&&(!item.instanceId||p.cycle?.id===item.instanceId));if(p)return {type:'reminder',id:p.task.id,instanceId:item.instanceId||undefined};}
  if(item.sourceType==='activity_report'&&queryOne('SELECT id FROM orbit_activity_reports WHERE id=? AND user_id=?',[item.sourceId,item.userId]))return {type:'activity-report',id:item.sourceId};
  return undefined;
}
export function isDailyAction(item: activity.NotificationDelivery) {
  return item.sourceType === 'digest' && item.kind === 'daily_digest';
}

export async function deliverDailyAction(item: activity.NotificationDelivery, weatherForDate = getDailyWeather) {
  const deliver = await prepareDailyAction(item, weatherForDate);
  return deliver?.();
}

export async function prepareDailyAction(item: activity.NotificationDelivery, weatherForDate = getDailyWeather) {
  const preference = getReminder(item.userId);
  if (preference?.enabled !== 1 || preference.in_app_enabled !== 1 || getUserById(item.userId)?.disabled) return;
  const location = reminderWeatherLocation(preference);
  let weather: DailyActionWeather = { state: 'unconfigured' };
  if (location) {
    const place = preference.home_location_name || '';
    try {
      const result = await weatherForDate(location, item.sourceId);
      weather = { state: 'available', place, code: result.weatherCode, description: result.description,
        low: result.temperatureMin, high: result.temperatureMax, rain: result.precipitationProbabilityMax,
        cached: result.source === 'cache' || result.isStale };
    } catch (error) {
      weather = { state: 'unavailable', place };
      addLog('warn', 'weather', '站内每日提醒天气获取失败', {
        event: 'daily_action_weather_failed', userId: item.userId, date: item.sourceId, failureKind: getWeatherErrorKind(error),
      });
    }
  }
  return (lease?: activity.NotificationLease) => {
    const snapshot = getDailyActionSnapshot(item.userId, item.sourceId);
    return deliverInApp({ ...item, title: `今日行动提醒 · ${snapshot.items.length} 项待处理`, body: dailyActionSummary(snapshot) },
      undefined, false, { ...freezeDailyAction(snapshot), weather }, lease);
  };
}

export function deliverInApp(item:activity.NotificationDelivery,eventId?:string,enhanced=false,
  dailyAction?: DailyActionMeta, lease?: activity.NotificationLease):string|undefined {
  const commitDelivery = () => {
    if (!lease) return activity.markNotificationSent(item.id);
    if (lease.deliveryId !== item.id || lease.userId !== item.userId || !activity.finishNotification(lease, 'accepted')) {
      throw new Error('站内通知领取已失效');
    }
  };
  if(!inAppEnabled(item.userId)||getUserById(item.userId)?.disabled)return;
  if(item.sourceType==='system_event'&&!systemEventRoleAllowed(item.userId))return;
  const ref=notificationObject(item);
  if(['schedule','reminder','activity_report'].includes(item.sourceType)&&!ref)return;
  if(ref?.type==='schedule'&&getSchedule(ref.id)?.is_completed)return;
  if(ref?.type==='reminder'){const p=readReminderProjectionSources(item.userId).find(p=>p.task.id===ref.id&&p.cycle?.id===ref.instanceId);if(!p?.task.enabled||!p.current||!p.cycle||!['pending','expired'].includes(p.cycle.status))return;}
  if(item.sourceType==='digest'&&getReminder(item.userId)?.enabled!==1)return;
  const deliveryKey=`${item.sourceType}:${item.sourceId}:${item.instanceId||''}:${new Date(item.scheduledAt).toISOString()}`;
  return withPersistenceTransaction(()=>{
    const previous=queryOne<{message_id:string}>('SELECT message_id FROM orbit_notification_messages WHERE user_id=? AND (notification_id=? OR delivery_key=?)',[item.userId,item.id,deliveryKey]);
    if(previous){
      if(eventId){const row=queryOne<{orbit_meta:string}>('SELECT orbit_meta FROM ai_schedule_messages WHERE id=? AND user_id=?',[previous.message_id,item.userId]);if(row)run('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=? AND user_id=?',[JSON.stringify({...JSON.parse(row.orbit_meta),eventId,enhanced}),previous.message_id,item.userId]);}
      commitDelivery();return previous.message_id;
    }
    const cid=ensureDefaultConversation(item.userId),id=randomUUID(),at=new Date().toISOString();
    const schedule=ref?.type==='schedule'?getSchedule(ref.id):undefined;
    const linkedSchedule=schedule||(ref?.type==='reminder'&&ref.instanceId?getSchedule(`reminder-cycle:${ref.instanceId}`):undefined);
    // Daily actions retain full immutable facts in orbit_meta. schedule_items is
    // reserved for live object cards so history hydration cannot rewrite a snapshot.
    const digestItems = dailyAction ? [] : undefined;
    const meta={dailyAction,sourceLabel:({schedule:'日程',reminder:'周期提醒',activity_report:'个人周报',digest:'每日行动提醒',system_event:'系统事件'} as Record<string,string>)[item.sourceType]||'用户通知',origin:'notification',notificationId:item.id,eventId,enhanced,object:ref,expectedState:linkedSchedule?scheduleFingerprint(linkedSchedule):undefined,href:item.sourceType==='digest'?'/today':ref?orbitObjectPath(ref):undefined};
    const body=item.kind==='weekly_report' && item.sourceType==='activity_report' ? activityReportChatText(item.userId, item.sourceId, activity.notificationWeeklyInsights(item)) : item.body;
    run('INSERT INTO ai_schedule_messages (id,user_id,role,type,content,schedule_items,created_at,conversation_id,orbit_meta) VALUES (?,?,?,?,?,?,?,?,?)',[id,item.userId,'assistant','text',`${item.title}\n\n${body}`,digestItems ? JSON.stringify(digestItems) : linkedSchedule ? JSON.stringify([linkedSchedule]) : null,at,cid,JSON.stringify(meta)]);
    run('INSERT INTO orbit_notification_messages (notification_id,user_id,message_id,delivery_key) VALUES (?,?,?,?)',[item.id,item.userId,id,deliveryKey]);
    run('UPDATE orbit_conversations SET updated_at=? WHERE id=? AND user_id=?',[at,cid,item.userId]);
    commitDelivery();
    return id;
  });
}
/** Project generated reminder fields separately while retaining the queued original. */
export function notificationMessageContent(
  item: activity.NotificationDelivery,
  snapshot?: ReturnType<typeof getSchedule>,
  showSchedule = false,
) {
  if (item.sourceType === 'system_event') {
    if (!systemEventRoleAllowed(item.userId)) return { title: '系统事件', body: '这条记录需要管理员权限。', triggerAt: item.scheduledAt };
    const event = listSystemEvents(item.userId, item.sourceId)?.[0];
    const summary = event ? [item.body, event.operation, event.metrics.p95Ms === null ? '' : `P95 ${event.metrics.p95Ms} ms（${event.metrics.count} 次请求）`,
      event.metrics.slowOperations ? `最近 10 分钟观察到 ${event.metrics.slowOperations} 次独立慢操作` : '', `事件 ID ${event.id}`].filter(Boolean).join('\n') : item.body;
    return { title: item.title, body: summary, triggerAt: item.scheduledAt };
  }
  let body = item.sourceType === 'activity_report' && item.kind === 'weekly_report'
    ? activityReportChatText(item.userId, item.sourceId, activity.notificationWeeklyInsights(item))
    : item.body;
  if (snapshot && (item.kind === 'proactive' || item.kind === 'proactive_snooze')) {
    const repeatedTitle = item.title + '\n\n';
    const details = body.startsWith(repeatedTitle) ? body.slice(repeatedTitle.length) : body;
    const start = /^(?:开始前提醒|本周期提醒)：\d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2}:\d{2}/.exec(details);
    if (start) {
      body = details;
      const fields = start[0] + (snapshot.location ? ` · ${snapshot.location}` : '') + '。'
        + (snapshot.notes ? `\n${snapshot.notes}` : '');
      const remainder = details.slice(fields.length);
      if (showSchedule && details.startsWith(fields) && (!remainder || remainder.startsWith('\n\n'))) {
        body = remainder.trimStart();
      }
    }
  }
  return { title: item.title, body, triggerAt: item.scheduledAt };
}

function linkedCard(userId: string, id: string) {
  const row = queryOne<{ message_id: string; orbit_meta: string; role: string }>(
    `SELECT n.message_id, m.orbit_meta, m.role FROM orbit_notification_messages n
       JOIN ai_schedule_messages m ON m.id=n.message_id AND m.user_id=n.user_id
      WHERE n.user_id=? AND n.notification_id=?`, [userId, id]);
  if (!row) return;
  try {
    const meta = JSON.parse(row.orbit_meta);
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      return { messageId: row.message_id, role: row.role, meta };
    }
  } catch { /* A damaged link cannot confer actions or observations. */ }
}

function matchesCard(message: ReturnType<typeof linkedCard>, id: string, messageId: string) {
  return message?.messageId === messageId && message.role === 'assistant' &&
    message.meta.origin === 'notification' && message.meta.notificationId === id;
}

export function observeInAppCards(userId: string, batch: InAppObservation[]) {
  const record = () => {
    let recorded = 0;
    for (const item of batch) {
      if (!matchesCard(linkedCard(userId, item.id), item.id, item.messageId)) continue;
      const notice = activity.getNotification(item.id, userId);
      if (!notice || (notice.sourceType === 'system_event' && !systemEventRoleAllowed(userId))) continue;
      if (activity.observeInAppCard(userId, item)) recorded++;
    }
    return recorded;
  };
  // A single card only updates one row in activity. Group larger pages into
  // one durable save instead of exporting the database for every card.
  return batch.length === 1 ? record() : withPersistenceTransaction(record);
}

export function notificationView(userId:string,id:string,messageId?:string) {
  const item=activity.getNotification(id,userId);if(!item)return {state:'discarded',canContinue:false,href:null,object:null,actionable:false};
  if(item.sourceType==='system_event'&&!systemEventRoleAllowed(userId))return {state:'discarded',canContinue:false,href:null,object:null,actionable:false};
  const ref=notificationObject(item);
  let state='sent';
  if(['schedule','reminder','activity_report'].includes(item.sourceType)&&!ref)state='discarded';
  if(ref?.type==='schedule'&&getSchedule(ref.id)?.is_completed)state='handled';
  if(ref?.type==='reminder'){const p=readReminderProjectionSources(userId).find(p=>p.cycle?.id===item.instanceId);if(p?.cycle?.status==='completed')state='handled';}
  const message = linkedCard(userId, id);
  let inAppReceipt: InAppReceipt | null | undefined = messageId ? null : undefined;
  let inAppReadOnlyMessageId: string | null | undefined = messageId ? null : undefined;
  if (messageId && item.channel === 'in_app' && item.status === 'sent' && matchesCard(message, id, messageId)) {
    const receipt = activity.notificationReceipt(id, userId);
    if (receipt?.state === 'imported' || (receipt?.state === 'sent' && !item.sentAt)) {
      // An imported or older card can acknowledge reading, without reviving
      // a live attempt or accepting transport/display observations.
      inAppReadOnlyMessageId = messageId;
    } else if (receipt?.state === 'sent') inAppReceipt = { messageId, received: !!receipt.deviceReceiptAt,
      displayed: !!receipt.displayedAt, viewed: !!receipt.viewedAt };
  }
  const meta = message?.meta ?? {};
  const linked=ref?.type==='schedule'?getSchedule(ref.id):ref?.type==='reminder'&&ref.instanceId?getSchedule(`reminder-cycle:${ref.instanceId}`):null;
  if(linked&&meta.expectedState&&scheduleFingerprint(linked)!==meta.expectedState&&state==='sent')state='discarded';
  return {inAppReceipt,inAppReadOnlyMessageId,state,canContinue:state!=='discarded',readAt:item.readAt,href:state==='discarded'?null:item.sourceType==='digest'?'/today':ref?orbitObjectPath(ref):null,object:state==='discarded'?null:ref,actionable:!!linked&&!!meta.expectedState&&state==='sent',
    weeklyReport: ref?.type==='activity-report' && item.kind==='weekly_report' ? activityReportChatCard(userId, ref.id, activity.notificationWeeklyInsights(item)) : undefined};
}
/** Resolve explicitly selected notifications independently of the recent chat window. */
export function notificationContinuation(userId:string,id:string) {
  const item=activity.getNotification(id,userId);
  if(!item)throw new Error('通知不存在或无权访问');
  const view=notificationView(userId,id);
  if(!view.canContinue)throw new Error('通知已失效，不能继续关联');
  return {
    notificationId:item.id,title:item.title,body:item.body,
    ...(item.sourceType==='system_event'?{systemEvent:listSystemEvents(userId,item.sourceId)?.[0]??null}:{}),
    sourceType:item.sourceType,sourceId:item.sourceId,
    scheduledAt:item.scheduledAt,sentAt:item.sentAt,createdAt:item.createdAt,state:view.state,object:view.object,
  };
}
export function eventForNotification(userId:string,id:string):string {
  const item=activity.getNotification(id,userId),view=notificationView(userId,id);if(!item||!view.actionable)throw new Error('通知已失效或不支持事项操作');
  const message=queryOne<{message_id:string}>('SELECT message_id FROM orbit_notification_messages WHERE notification_id=? AND user_id=?',[id,userId])!;
  const row=queryOne<{orbit_meta:string}>('SELECT orbit_meta FROM ai_schedule_messages WHERE id=? AND user_id=?',[message.message_id,userId])!,meta=JSON.parse(row.orbit_meta);
  if(meta.eventId)return meta.eventId;
  const scheduleId=item.sourceType==='schedule'?item.sourceId:`reminder-cycle:${item.instanceId}`;
  let eventId=`notification:${id}`;
  withPersistenceTransaction(()=>{run('INSERT OR IGNORE INTO orbit_proactive_events (id,user_id,schedule_id,instance_id,expected_state,trigger_at,state,message_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)',[eventId,userId,scheduleId,item.instanceId,meta.expectedState,item.scheduledAt,'sent',message.message_id,new Date().toISOString()]);eventId=queryOne<{id:string}>('SELECT id FROM orbit_proactive_events WHERE user_id=? AND schedule_id=? AND trigger_at=?',[userId,scheduleId,item.scheduledAt])!.id;run('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=? AND user_id=?',[JSON.stringify({...meta,eventId}),message.message_id,userId]);});return eventId;
}
export function processInAppNotifications(now=new Date()) {
  refreshQuietHolds(now, true);
  for(const item of activity.listDueNotifications(now.toISOString(),'in_app')){
    // The shared reminder queue owns daily summaries and their bounded weather lookup.
    if (isDailyAction(item)) continue;
    const ready = checkDueNotification(item, now);
    if (typeof ready === 'string') continue;
    const lease = activity.leaseNotification(item.id, item.userId, ready.at, ready.revision);
    if (!lease) continue;
    const claimed = ready.revision ? { ...item, ...ready.revision } : item;
    try {
      if (!deliverInApp(claimed, undefined, false, undefined, lease)) activity.finishNotification(lease, 'suppressed');
    } catch (error) {
      activity.finishNotification(lease, 'not_submitted', error instanceof Error ? error.message : '站内投递失败');
    }
  }
  // The foreground browser channel can become ready without starting SMTP/IMAP jobs.
  for(const item of activity.listDueNotifications(now.toISOString(),'browser')){
    const ready = checkDueNotification(item, now);
    if (typeof ready === 'string') continue;
    const lease = activity.leaseNotification(item.id, item.userId, ready.at, ready.revision);
    if (!lease) continue;
    activity.finishNotification(lease, 'accepted');
  }
}
