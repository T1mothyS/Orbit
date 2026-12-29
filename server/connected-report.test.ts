import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import { withExclusiveStorage } from './runtime/maintenance.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {NotificationChannel} from './activity-store.js';
import sharp from 'sharp';
const root=createTemporaryFixture('orbit-connected-test-');
Object.assign(process.env,{DATA_DIR:root,NODE_ENV:'test',APP_ENV:'development',JWT_SECRET:'synthetic-connected-only',BACKGROUND_JOBS_ENABLED:'false',ORBIT_PROACTIVE_ENABLED:'false'});
const api=await import('./index.js');await api.initializeServer();
const db=await import('./db.js'),schedules=await import('./schedule-store.js'),activity=await import('./activity-store.js'),chat=await import('./notification-chat.js'),orbit=await import('./orbit-store.js'),reports=await import('./activity-reports.js'),stats=await import('./orbit-statistics.js'),proactive=await import('./orbit-proactive.js'),completion=await import('./schedule-completion-service.js'),profiles=await import('./orbit-profile.js');
const {queryAll,queryOne,run}=await import('./database/connection.js');
const {withPersistenceTransaction}=await import('./persistence.js');
const {safeOrbitLink}=await import('../src/utils/orbit-links.js');
const {findSettings}=await import('../src/utils/settings-registry.js');
const stamp=new Date().toISOString();
for(const id of ['connected-owner','connected-other'])db.createUser({id,email:id+'@example.invalid',password_hash:'synthetic-only',role:'user',disabled:0,created_at:stamp,updated_at:stamp});
const owner='connected-owner',other='connected-other';
function item(title:string,extra:Record<string,any>={}){return schedules.createSchedule({id:randomUUID(),user_id:owner,calendar_id:'personal',type:'event',title,start_time:stamp,end_time:stamp,all_day:false,category:'work',priority:'medium',is_completed:false,is_repeated:false,reminders:[],is_high_risk:false,...extra});}
function notification(id:string,at=stamp,channel:NotificationChannel='in_app',kind='due'){return activity.enqueueNotificationDetailed({userId:owner,sourceType:'schedule',sourceId:id,channel,kind,title:'提醒',body:'请查看当前事项',scheduledAt:at,dedupeKey:randomUUID()}).notification;}
const range={period:'custom',from:new Date(Date.now()-86400000).toISOString(),to:new Date(Date.now()+86400000).toISOString()};
function data(){return stats.getOrbitStatistics(owner,'custom',undefined,new Date(),range);}

test('in-app messages and queue state commit together, same point dedupes across kinds and restart',async()=>{
  chat.setInAppEnabled(owner,true);const task=item('durable'),n=notification(task.id);
  assert.throws(()=>withPersistenceTransaction(()=>{chat.deliverInApp(n);throw new Error('rollback');}),/rollback/);
  assert.equal(activity.getNotification(n.id)!.status,'pending');assert.equal(queryOne('SELECT message_id FROM orbit_notification_messages WHERE notification_id=?',[n.id]),undefined);
  const message=chat.deliverInApp(n)!;assert.ok(message);assert.equal(activity.getNotification(n.id)!.status,'sent');assert.equal(activity.getNotification(n.id)!.readAt,null);assert.equal(schedules.getSchedule(task.id)!.is_completed,false);
  assert.equal(chat.deliverInApp(notification(task.id,stamp,'in_app','proactive')),message);
  await activity.initActivityDb();assert.equal(chat.deliverInApp(n),message);assert.equal(queryAll('SELECT id FROM ai_schedule_messages WHERE id=?',[message]).length,1);
  activity.markNotificationRead(n.id,owner);assert.ok(chat.notificationView(owner,n.id).readAt);assert.equal(chat.notificationView(other,n.id).state,'discarded');assert.throws(()=>chat.eventForNotification(other,n.id),/失效/);
  const event=chat.eventForNotification(owner,n.id);proactive.actOnProactiveEvent(owner,event,'complete');assert.ok(schedules.getSchedule(task.id)!.is_completed);assert.equal(chat.notificationView(owner,n.id).state,'handled');assert.equal(activity.getNotification(n.id)!.status,'sent');assert.throws(()=>proactive.actOnProactiveEvent(owner,event,'complete'),/已处理/);
});
test('disabled channel, stale object and quiet time do not deliver actionable cards',()=>{
  const task=item('changes'),n=notification(task.id);chat.deliverInApp(n);schedules.updateSchedule(task.id,{start_time:new Date(Date.now()+3600000).toISOString(),end_time:new Date(Date.now()+7200000).toISOString()});assert.equal(chat.notificationView(owner,n.id).state,'discarded');assert.throws(()=>chat.eventForNotification(owner,n.id),/失效/);
  chat.setInAppEnabled(owner,false);const off=notification(item('off').id);chat.processInAppNotifications(new Date(Date.now()+1000));assert.equal(activity.getNotification(off.id)!.status,'suppressed');chat.setInAppEnabled(owner,true);
  const pref=db.getReminder(owner)!;db.upsertReminder({...pref,quiet_hours_enabled:1,quiet_start:'00:00',quiet_end:'23:59'});const quiet=notification(item('quiet').id);chat.processInAppNotifications(new Date());assert.equal(activity.getNotification(quiet.id)!.status,'pending');assert.ok(activity.getNotification(quiet.id)!.nextRetryAt);db.upsertReminder({...pref,quiet_hours_enabled:0});
});
test('selected notification context is owner scoped, survives recent history limits, and clears stale links', async () => {
  chat.setInAppEnabled(owner,true);
  const task=item('context source'),n=notification(task.id);chat.deliverInApp(n);
  const cid=orbit.ensureDefaultConversation(owner);
  for(let i=0;i<25;i++)db.createAiScheduleMessage({id:randomUUID(),user_id:owner,conversation_id:cid,role:'user',type:'text',content:`later ${i}`,intent:null,schedule_items:null,plan:null,created_at:new Date(Date.now()+i+1000).toISOString()});
  const selected=chat.notificationContinuation(owner,n.id);
  assert.equal(selected.title,'提醒');assert.equal(selected.body,'请查看当前事项');assert.equal(selected.sourceId,task.id);assert.equal(selected.state,'sent');assert.ok(selected.createdAt);
  assert.throws(()=>chat.notificationContinuation(other,n.id),/不存在或无权/);
  schedules.updateSchedule(task.id,{is_completed:true});assert.equal(chat.notificationContinuation(owner,n.id).state,'handled');
  const { finishChatReply } = await import('./ai-chat-state.js');
  const queue = await import('./orbit-queue.js');
  const previous = queue.setOrbitWorker(async ({ userId }) => () => finishChatReply(userId, { success: true, intent: 'chat', reply: 'synthetic' }));
  try {
    const id=randomUUID(),body={requestId:id,conversationId:cid,text:'同样问题',notificationId:n.id};
    queue.submitOrbitRequest(owner,body);queue.submitOrbitRequest(owner,body);
    const second=notification(item('second context').id);
    assert.throws(()=>queue.submitOrbitRequest(owner,{...body,notificationId:second.id}),/其他内容/);
    assert.throws(()=>queue.submitOrbitRequest(owner,{...body,notificationId:undefined}),/其他内容/);
    assert.throws(()=>queue.submitOrbitRequest(other,{...body,requestId:randomUUID(),conversationId:orbit.ensureDefaultConversation(other)}),/不存在或无权/);
    for(let i=0;i<100&&orbit.getRequest(owner,id)?.state==='running';i++)await new Promise(resolve=>setTimeout(resolve,5));
  } finally {queue.setOrbitWorker(previous);}
  schedules.deleteSchedule(task.id);const view=chat.notificationView(owner,n.id);assert.equal(view.href,null);assert.equal(view.canContinue,false);assert.throws(()=>chat.notificationContinuation(owner,n.id),/失效/);
  assert.deepEqual(chat.notificationView(owner,'missing'),{state:'discarded',canContinue:false,href:null,object:null,actionable:false});
});
test('half-open statistics include undated todos, exclude reopened completion and distinguish rescheduling',()=>{
  run('UPDATE orbit_metrics_meta SET value=? WHERE key=?',[range.from,'activity_tracking_since']);const todo=item('undated',{type:'todo',is_unscheduled:true});
  const before=data();assert.ok(before.activity.metricDetails.created.some(d=>d.id===todo.id));assert.ok(before.activity.metricDetails.backlog.some(d=>d.id===todo.id));
  completion.toggleScheduleCompletion(todo.id,owner);assert.ok(data().activity.metricDetails.completed.some(d=>d.title==='undated'));completion.toggleScheduleCompletion(todo.id,owner);assert.ok(!data().activity.metricDetails.completed.some(d=>d.title==='undated'));
  const timed=item('reschedule');const count=data().activity.rescheduled;schedules.updateSchedule(timed.id,{notes:'ordinary edit'});assert.equal(data().activity.rescheduled,count);schedules.updateSchedule(timed.id,{start_time:new Date(Date.now()+7200000).toISOString(),end_time:new Date(Date.now()+10800000).toISOString()});assert.equal(data().activity.rescheduled,count!+1);
  activity.createCompletion({userId:owner,sourceType:'schedule',sourceId:todo.id,completedAt:range.to});assert.ok(!data().activity.metricDetails.completed.some(d=>d.title==='undated'));
  const d=data();assert.equal(d.activity.actualCompleted,d.activity.metricDetails.completed.length);assert.equal(d.activity.aiConfirmed,d.activity.metricDetails.ai.length);assert.equal(d.activity.created,d.activity.daily.reduce((n,r)=>n+r.created,0));assert.equal(d.activity.sources.reduce((n,s)=>n+s.count,0),d.activity.created);
  const beforeHeat=d.activity.heatmap.flat().reduce((a,b)=>a+b,0);const n=notification(item('system').id);chat.deliverInApp(n);assert.equal(data().activity.heatmap.flat().reduce((a,b)=>a+b,0),beforeHeat+1); // task creation only
  assert.equal(stats.getOrbitStatistics(other,'custom',undefined,new Date(),range).activity.created,0);
  assert.throws(()=>stats.getOrbitStatistics(owner,'custom',undefined,new Date(),{from:'2026-10-01',to:'2026-10-02'}),/时区/);
  run('UPDATE orbit_metrics_meta SET value=? WHERE key=?',[range.to,'activity_tracking_since']);assert.equal(data().activity.rescheduled,null);run('UPDATE orbit_metrics_meta SET value=? WHERE key=?',[range.from,'activity_tracking_since']);
});
test('AI provider instructions include the selected notification beyond twenty messages without profile input',async()=>{
  const task=item('prompt context'),n=activity.enqueueNotificationDetailed({userId:owner,sourceType:'schedule',sourceId:task.id,channel:'in_app',kind:'due',title:'唯一关联通知标题',body:'唯一关联通知正文',scheduledAt:stamp,dedupeKey:randomUUID()}).notification;
  chat.deliverInApp(n);const cid=orbit.ensureDefaultConversation(owner);
  for(let i=0;i<25;i++)db.createAiScheduleMessage({id:randomUUID(),user_id:owner,conversation_id:cid,role:'user',type:'text',content:`prompt later ${i}`,intent:null,schedule_items:null,plan:null,created_at:new Date(Date.now()+i+1000).toISOString()});
  assert.doesNotMatch(orbit.historyContext(owner,cid),/唯一关联通知正文/);
  db.upsertUserApiKey({id:randomUUID(),user_id:owner,api_key:'synthetic-only',base_url:null,created_at:stamp,updated_at:stamp});
  const cloud=await import('./daily-report-cloud-store.js');cloud.saveDailyReportCloudContext(owner,{profile:{background:{career_context:'不可加入普通AI的个人资料'}}},0);
  const {workBuddyProvider}=await import('./ai-provider-workbuddy.js'),original=workBuddyProvider.generate;
  let instructions='';workBuddyProvider.generate=async request=>{instructions=request.instructions;return JSON.stringify({intent:'chat',reply:'合成回应',operations:[]});};
  const server=api.app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
  try {
    const id=randomUUID(),base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    const response=await fetch(base+'/api/orbit/requests',{method:'POST',headers:{Authorization:'Bearer '+api.signUserToken(db.getUserById(owner)!),'Content-Type':'application/json'},body:JSON.stringify({requestId:id,conversationId:cid,text:'请解释这条通知',notificationId:n.id})});assert.equal(response.status,202);
    const deadline=Date.now()+15000;
    while(Date.now()<deadline&&['queued','running'].includes(orbit.getRequest(owner,id)?.state||''))await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(orbit.getRequest(owner,id)?.state,'completed');assert.match(instructions,/唯一关联通知标题/);assert.match(instructions,/唯一关联通知正文/);assert.match(instructions,/scheduledAt/);assert.match(instructions,/sourceType/);assert.doesNotMatch(instructions,/不可加入普通AI的个人资料/);
  } finally {workBuddyProvider.generate=original;db.deleteUserApiKey(owner);await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test('weekly defaults, DST-aware consecutive cutoffs, snapshot idempotency, ownership and bounded insights',async()=>{
  assert.equal(reports.getWeeklyPreferences(owner).enabled,false);assert.equal(reports.getWeeklyPreferences(owner).hour,20);assert.throws(()=>reports.setWeeklyPreferences(owner,{enabled:true,weekday:9,hour:20,minute:0}),/格式/);
  const prefs={weekday:0,hour:20,minute:0,timezone:'America/New_York'};const cutoff=reports.weeklyCutoff(new Date('2026-11-02T02:00Z'),prefs);assert.equal(cutoff.toISOString(),'2026-11-02T01:00:00.000Z');const previous=reports.weeklyCutoff(new Date(cutoff.getTime()-1),prefs);assert.equal(previous.toISOString(),'2026-10-26T00:00:00.000Z');assert.equal(cutoff.getTime()-previous.getTime(),169*3600000);
  const report=reports.createActivityReport(owner,range);assert.equal(reports.createActivityReport(owner,range).id,report.id);assert.throws(()=>reports.getActivityReport(other,report.id),/无权/);
  const old=reports.setReportInsightGenerator(async(_provider,request)=>{assert.equal(request.tools,undefined);assert.ok(request.input[0].text!.length<=16000);return JSON.stringify({insights:[{text:'本期完成 '+report.snapshot.activity.actualCompleted+' 项，建议核对当前积压。',metrics:['completed','backlog'],objects:[]},{text:'工作 99 小时',metrics:['completed'],objects:[]}]});});
  try{const insights=await reports.generateReportInsights(owner,report.id);assert.equal(insights.insights.length,1);reports.setReportInsightGenerator(async()=>{throw new Error('synthetic model failure');});const failed=await reports.generateReportInsights(owner,report.id);assert.equal(failed.snapshotHash,report.snapshotHash);assert.match(failed.insightError!,/synthetic/);assert.equal(reports.getWeeklyPreferences(owner).enabled,false);}finally{reports.setReportInsightGenerator(old);}
  item('new evidence');assert.equal(reports.activityReportFreshness(owner,report.id).changed,true);assert.equal(reports.getActivityReport(owner,report.id).snapshot.activity.created,report.snapshot.activity.created);
  const first=reports.deliverActivityReport(owner,report.id);const second=reports.deliverActivityReport(owner,report.id);assert.equal(first[0].notification.id,second[0].notification.id);assert.equal(reports.reportDeliveryStatus(owner,report.id).length,first.length);
});
test('product questions preload real evidence, persist navigation and reject model write plans',async()=>{
  const {workBuddyProvider}=await import('./ai-provider-workbuddy.js'),original=workBuddyProvider.generate;
  db.upsertUserApiKey({id:randomUUID(),user_id:owner,api_key:'synthetic-product-only',base_url:null,created_at:stamp,updated_at:stamp});
  const cid=orbit.ensureDefaultConversation(owner);let inputs='';
  workBuddyProvider.generate=async request=>{inputs=JSON.stringify(request.input);return JSON.stringify({intent:'create',reply:'合成产品解释',operations:[{type:'create',data:{title:'不允许的模型写入',type:'event',startTime:stamp}}]});};
  const server=api.app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
  try{
    const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`,before=schedules.getAllSchedules(owner).length;
    for(const text of ['日报怎么修改关注行业？','今天日报为什么没生成？']){
      const id=randomUUID();assert.equal((await fetch(base+'/api/orbit/requests',{method:'POST',headers:{Authorization:'Bearer '+api.signUserToken(db.getUserById(owner)!),'Content-Type':'application/json'},body:JSON.stringify({requestId:id,conversationId:cid,text})})).status,202);
      const deadline=Date.now()+15000;while(Date.now()<deadline&&['queued','running'].includes(orbit.getRequest(owner,id)?.state||''))await new Promise(resolve=>setTimeout(resolve,25));
      const request=orbit.getRequest(owner,id)!;assert.equal(request.state,'completed');const response=JSON.parse(request.result!);assert.notEqual(response.requiresConfirmation,true);assert.equal(response.intent,'query');assert.equal(response.reply,'合成产品解释');assert.deepEqual(response.scheduleItems,[]);
      assert.match(inputs,/服务端已查询/);
      if(text.includes('为什么')){assert.match(inputs,/externalScheduler/);assert.match(inputs,/unobserved/);}
      else {const row=queryOne<any>('SELECT orbit_meta FROM ai_schedule_messages WHERE user_id=? AND id=?',[owner,response.historyMessageId]);assert(JSON.parse(row.orbit_meta).actions.some((a:any)=>a.target==='settings.dailyReport'));}
    }
    assert.equal(schedules.getAllSchedules(owner).length,before);
  }finally{workBuddyProvider.generate=original;db.deleteUserApiKey(owner);server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test('scheduler fills only most recent missed cutoff, no replay after restart, disabled remains disabled',async()=>{
  const old=reports.setReportInsightGenerator(async()=>{throw new Error('offline');});try{
    reports.setWeeklyPreferences(owner,{enabled:true,weekday:0,hour:20,minute:0},new Date('2026-09-01T00:00Z'));
    const now=new Date('2026-10-04T13:00Z');await reports.runWeeklyReports(now);const scheduled=queryAll<any>('SELECT * FROM orbit_activity_reports WHERE user_id=? AND auto_cutoff IS NOT NULL',[owner]);assert.equal(scheduled.length,1);assert.equal(scheduled[0].range_end,'2026-10-04T12:00:00.000Z');assert.equal(scheduled[0].range_start,'2026-09-27T12:00:00.000Z');
    await reports.runWeeklyReports(now);assert.equal(queryAll('SELECT id FROM orbit_activity_reports WHERE auto_cutoff IS NOT NULL').length,1);reports.setWeeklyPreferences(owner,{enabled:false,weekday:0,hour:20,minute:0},now);await reports.runWeeklyReports(new Date('2026-10-18T13:00Z'));assert.equal(queryAll('SELECT id FROM orbit_activity_reports WHERE auto_cutoff IS NOT NULL').length,1);
  }finally{reports.setReportInsightGenerator(old);}
});
test('avatar validates bytes, strips metadata, backup restores evidence but never turns on automatic weekly',async()=>{
  const png=await sharp({create:{width:600,height:300,channels:3,background:'#663399'}}).png().toBuffer();await profiles.saveAvatar(owner,{mimeType:'image/png',base64:png.toString('base64')});const encoded=profiles.avatarBytes(owner);const meta=await sharp(encoded).metadata();assert.equal(meta.width,256);assert.equal(meta.format,'webp');assert.equal(meta.exif,undefined);assert.throws(()=>profiles.avatarBytes(other),/不存在/);
  await assert.rejects(profiles.saveAvatar(owner,{mimeType:'image/png',base64:Buffer.from('not an image').toString('base64')}));await assert.rejects(profiles.saveAvatar(owner,{mimeType:'image/png',base64:Buffer.alloc(5*1024*1024+1).toString('base64')}),/5 MB/);
  reports.setWeeklyPreferences(owner,{enabled:true,weekday:0,hour:20,minute:0});const backup=orbit.exportOrbit(owner);orbit.restoreOrbit(owner,backup,'replace');assert.equal(reports.getWeeklyPreferences(owner).enabled,false);assert.ok(profiles.getProfile(owner).avatarId);assert.equal(reports.listActivityReports(owner).length,backup.connected.reports.length);
  orbit.restoreOrbit(other,backup,'merge',true);assert.equal(reports.getWeeklyPreferences(other).enabled,false);const restored=reports.getActivityReport(other,reports.listActivityReports(other)[0].id);const restoredEvents=queryAll('SELECT id FROM orbit_activity_events WHERE user_id=?',[other]).length;orbit.restoreOrbit(other,backup,'merge',true);assert.equal(queryAll('SELECT id FROM orbit_activity_events WHERE user_id=?',[other]).length,restoredEvents);assert.ok(Object.values(restored.snapshot.activity.metricDetails).flat().every(d=>d.href===null));profiles.removeAvatar(owner);assert.equal(profiles.getProfile(owner).avatarId,null);
});
test('link protocol filtering and shared settings indexing exclude admin secrets',async()=>{
  for(const input of ['javascript:alert(1)','data:text/html,hi','//evil.invalid','/\\evil.invalid','https://user:pass@evil.invalid'])assert.equal(safeOrbitLink(input,'https://orbit.invalid'),null,input);
  const {webSearchStep}=await import('./chatgpt-web-search.js');assert.equal(webSearchStep({action:{sources:[{url:'https://example.invalid'},{url:'javascript:alert(1)'}]}},'source',stamp,'completed').resultCount,1);assert.equal(webSearchStep({action:{}},'empty',stamp,'completed').resultCount,0);
  assert.equal(safeOrbitLink('https://orbit.invalid/assistant?note=x','https://orbit.invalid'),'/assistant?note=x');
  assert.ok(findSettings('头像').some(s=>s.label==='用户头像'));
  assert.ok(findSettings('周报').some(s=>s.id==='setting-notifications-1s4l7g6' && s.label==='自动周报'));
  assert.ok(findSettings('管理员',false).every(s=>s.section!=='admin'));
});
test('HTTP confirmed AI create -> durable notification -> complete -> stats -> report -> precise owned object',async()=>{
  const server=api.app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));const address=server.address() as any;const base=`http://127.0.0.1:${address.port}`;
  const token=api.signUserToken(db.getUserById(owner)!);const headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'};
  const call=async(url:string,body?:unknown)=>{const r=await fetch(base+url,{headers,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json();assert.equal(r.status,200,JSON.stringify(d));return d;};
  try{const state=await import('./ai-chat-state.js');const plan:any={id:randomUUID(),userId:owner,conversationId:orbit.ensureDefaultConversation(owner),targetCalendarId:'personal',today:stamp.slice(0,10),intent:'create',reply:'合成草稿',warnings:[],revision:1,state:'pending',expiresAt:Date.now()+60000,operations:[{key:'0',type:'create',data:{title:'connected AI task',start_time:stamp,end_time:stamp}}]};plan.historyMessageId=randomUUID();const {buildAiPlanSnapshot}=await import('./ai-plan.js');db.createAiScheduleMessage({id:plan.historyMessageId,user_id:owner,conversation_id:plan.conversationId,role:'assistant',type:'plan',content:plan.reply,intent:'create',plan:JSON.stringify(buildAiPlanSnapshot(plan)),schedule_items:null,created_at:stamp});state.activateAiPlan(plan);
    const created=await call('/api/ai-chat/confirm',{planId:plan.id,expectedRevision:1});const task=created.changedDetails.created[0];assert.ok(task.id);await call('/api/ai-chat/confirm',{planId:plan.id,expectedRevision:1});const n=notification(task.id);chat.deliverInApp(n);await call('/api/orbit/notifications/'+n.id+'/complete',{});
    const d=await call('/api/orbit/statistics?'+new URLSearchParams(range));assert.ok(d.activity.metricDetails.completed.some((v:any)=>v.title==='connected AI task'));assert.equal(d.activity.metricDetails.ai.filter((v:any)=>v.title.includes('connected AI task')).length,1);const report=await call('/api/orbit/activity-reports',range);assert.ok(report.snapshot.activity.metricDetails.completed.find((v:any)=>v.title==='connected AI task').href.includes('schedule='+task.id));
    const delivery=await call('/api/orbit/activity-reports/'+report.id+'/deliver',{confirm:true});assert.ok(delivery.deliveries.some((d:any)=>d.channel==='in_app'&&d.status==='sent'));assert.match(reports.renderActivityReport(reports.getActivityReport(owner,report.id)),/主要推进[\s\S]*connected AI task[\s\S]*活动节奏/);const imported=activity.createAiImport({userId:owner,sourceType:'text',inputText:'synthetic import',draft:{kind:'todo',title:'confirmed AI import',dueDate:stamp.slice(0,10),dueTime:'12:00',reminderOffsets:[]}});await call('/api/ai/imports/'+imported.id+'/confirm',{});await call('/api/ai/imports/'+imported.id+'/confirm',{});assert.equal(data().activity.metricDetails.ai.filter(d=>d.title.includes('confirmed AI import')).length,1);assert.equal(data().activity.metricDetails['source:import'].filter(d=>d.title==='confirmed AI import').length,1);assert.equal((await fetch(base+'/api/orbit/activity-reports/'+report.id)).status,401);const foreign=api.signUserToken(db.getUserById(other)!);assert.equal((await fetch(base+'/api/orbit/activity-reports/'+report.id,{headers:{Authorization:'Bearer '+foreign}})).status,400);
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});


test('cycle arrangement uses its timezone and excludes the exact range end; daily totals survive historical completion dates',async()=>{
  const reminders=await import('./reminder-store.js');
  const user='connected-cycle';db.createUser({id:user,email:user+'@example.invalid',password_hash:'synthetic-only',role:'user',disabled:0,created_at:stamp,updated_at:stamp});
  const task=reminders.createReminderTask({userId:user,type:'generic',name:'range-boundary cycle',timezone:'America/New_York',config:{templateKey:'custom',rule:{frequency:'once',anchorDate:'2026-10-04',advancePolicy:'calendar'},reminderOffsets:[0],reminderTime:'09:00',actionGuide:'synthetic',priority:'medium'}});
  const before=stats.getOrbitStatistics(user,'custom',undefined,new Date(),{from:'2026-10-04T00:00:00Z',to:'2026-10-04T13:00:00Z'});assert.equal(before.tasks.total,0);
  const after=stats.getOrbitStatistics(user,'custom',undefined,new Date(),{from:'2026-10-04T13:00:00Z',to:'2026-10-04T13:00:01Z'});assert.equal(after.tasks.total,1);
  activity.createCompletion({userId:user,sourceType:'reminder',sourceId:task.id,instanceId:task.currentCycle!.id,completedAt:'2026-10-02T04:00:00Z'});
  const historical=stats.getOrbitStatistics(user,'custom',undefined,new Date(),{from:'2026-10-02T00:00:00Z',to:'2026-10-03T00:00:00Z'});assert.equal(historical.activity.actualCompleted,1);assert.equal(historical.activity.daily.reduce((n,d)=>n+d.completed,0),1);
});

test('changing the enabled weekly time preserves the last delivered cutoff without gaps',async()=>{
  const user='connected-continuity';db.createUser({id:user,email:user+'@example.invalid',password_hash:'synthetic-only',role:'user',disabled:0,created_at:stamp,updated_at:stamp});chat.setInAppEnabled(user,true);
  reports.setWeeklyPreferences(user,{enabled:true,weekday:0,hour:20,minute:0},new Date('2026-10-03T00:00:00Z'));const old=reports.setReportInsightGenerator(async()=>{throw new Error('offline');});
  try{await reports.runWeeklyReports(new Date('2026-10-04T13:00:00Z'));reports.setWeeklyPreferences(user,{enabled:true,weekday:0,hour:21,minute:0},new Date('2026-10-05T00:00:00Z'));await reports.runWeeklyReports(new Date('2026-10-11T14:00:00Z'));const rows=queryAll<any>('SELECT range_start,range_end FROM orbit_activity_reports WHERE user_id=? AND auto_cutoff IS NOT NULL ORDER BY range_end',[user]);assert.equal(rows.length,2);assert.equal(rows[0].range_end,rows[1].range_start);assert.equal(rows[1].range_end,'2026-10-11T13:00:00.000Z');
  }finally{reports.setReportInsightGenerator(old);}
});

test('browser channel readiness is independent from mail jobs and restored pending notifications never replay',async()=>{
  const pref=db.getReminder(owner)!;db.upsertReminder({...pref,browser_enabled:1,quiet_hours_enabled:0});const n=notification(item('browser independent').id,stamp,'browser');chat.processInAppNotifications();assert.equal(activity.getNotification(n.id)!.status,'sent');
  db.upsertReminder({...db.getReminder(owner)!,browser_enabled:0});const disabled=notification(item('disabled browser').id,stamp,'browser');await (await import('./notification-service.js')).processNotificationQueue();assert.equal(activity.getNotification(disabled.id)!.status,'suppressed');const pending=notification(item('restore pending').id);const backup=orbit.exportOrbit(owner),activityBackup=activity.exportUserActivity(owner);withPersistenceTransaction(()=>{activity.restoreUserActivity(owner,activityBackup,'replace');orbit.restoreOrbit(owner,backup,'replace');});assert.equal(activity.getNotification(pending.id)!.status,'suppressed');chat.processInAppNotifications();assert.equal(queryOne('SELECT message_id FROM orbit_notification_messages WHERE notification_id=?',[pending.id]),undefined);assert.equal(reports.getWeeklyPreferences(owner).enabled,false);
});


test('encrypted account backup restores avatar bytes and report snapshots with automation disabled',async()=>{
  const backups=await import('./backup-service.js');const image=await sharp({create:{width:100,height:100,channels:3,background:'#127b61'}}).png().toBuffer();await profiles.saveAvatar(owner,{mimeType:'image/png',base64:image.toString('base64')});const bytes=profiles.avatarBytes(owner);reports.setWeeklyPreferences(owner,{enabled:true,weekday:0,hour:20,minute:0});const frozen=reports.createActivityReport(owner,range);const backup=await withExclusiveStorage(() => backups.createUserBackup(owner,'synthetic-backup-password'));profiles.removeAvatar(owner);await withExclusiveStorage(() => backups.restoreUserBackup(owner,backup,'synthetic-backup-password','replace'));assert.deepEqual(profiles.avatarBytes(owner),bytes);assert.equal(reports.getActivityReport(owner,frozen.id).snapshotHash,frozen.snapshotHash);assert.equal(reports.getWeeklyPreferences(owner).enabled,false);
});

test('reminder history separates schedule facts from generated prose and retains the original', async () => {
  const task = item('做融资平台', {
    type: 'todo', start_time: '2026-11-09T12:00:00', end_time: '2026-11-09T12:00:00',
    location: '会议室', notes: '独立新增的周一安排\n备注第二行',
  });
  const prose = '同日还有：整理项目材料。\n\n温馨提示：先确认负责人。做融资平台是本周重点。';
  const original = `${task.title}\n\n开始前提醒：2026/11/9 12:00:00 · 会议室。\n${task.notes}\n\n${prose}`;
  const triggerAt = '2026-11-09T03:45:00.000Z';
  const notice = activity.enqueueNotificationDetailed({
    userId: owner, sourceType: 'schedule', sourceId: task.id, channel: 'in_app', kind: 'proactive',
    title: task.title, body: original, scheduledAt: triggerAt, dedupeKey: randomUUID(),
  }).notification;
  const id = chat.deliverInApp(notice)!;
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const response = await fetch(base + '/api/ai-schedule/history', { headers: { Authorization: 'Bearer ' + api.signUserToken(db.getUserById(owner)!) } });
    assert.equal(response.status, 200);
    const messages = (await response.json()).messages;
    const message = messages.find((entry: { id: string }) => entry.id === id);
    assert.deepEqual(message.orbitMeta.notification, { title: task.title, body: prose, triggerAt });
    assert.equal(message.scheduleItems[0].start_time, '2026-11-09T12:00:00');
    assert.equal(message.scheduleItems[0].notes, task.notes);
    assert.equal(activity.getNotification(notice.id, owner)!.body, original);
    assert.equal(chat.notificationMessageContent(notice, task, false).body, original.slice(task.title.length + 2));
    assert.equal(chat.notificationMessageContent({ ...notice, kind: 'due' }, task, true).body, original);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('Today widget projects live owned todos and scopes its native credential', async () => {
  const now = new Date();
  const { todayInTimezone } = await import('./reminder-store.js');
  const zone = 'Asia/Shanghai';
  const date = todayInTimezone(zone, now);
  const preference = db.getReminder(owner)!;
  db.upsertReminder({ ...preference, timezone: zone });
  const task = item('今日融资待办', { type: 'todo', start_time: date + 'T12:00:00', end_time: date + 'T12:00:00', notes: '不进入组件快照的正文' });
  item('今日普通日程', { start_time: date + 'T12:00:00', end_time: date + 'T12:00:00' });
  item('其他账号待办', { user_id: other, type: 'todo', start_time: date + 'T12:00:00', end_time: date + 'T12:00:00' });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const endpoint = '/api/action-center/widget';
  const bearer = 'Bearer ' + api.signUserToken(db.getUserById(owner)!);
  try {
    assert.equal((await fetch(base + endpoint)).status, 401);
    const access = await fetch(base + endpoint + '/access', { method: 'POST', headers: { Authorization: bearer } });
    assert.equal(access.status, 200);
    const { credential, expiresAt } = await access.json();
    assert.ok(expiresAt > now.getTime() && expiresAt <= Date.now() + 86400000);
    const native = { Authorization: 'OrbitWidget ' + credential };
    const snapshot = await fetch(base + endpoint, { headers: native });
    assert.equal(snapshot.headers.get('cache-control'), 'private, no-store');
    const data = await snapshot.json();
    assert.equal(data.date, date);
    assert.ok(data.validUntil > data.generatedAt);
    assert.deepEqual(data.items.find((row: { title: string }) => row.title === task.title), {
      title: task.title, time: '12:00', completed: false, path: `/schedule?schedule=${task.id}&date=${date}`,
    });
    assert.doesNotMatch(JSON.stringify(data), /其他账号待办|今日普通日程|不进入组件快照/);
    assert.equal((await fetch(base + '/api/schedules', { headers: native })).status, 401);
    assert.equal((await fetch(base + '/api/schedules', { headers: { Authorization: 'Bearer ' + credential } })).status, 401);
    assert.equal((await fetch(base + endpoint + '/access', { method: 'POST', headers: native })).status, 401);
    schedules.updateSchedule(task.id, { is_completed: true });
    const changed = await (await fetch(base + endpoint, { headers: native })).json();
    assert.equal(changed.remaining, data.remaining - 1);
    assert.equal(changed.completed, data.completed + 1);
    run('UPDATE users SET auth_version=auth_version+1 WHERE id=?', [owner]);
    assert.equal((await fetch(base + endpoint, { headers: native })).status, 401);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('daily action history freezes owner-scoped facts, decorates current access, and identifies legacy records', async () => {
  const date = '2026-10-29';
  const prefs = db.getReminder(owner)!;
  db.upsertReminder({ ...prefs, enabled: 1, in_app_enabled: 1, home_location_name: '测试地点', home_latitude: 30, home_longitude: 120 });
  const task = item('当日待办', { type: 'todo', start_time: date + 'T09:30:00', end_time: '' });
  item('其他账号事项', { user_id: other, start_time: date + 'T09:30:00', end_time: date + 'T10:30:00' });
  const enqueue = (scheduledAt: string) => activity.enqueueNotificationDetailed({
    userId: owner, sourceType: 'digest', sourceId: date, channel: 'in_app', kind: 'daily_digest',
    title: '今日行动提醒', body: '09:30 当日待办', scheduledAt, dedupeKey: randomUUID(),
  }).notification;
  const notice = enqueue(date + 'T00:00:00Z');
  const messageId = await chat.deliverDailyAction(notice, async (location, requestedDate) => {
    assert.equal(location.latitude, 30); assert.equal(requestedDate, date);
    return { date, timezone: 'Asia/Shanghai', weatherCode: 61, description: '小雨', temperatureMin: 14,
      temperatureMax: 21, precipitationProbabilityMax: 60, windSpeedMax: null, source: 'cache',
      isStale: true, retrievedAt: stamp, cacheAgeMs: 20 };
  });
  const failedId = await chat.deliverDailyAction(enqueue(date + 'T01:00:00Z'), async () => { throw new Error('offline'); });
  const oldId = chat.deliverInApp(enqueue(date + 'T02:00:00Z'));
  const legacyId = chat.deliverInApp(enqueue(date + 'T03:00:00Z'), undefined, false, { date, weather: { state: 'unconfigured' } });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (userId: string, path: string, method = 'GET', data?: object) => fetch(base + path, {
    method, headers: { Authorization: 'Bearer ' + api.signUserToken(db.getUserById(userId)!), 'Content-Type': 'application/json' },
    body: data && JSON.stringify(data),
  });
  const history = async (userId = owner) => (await (await call(userId, '/api/ai-schedule/history')).json()).messages;
  try {
    const messages = await history();
    const digest = messages.find((entry: { id: string }) => entry.id === messageId);
    assert.deepEqual(digest.orbitMeta.dailyAction.weather, { state: 'available', place: '测试地点', code: 61,
      description: '小雨', low: 14, high: 21, rain: 60, cached: true });
    assert.equal(digest.orbitMeta.dailyAction.date, date);
    assert.equal(digest.orbitMeta.dailyAction.schemaVersion, 1);
    assert.deepEqual(digest.orbitMeta.dailyAction.items.map((entry: { sourceId: string }) => entry.sourceId), [task.id]);
    assert.deepEqual(digest.scheduleItems, []);
    assert.equal(messages.find((entry: { id: string }) => entry.id === failedId).orbitMeta.dailyAction.weather.state, 'unavailable');
    assert.equal(messages.find((entry: { id: string }) => entry.id === oldId).orbitMeta.dailyAction, undefined);
    assert.equal(messages.find((entry: { id: string }) => entry.id === legacyId).orbitMeta.dailyAction.legacy, true);
    assert.equal(messages.find((entry: { id: string }) => entry.id === legacyId).orbitMeta.dailyAction.items, undefined);
    assert.ok(!(await history(other)).some((entry: { id: string }) => entry.id === messageId));
    const latestPath = '/api/action-center/daily-action?date=' + date;
    assert.equal((await fetch(base + latestPath)).status, 401);
    for (const invalidDate of ['2026-02-30', '2026-10-29T00:00:00Z', '']) {
      assert.equal((await call(owner, '/api/action-center/daily-action?date=' + invalidDate)).status, 400);
    }
    const before = schedules.exportScheduleDb();
    const latest = await call(owner, latestPath);
    assert.equal(latest.status, 200);
    assert.equal(latest.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual((await latest.json()).items.map((entry: { sourceId: string }) => entry.sourceId), [task.id]);
    assert.ok(!(await (await call(other, latestPath)).json()).items.some((entry: { sourceId: string }) => entry.sourceId === task.id));
    assert.deepEqual(schedules.exportScheduleDb(), before);
    const currentDay = await call(owner, '/api/action-center/daily-action?date=today');
    assert.equal(currentDay.status, 200);
    const currentDayData = await currentDay.json();
    assert.equal(currentDayData.date, new Intl.DateTimeFormat('en-CA', { timeZone: currentDayData.timezone,
      year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
    const toggle = '/api/schedules/' + task.id + '/toggle';
    assert.equal((await call(other, toggle, 'POST', { completed: true })).status, 403);
    for (let i = 0; i < 2; i++) assert.equal((await call(owner, toggle, 'POST', { completed: true })).status, 200);
    const frozen = (await history()).find((entry: { id: string }) => entry.id === messageId).orbitMeta.dailyAction.items[0];
    assert.equal(frozen.completed, false);
    assert.equal(frozen.current.completed, true);
    assert.equal(activity.listCompletions(owner, { sourceType: 'schedule', sourceId: task.id }).length, 1);
    schedules.updateSchedule(task.id, { start_time: '2026-10-30T09:30:00' });
    const moved = (await history()).find((entry: { id: string }) => entry.id === messageId).orbitMeta.dailyAction.items[0];
    assert.equal(moved.startTime, date + 'T09:30:00');
    assert.equal(moved.current.available, true);
    assert.match(moved.current.href, /2026-10-30/);
    assert.deepEqual((await (await call(owner, latestPath)).json()).items, []);
    schedules.deleteSchedule(task.id);
    const deleted = (await history()).find((entry: { id: string }) => entry.id === messageId).orbitMeta.dailyAction.items[0];
    assert.equal(deleted.title, task.title);
    assert.equal(deleted.current.available, false);
    assert.equal(deleted.current.href, null);
  } finally {
    db.upsertReminder(prefs);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('weekly notification cards use only owned frozen report facts and disappear when their report is removed', async () => {
  const userId = randomUUID();
  db.createUser({ id: userId, email: `${userId}@example.invalid`, password_hash: 'synthetic-only', role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
  chat.setInAppEnabled(userId, true);
  const task = item('周报冻结标题', { user_id: userId });
  completion.toggleScheduleCompletion(task.id, userId);
  const report = reports.createActivityReport(userId, range);
  const notice = activity.enqueueNotificationDetailed({ userId, sourceType: 'activity_report', sourceId: report.id,
    channel: 'in_app', kind: 'weekly_report', title: 'Orbit Weekly', body: 'original notification', scheduledAt: stamp, dedupeKey: randomUUID() }).notification;
  const messageId = chat.deliverInApp(notice)!;
  const stored = queryOne<{ content: string }>('SELECT content FROM ai_schedule_messages WHERE id=? AND user_id=?', [messageId, userId])!.content;
  const card = chat.notificationView(userId, notice.id).weeklyReport!;
  assert.equal(card.reportId, report.id);
  assert.equal(card.completed, 1);
  assert.equal(card.completedItems[0].title, '周报冻结标题');
  assert.equal(card.timezone, report.snapshot.window.timezone);
  schedules.updateSchedule(task.id, { title: '后来改过的标题' });
  completion.toggleScheduleCompletion(item('后来新增并完成', { user_id: userId }).id, userId);
  assert.deepEqual(chat.notificationView(userId, notice.id).weeklyReport, card);
  assert.equal(chat.notificationView(other, notice.id).weeklyReport, undefined);
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/ai-schedule/history`, {
      headers: { Authorization: 'Bearer ' + api.signUserToken(db.getUserById(userId)!) },
    });
    assert.equal(response.status, 200);
    const history = await response.json();
    assert.deepEqual(history.messages.find((message: { id: string }) => message.id === messageId).orbitMeta.weeklyReport, card);
    run('DELETE FROM orbit_activity_reports WHERE id=? AND user_id=?', [report.id, userId]);
    assert.equal(chat.notificationView(userId, notice.id).weeklyReport, undefined);
    assert.equal(chat.notificationView(userId, notice.id).state, 'discarded');
    assert.equal(queryOne<{ content: string }>('SELECT content FROM ai_schedule_messages WHERE id=? AND user_id=?', [messageId, userId])!.content, stored);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('a calendar projection owned by a different account cannot be delivered or returned in an old card', async () => {
  const reminders = await import('./reminder-store.js');
  const calendar = await import('./reminder-calendar-sync.js');
  const { scheduleFingerprint } = await import('./ai-plan.js');
  const userId = 'card-owner';
  const user = db.createUser({ id: userId, email: userId + '@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
  chat.setInAppEnabled(userId, true);
  const conversation = orbit.ensureDefaultConversation(userId);
  const task = reminders.createReminderTask({ userId, type: 'generic', name: 'My cycle', config: {
    templateKey: 'custom', rule: { frequency: 'once', anchorDate: stamp.slice(0, 10), advancePolicy: 'calendar' },
    reminderOffsets: [0], reminderTime: '12:00', priority: 'medium', actionGuide: '',
  } });
  const instanceId = task.currentCycle!.id;
  const marker = 'other-title-' + randomUUID();
  const foreign = item(marker, { id: calendar.reminderScheduleId(instanceId), user_id: other });
  const notification = activity.enqueueNotificationDetailed({ userId, sourceType: 'reminder', sourceId: task.id, instanceId,
    channel: 'in_app', kind: 'due', title: 'My cycle', body: 'My message', scheduledAt: stamp, dedupeKey: randomUUID() }).notification;
  assert.equal(chat.deliverInApp(notification), undefined);
  const lease = activity.leaseNotification(notification.id, userId, stamp)!;
  assert.ok(lease);
  assert.equal(chat.deliverInApp(notification, undefined, false, undefined, lease), undefined);
  assert.equal(activity.getNotification(notification.id, userId)?.status, 'sending');
  assert.deepEqual(queryAll('SELECT id FROM ai_schedule_messages WHERE user_id=?', [userId]), []);
  assert.equal(activity.finishNotification(lease, 'accepted'), true);

  // Simulate a message persisted before the owner check. Neither read nor export may repair the live row.
  const message = randomUUID(), event = randomUUID(), snapshot = JSON.stringify([foreign]);
  const meta = JSON.stringify({ origin: 'notification', notificationId: notification.id, eventId: event,
    object: { type: 'reminder', id: task.id, instanceId }, expectedState: scheduleFingerprint(foreign) });
  run(`INSERT INTO ai_schedule_messages (id,user_id,role,type,content,schedule_items,created_at,conversation_id,orbit_meta)
    VALUES (?,?,?,?,?,?,?,?,?)`, [message, userId, 'assistant', 'text', 'My message', snapshot, stamp, conversation, meta]);
  run('INSERT INTO orbit_notification_messages (notification_id,user_id,message_id,delivery_key) VALUES (?,?,?,?)',
    [notification.id, userId, message, `reminder:${task.id}:${instanceId}:${stamp}`]);
  run(`INSERT INTO orbit_proactive_events (id,user_id,schedule_id,instance_id,expected_state,trigger_at,state,message_id,created_at)
    VALUES (?,?,?,?,?,?,'sent',?,?)`, [event, userId, foreign.id, instanceId, scheduleFingerprint(foreign), stamp, message, stamp]);
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/ai-schedule/history`;
    for (const page of ['', '?limit=14']) {
      const response = await fetch(url + page, { headers: { Authorization: 'Bearer ' + api.signUserToken(user) } });
      assert.equal(response.status, 200);
      const history = await response.json();
      assert.equal(JSON.stringify(history).includes(marker), false);
      const card = history.messages.find((m: { id: string }) => m.id === message);
      assert.equal(card.text, 'My message');
      assert.equal(card.orbitMeta.actionable, false);
      assert.equal(card.orbitMeta.expectedState, undefined);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  assert.equal(orbit.historyContext(userId, conversation).includes(marker), false);
  assert.equal(orbit.historyContext(userId, conversation, '', { omitKnowledgeSources: true }).includes(marker), false);
  assert.deepEqual(orbit.recentObjectReferences(userId, conversation), [[]]);
  assert.equal(JSON.stringify(orbit.exportOrbit(userId)).includes(marker), false);
  const stored = queryOne<{ schedule_items: string; orbit_meta: string }>(
    'SELECT schedule_items, orbit_meta FROM ai_schedule_messages WHERE user_id=? AND id=?', [userId, message]);
  assert.equal(stored?.schedule_items, snapshot);
  assert.equal(stored?.orbit_meta, meta);
  assert.equal(schedules.getSchedule(foreign.id)?.title, marker);
});

test('owned cards keep their restore data while history omits the internal fingerprint', async () => {
  const { ownedScheduleItems, ownedMessageSnapshots, ownedEventState } = await import('./schedule-snapshot.js');
  const { toAiScheduleHistoryMessage } = await import('./ai-history.js');
  const { scheduleFingerprint } = await import('./ai-plan.js');
  const schedule = item('Saved record');
  const legacy = { id: 'legacy-id', title: 'Earlier list' };
  const data = JSON.stringify([schedule, legacy], null, 2);
  const expectedState = scheduleFingerprint(schedule);
  const card = { schedule_items: data, orbit_meta: JSON.stringify({ origin: 'notification', expectedState }, null, 2) };
  assert.deepEqual(ownedMessageSnapshots(owner, card), card);
  assert.equal(ownedEventState(owner, expectedState), expectedState);
  assert.equal(ownedEventState(other, expectedState), '');
  assert.equal(ownedScheduleItems(owner, '{'), null);
  assert.equal(ownedScheduleItems(owner, JSON.stringify([{ id: 'reminder-cycle:unknown', title: 'Unverified' }])), null);
  assert.equal(ownedScheduleItems(owner, JSON.stringify([schedule, { ...schedule, user_id: other }])), JSON.stringify([schedule]));
  const safe = ownedMessageSnapshots(other, card);
  assert.equal(safe.schedule_items, JSON.stringify([legacy]));
  assert.deepEqual(JSON.parse(safe.orbit_meta!), { origin: 'notification' });
  const history = toAiScheduleHistoryMessage({
    id: randomUUID(), user_id: owner, role: 'assistant', type: 'text', content: 'saved', created_at: stamp,
    intent: null, plan: null, ...card,
  });
  assert.equal(history.orbitMeta.expectedState, undefined);
  assert.deepEqual(history.scheduleItems, JSON.parse(data));
});

function actionCard(title: string) {
  chat.setInAppEnabled(owner, true);
  const task = item(title);
  const notice = notification(task.id);
  const messageId = chat.deliverInApp(notice)!;
  const read = () => queryOne<{ orbit_meta: string; schedule_items: string }>(
    'SELECT orbit_meta, schedule_items FROM ai_schedule_messages WHERE id=? AND user_id=?', [messageId, owner])!;
  const overwrite = (meta: unknown) => run('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=? AND user_id=?',
    [JSON.stringify(meta), messageId, owner]);
  return { task, notice, messageId, read, overwrite };
}

test('notification actions validate the original card and cannot borrow another event from the same account', () => {
  const a = actionCard('First reminder');
  const b = actionCard('Independent reminder');
  const eventA = chat.eventForNotification(owner, a.notice.id);
  const eventB = chat.eventForNotification(owner, b.notice.id);
  const original = JSON.parse(a.read().orbit_meta);
  assert.equal(chat.notificationView(owner, a.notice.id, b.messageId).actionable, false);
  for (const patch of [{ notificationId: b.notice.id }, { eventId: eventB }, { object: { ...original.object, id: b.task.id } }]) {
    a.overwrite({ ...original, ...patch });
    assert.equal(chat.notificationView(owner, a.notice.id, a.messageId).actionable, false);
    assert.throws(() => chat.eventForNotification(owner, a.notice.id), /失效/);
    assert.throws(() => proactive.actOnProactiveEvent(owner, eventA, 'complete'));
  }
  a.overwrite(original);
  run('UPDATE ai_schedule_messages SET schedule_items=? WHERE id=?', [b.read().schedule_items, a.messageId]);
  assert.throws(() => chat.eventForNotification(owner, a.notice.id));
  assert.equal(proactive.proactiveEventView(owner, eventB, a.messageId).state, 'discarded');
  assert.equal(proactive.proactiveEventView(owner, eventB, b.messageId).state, 'sent');
  assert.equal(schedules.getSchedule(a.task.id)?.is_completed, false);
  assert.equal(schedules.getSchedule(b.task.id)?.is_completed, false);
});

test('a rejected action does not persist a partial event or rebind the card on its next attempt', async () => {
  const a = actionCard('Lazy event');
  const before = a.read();
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/orbit/notifications/${a.notice.id}/`;
  const act = async (op: string) => {
    const result = await fetch(url + op, { method: 'POST', headers: { Authorization: 'Bearer ' + api.signUserToken(db.getUserById(owner)!) } });
    await result.json();
    return result.status;
  };
  const events = () => queryAll<{ state: string }>('SELECT state FROM orbit_proactive_events WHERE user_id=? AND schedule_id=?', [owner, a.task.id]);
  try {
    assert.equal(await act('unknown'), 400);
    assert.deepEqual(events(), []);
    assert.deepEqual(a.read(), before);
    assert.equal(await act('snooze'), 200);
    assert.equal(await act('complete'), 400);
    assert.deepEqual(events().map(e => e.state), ['handled']);
    assert.equal(schedules.getSchedule(a.task.id)?.is_completed, false);
    assert.equal(chat.notificationView(owner, a.notice.id, a.messageId).actionable, false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('a pre-queue proactive message still works only with its own schedule and trigger', () => {
  const a = actionCard('Legacy');
  const id = chat.eventForNotification(owner, a.notice.id);
  run('DELETE FROM orbit_notification_messages WHERE notification_id=? AND user_id=?', [a.notice.id, owner]);
  const meta = { origin: 'proactive', eventId: id, scheduleId: a.task.id, triggerAt: stamp };
  a.overwrite({ ...meta, triggerAt: '2031-01-01T01:23:45.000Z' });
  assert.throws(() => proactive.actOnProactiveEvent(owner, id, 'tomorrow'));
  a.overwrite(meta);
  proactive.actOnProactiveEvent(owner, id, 'complete');
  assert.equal(schedules.getSchedule(a.task.id)?.is_completed, true);
  assert.equal(activity.listCompletions(owner, { sourceType: 'schedule', sourceId: a.task.id }).length, 1);
  assert.throws(() => proactive.actOnProactiveEvent(owner, id, 'complete'));
});

test('a reminder event cannot complete a disabled, mismatched or already receipted cycle', async () => {
  const reminders = await import('./reminder-store.js');
  const calendar = await import('./reminder-calendar-sync.js');
  const { registerReminderCompletion } = await import('./reminder-completion-service.js');
  const create = (name: string) => {
    const task = reminders.createReminderTask({ userId: owner, type: 'generic', name, config: {
      templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2032-01-01', advancePolicy: 'calendar' },
      reminderOffsets: [0], reminderTime: '12:00', priority: 'medium', actionGuide: '',
    } });
    const instanceId = task.currentCycle!.id;
    const schedule = calendar.syncReminderTaskToCalendar(task)!;
    const source = { userId: owner, sourceType: 'reminder' as const, sourceId: task.id, instanceId };
    const notice = activity.enqueueNotificationDetailed({ ...source, channel: 'in_app', kind: 'due', title: name,
      body: '本期提醒', scheduledAt: stamp, dedupeKey: randomUUID() }).notification;
    const message = chat.deliverInApp(notice)!;
    const event = chat.eventForNotification(owner, notice.id);
    const deny = () => {
      assert.equal(chat.notificationView(owner, notice.id, message).actionable, false);
      for (const action of ['complete', 'snooze', 'tomorrow']) assert.throws(() => proactive.actOnProactiveEvent(owner, event, action));
      assert.throws(() => chat.eventForNotification(owner, notice.id));
      assert.equal(queryOne<{ state: string }>('SELECT state FROM orbit_proactive_events WHERE id=?', [event])?.state, 'sent');
    };
    return { source, schedule, event, deny, history: () => reminders.getReminderHistory(task.id, owner) };
  };
  chat.setInAppEnabled(owner, true);
  const a = create('Source');
  const b = create('Other');
  const before = b.history();
  for (const instance of [b.source.instanceId, null]) {
    run('UPDATE orbit_proactive_events SET instance_id=? WHERE id=?', [instance, a.event]);
    a.deny();
  }
  assert.deepEqual(b.history(), before);
  run('UPDATE orbit_proactive_events SET instance_id=? WHERE id=?', [a.source.instanceId, a.event]);
  reminders.updateReminderTask(a.source.sourceId, owner, { enabled: false });
  a.deny();
  activity.createCompletion({ ...b.source, amountCents: 17 });
  b.deny();
  assert.deepEqual(b.history(), before);
  const c = create('Projection');
  const original = c.history();
  schedules.deleteSchedule(c.schedule.id);
  const foreign = item('Foreign', { user_id: other, id: c.schedule.id });
  assert.throws(() => registerReminderCompletion(owner, c.source.sourceId, c.source.instanceId, 'day', { completedDate: '2032-01-01' }), /日历/);
  assert.deepEqual(c.history(), original);
  assert.deepEqual(schedules.getSchedule(c.schedule.id), foreign);
  assert.deepEqual(activity.listCompletions(owner, c.source), []);
});

test('a live card may finish an unbound trigger once, but pending generation may never revive a handled event', async () => {
  const a = actionCard('Pending');
  const { scheduleFingerprint } = await import('./ai-plan.js');
  const eventId = randomUUID();
  const offset = new Date(Date.parse(stamp) + 8 * 3600_000).toISOString().slice(0, -1) + '+08:00';
  run(`INSERT INTO orbit_proactive_events (id,user_id,schedule_id,expected_state,trigger_at,state,created_at)
    VALUES (?,?,?,?,?, 'pending',?)`, [eventId, owner, a.task.id, scheduleFingerprint(a.task), offset, stamp]);
  assert.equal(chat.eventForNotification(owner, a.notice.id), eventId);
  proactive.actOnProactiveEvent(owner, eventId, 'snooze');
  assert.throws(() => proactive.actOnProactiveEvent(owner, eventId, 'complete'));
  assert.throws(() => chat.eventForNotification(owner, a.notice.id));
  assert.equal(queryAll('SELECT id FROM orbit_proactive_events WHERE user_id=? AND schedule_id=?', [owner, a.task.id]).length, 1);

  // Use a separate account and a fixed time outside the other fixtures.
  const userId = 'reminder-overlap';
  db.createUser({ id: userId, email: userId + '@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
  chat.setInAppEnabled(userId, true);
  const now = new Date('2042-06-30T05:00:00.000Z');
  const make = (name: string) => {
    const task = item(name, { user_id: userId, start_time: '2042-06-30T05:15:00.000Z',
      end_time: '2042-06-30T05:30:00.000Z', reminders: ['15'] });
    const notice = activity.enqueueNotificationDetailed({ userId, sourceType: 'schedule', sourceId: task.id,
      channel: 'in_app', kind: 'due', title: name, body: name, scheduledAt: now.toISOString(), dedupeKey: randomUUID() }).notification;
    const messageId = chat.deliverInApp(notice)!;
    const read = () => queryOne<{ id: string; state: string; message_id: string | null; handled_at: string | null }>(
      'SELECT * FROM orbit_proactive_events WHERE schedule_id=? AND user_id=?', [task.id, userId])!;
    return { task, notice, messageId, read };
  };
  const early = make('Before');
  const late = make('During');
  const good = make('Valid');
  run(`INSERT INTO orbit_proactive_events (id,user_id,schedule_id,expected_state,trigger_at,state,created_at,handled_at)
    VALUES (?,?,?,?,?,'pending',?,?)`, [randomUUID(), userId, early.task.id, scheduleFingerprint(early.task), now.toISOString(), stamp, stamp]);
  const held = early.read();
  const calls: string[] = [];
  const previous = proactive.setProactiveEnhancer(async (account, input) => {
    if (account !== userId) return '';
    const title = input.split('\n')[0];
    calls.push(title);
    if (title === 'During') run('UPDATE orbit_proactive_events SET handled_at=? WHERE id=?', [stamp, late.read().id]);
    if (title === 'Valid') proactive.actOnProactiveEvent(userId, chat.eventForNotification(userId, good.notice.id), 'snooze', now);
    return '';
  });
  try {
    await proactive.runOrbitProactiveTick(now);
    assert.deepEqual(calls.sort(), ['During', 'Valid']);
    assert.deepEqual(early.read(), held);
    assert.equal(late.read().handled_at, stamp);
    assert.equal(late.read().message_id, null);
    for (const card of [early, late]) {
      assert.equal(chat.notificationView(userId, card.notice.id).actionable, false);
      assert.throws(() => chat.eventForNotification(userId, card.notice.id));
      assert.throws(() => proactive.actOnProactiveEvent(userId, card.read().id, 'complete', now));
    }
    assert.equal(good.read().state, 'handled');
    assert.equal(good.read().message_id, good.messageId);
    assert.throws(() => chat.eventForNotification(userId, good.notice.id));
    assert.equal(schedules.getSchedule(good.task.id)?.is_completed, false);
  } finally {
    proactive.setProactiveEnhancer(previous);
    chat.setInAppEnabled(userId, false);
  }
});

test('a skipped snooze cannot consume the original action', () => {
  for (const action of ['snooze', 'tomorrow']) {
    const card = actionCard(action);
    const event = chat.eventForNotification(owner, card.notice.id);
    const lookup = () => proactive.proactiveEventView(owner, event, card.messageId);
    const current = lookup();
    assert.equal(current.state, 'sent');
    run('CREATE TRIGGER skip_pause BEFORE INSERT ON orbit_schedule_reminders BEGIN SELECT RAISE(IGNORE); END');
    try {
      assert.throws(() => proactive.actOnProactiveEvent(owner, event, action), /提醒规则/);
      assert.deepEqual(lookup(), current);
      assert.equal(proactive.getScheduleReminder(owner, card.task.id).snoozedUntil, null);
    } finally { run('DROP TRIGGER skip_pause'); }
    proactive.actOnProactiveEvent(owner, event, action);
    const after = lookup();
    assert.equal(after.state, 'handled');
    const rule = proactive.getScheduleReminder(owner, card.task.id);
    assert.ok(rule.snoozedUntil);
    assert.equal(after.nextReminderAt, rule.snoozedUntil);
  }
});
