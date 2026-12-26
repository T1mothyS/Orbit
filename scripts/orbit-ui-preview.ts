/** Isolated, loopback-only UI preview. Never loads .env or the repository data directory. */
import { createTemporaryFixture } from './temporary-fixture.js';
import path from 'node:path';
import express from 'express';
import bcrypt from 'bcryptjs';
import {randomUUID} from 'node:crypto';
const root=createTemporaryFixture('orbit-ui-preview-');
// Cover signals while dynamic imports and fixture seeding are still in progress.
function stopDuringStartup() { process.exit(0); }
process.once('SIGINT', stopDuringStartup);
process.once('SIGTERM', stopDuringStartup);
const isolatedByok = process.argv.includes('--byok-attempt');
if (isolatedByok) {
  process.once('disconnect', () => process.exit(0));
  if (!process.connected || !process.argv.includes('--byok-ui')) throw new Error('Expected a forked BYOK preview');
}
const browserAudit=process.argv.includes('--browser-audit');
const accountUi=process.argv.includes('--account-ui');
const chatRoundPreview=process.argv.includes('--chat-round-preview');
const homePreview=process.argv.includes('--home-preview');
const homeFusion=process.argv.includes('--phase3bc-preview');
const checkinPreview=process.argv.includes('--checkin-preview');
const checkinUi=process.argv.includes('--checkin-ui');
const fusionUsers = new Set(checkinUi ? ['preview-checkin', 'preview-checkin-actions', 'preview-schedule-recovery'] : ['preview-home-plan']);
const byokPreview=process.argv.includes('--byok-preview');
const byokUi=process.argv.includes('--byok-ui') || byokPreview;
Object.assign(process.env,{DATA_DIR:root,NODE_ENV:'test',APP_ENV:'development',JWT_SECRET:'isolated-preview-only-no-production',BACKGROUND_JOBS_ENABLED:'false',ORBIT_PROACTIVE_ENABLED:'false'});
if(browserAudit||accountUi||chatRoundPreview||homePreview||byokUi||checkinPreview||checkinUi) Object.assign(process.env,{ANDROID_PUSH_ENABLED:'false',DIGEST_V2_ENABLED:'false',SMTP_USER:'',SMTP_PASS:'',IMAP_PASS:'',CODEBUDDY_API_KEY:'',BACKUP_ENCRYPTION_KEY:''});
const api=await import('../server/index.js');await api.initializeServer();
const db=await import('../server/db.js'),orbit=await import('../server/orbit-store.js'),state=await import('../server/ai-chat-state.js');
const {buildAiPlanSnapshot}=await import('../server/ai-plan.js');
const stamp=new Date().toISOString(),uid='preview-owner';
// All synthetic accounts start with the same password. Hash it once per isolated preview.
const previewPasswordHash = await bcrypt.hash('OrbitPreview123!', 10);
const reporting=await import('../server/activity-reports.js');
reporting.setReportInsightGenerator(async()=>JSON.stringify({insights:[{text:'本期已有有效完成记录，建议从积压明细选择下一项。',metrics:['completed','backlog'],objects:[]}]}));
if (!isolatedByok) {
db.createUser({id:uid,email:'preview@example.invalid',password_hash:previewPasswordHash,role:'admin',disabled:0,created_at:stamp,updated_at:stamp});
db.createUser({id:'preview-empty',email:'empty@example.invalid',password_hash:previewPasswordHash,role:'user',disabled:0,created_at:stamp,updated_at:stamp});
if(accountUi) for(const id of ['preview-security','preview-avatar','preview-rate','preview-settings','preview-context','preview-notifications','preview-settings-library','preview-settings-backup','preview-chat-retry','preview-checkin-retry','preview-guards','preview-statistics']) {
  db.createUser({id,email:`${id}@example.invalid`,password_hash:previewPasswordHash,role:'user',disabled:0,created_at:stamp,updated_at:stamp});
  if(id==='preview-settings') db.upsertReminder({id:randomUUID(),user_id:id,enabled:0,hour:8,minute:0,reminder_email:'preview-settings@example.invalid',created_at:'2026-10-01T00:00:00.000Z',updated_at:'2026-10-01T00:00:00.000Z'});
}
if (checkinUi) for (const id of ['preview-checkin', 'preview-checkin-actions']) {
  db.createUser({id,email:id+'@example.invalid',password_hash:previewPasswordHash,role:'user',disabled:0,created_at:stamp,updated_at:stamp});
}
if (checkinPreview || checkinUi) {
  const { seedCheckinPreview } = await import('./seed-checkin-preview.js');
  seedCheckinPreview(checkinPreview ? uid : 'preview-checkin');
}
if (homeFusion) {
  for (const fusionUser of fusionUsers) {
    if (!db.getUserById(fusionUser)) db.createUser({ id: fusionUser, email: fusionUser + '@example.invalid', password_hash: previewPasswordHash,
      role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
    db.upsertUserApiKey({ id: randomUUID(), user_id: fusionUser, api_key: 'synthetic-home-fusion', base_url: null, created_at: stamp, updated_at: stamp });
    orbit.setAiSelection(fusionUser, { provider: 'workbuddy', models: { workbuddy: 'glm-5.1' } });
  }
  if (!accountUi) {
    db.upsertUserApiKey({ id: randomUUID(), user_id: uid, api_key: 'synthetic-home-fusion', base_url: null, created_at: stamp, updated_at: stamp });
    orbit.setAiSelection(uid, { provider: 'workbuddy', models: { workbuddy: 'glm-5.1' } });
  }
}
const cid=orbit.ensureDefaultConversation(uid);
for(let i=0;i<12;i++)db.createAiScheduleMessage({id:randomUUID(),user_id:uid,conversation_id:cid,role:i%2?'assistant':'user',type:'text',content:i%2?'### 本周安排\n**重点**：先完成操作状态，再检查页面。\n- 上午 09:00 开会\n- 下午核对资料\n[官方来源](https://www.openai.com/)\n<script>这段内容只显示为文字</script>':'帮我整理一下本周安排。',intent:null,plan:null,schedule_items:null,created_at:new Date(Date.now()-600000+i*10000).toISOString()});
const event=randomUUID(),message=randomUUID();
const {run}=await import('../server/database/connection.js');
const {settingsActions,settingAction}=await import('../src/utils/navigation-actions.js');
const helpMessage='synthetic-product-help';
db.createAiScheduleMessage({id:helpMessage,user_id:uid,conversation_id:cid,role:'assistant',type:'text',content:'合成产品帮助：可以打开日报设置、知识库设置或个人资料。',intent:'chat',plan:null,schedule_items:null,created_at:stamp});
run('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=?',[JSON.stringify({actions:[...settingsActions('日报关注行业'),settingAction('settings-library'),settingAction('library-personal-preferences'),{type:'navigate',target:'settings.general',settingId:'unknown',label:'不应执行的入口'}],settingRefs:[{id:'android-push-enabled',label:'旧通知设置入口'}]}),helpMessage]);
run('INSERT INTO orbit_proactive_events (id,user_id,schedule_id,expected_state,trigger_at,state,message_id,created_at,handled_action,handled_at) VALUES (?,?,?,?,?,?,?,?,?,?)',[event,uid,'preview-finished','synthetic',stamp,'handled',message,stamp,'complete',stamp]);
db.createAiScheduleMessage({id:message,user_id:uid,conversation_id:cid,role:'assistant',type:'text',content:'资料已核对完成。',intent:null,plan:null,schedule_items:null,created_at:stamp,orbit_meta:JSON.stringify({origin:'proactive',eventId:event,enhanced:false})});
run('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=?',[JSON.stringify({origin:'proactive',eventId:event,enhanced:false}),message]);
const plan:import('../server/ai-chat-state.js').PendingAiSchedulePlan={id:randomUUID(),userId:uid,conversationId:cid,targetCalendarId:'personal',today:new Date().toISOString().slice(0,10),intent:'create',reply:'已准备三个待办草稿，请确认。',warnings:[],revision:1,state:'pending',expiresAt:Date.now()+900000,historyMessageId:randomUUID(),operations:['合成待办甲','合成待办乙','合成待办丙'].map((title,i)=>({key:String(i),type:'create',data:{title,type:'todo',is_unscheduled:true}}))};
db.createAiScheduleMessage({id:plan.historyMessageId!,user_id:uid,conversation_id:cid,role:'assistant',type:'plan',content:plan.reply,intent:'create',plan:JSON.stringify(buildAiPlanSnapshot(plan)),schedule_items:null,created_at:new Date(Date.now()+1).toISOString()});state.activateAiPlan(plan);
const schedules=await import('../server/schedule-store.js'),activity=await import('../server/activity-store.js'),notifications=await import('../server/notification-chat.js');
notifications.setInAppEnabled(uid,true);db.upsertReminder({...db.getReminder(uid)!,email_enabled:0,browser_enabled:1,quiet_hours_enabled:0});
const fixtures:Array<import('../server/schedule-store.js').Schedule>=[];
for(let i=0;i<15;i++){const created=new Date(Date.now()-(i%7)*86400000).toISOString(),due=new Date(Date.now()+(i-7)*3600000).toISOString();fixtures.push({id:'connected-fixture-'+i,user_id:uid,calendar_id:'personal',title:i===0?'超长事项标题用于核对个人活动报告的换行与原始对象定位'.repeat(5):'合成事项 '+i,type:i%3===0?'todo':'event',start_time:due,end_time:due,all_day:false,is_unscheduled:i%3===0,category:i%2?'work':'life',priority:'medium',is_completed:i%4===0,is_repeated:false,reminders:[],is_high_risk:false,created_at:created,updated_at:created});}
schedules.restoreUserScheduleData(uid,{schedules:fixtures},'merge');
for(const f of fixtures.filter(f=>f.is_completed))activity.createCompletion({userId:uid,sourceType:'schedule',sourceId:f.id,completedAt:new Date(Date.parse(f.created_at)+3600000).toISOString()});
const n=activity.enqueueNotificationDetailed({userId:uid,sourceType:'schedule',sourceId:'connected-fixture-1',channel:'in_app',kind:'due',title:'合成提醒',body:'查看事项、完成或延后。此卡片用于隔离环境交互验证。',scheduledAt:stamp,dedupeKey:'preview-notification'}).notification;notifications.deliverInApp(n);const browserNotice=activity.enqueueNotificationDetailed({userId:uid,sourceType:'schedule',sourceId:'connected-fixture-1',channel:'browser',kind:'due',title:'合成浏览器提醒',body:'AI 页面也应接收',scheduledAt:stamp,dedupeKey:'preview-browser-notification'}).notification;activity.markNotificationSent(browserNotice.id);
if (accountUi || process.argv.includes('--chat-experience')) {
  const userId = 'preview-chat-experience';
  db.createUser({ id: userId, email: userId + '@example.invalid', password_hash: previewPasswordHash, role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
  const conversation = orbit.ensureDefaultConversation(userId);
  notifications.setInAppEnabled(userId, true);
  const task = schedules.createSchedule({
    ...fixtures[0], id: 'preview-financing', user_id: userId, title: '做融资平台', type: 'todo',
    start_time: '2026-11-09T12:00:00', end_time: '2026-11-09T12:00:00', is_unscheduled: false,
    is_completed: false, location: '会议室', notes: '独立新增的周一安排。',
  });
  const text = [
    '# 融资平台推进计划', '',
    '先确定第一版要解决的问题。用两周验证 **资料归集、进度追踪和风险记录**，之后再决定扩展范围。', '',
    '## 这一周要交付什么', '',
    '1. 整理已有融资资料和待补清单。', '   - 确定负责人和资料截止时间。', '2. 对齐审阅顺序，把阻塞事项单独记录。', '',
    '### 验收口径', '', '> 每条事项应有负责人、执行时间和可追溯的备注。', '',
    '| 工作项 | 当前状态 | 负责角色 | 交付时间 | 下一步 | 验收说明 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 融资平台 | 待办 | 项目负责人 | 12:00 | 确定范围 | 核对资料与路径 |',
    '| 材料清单 | 处理中 | 运营同事 | 16:30 | 校对缺漏 | 保留原始来源 |', '',
    '```typescript', 'const status = { task: "融资平台", scheduledAt: "12:00", next: "确认第一版范围与负责人" };', '```', '',
    '[查看日程](/schedule)',
  ].join('\n');
  for (const [index, entry] of [
    { id: 'chat-qa-user', role: 'user', content: '帮我整理本周的融资平台事项。' },
    { id: 'chat-qa-short', role: 'assistant', content: '我已把重点梳理成三步。先核对范围，再补齐资料，最后明确交付时间。' },
    { id: 'chat-qa-prose', role: 'assistant', content: text },
  ].entries()) {
    db.createAiScheduleMessage({ ...entry, role: entry.role as 'user' | 'assistant', type: 'text', user_id: userId, conversation_id: conversation, intent: null, plan: null, schedule_items: null, created_at: new Date(Date.now() - (3 - index) * 1000).toISOString() });
  }
  const notice = activity.enqueueNotificationDetailed({
    userId, sourceType: 'schedule', sourceId: task.id, channel: 'in_app', kind: 'proactive',
    title: task.title, body: task.title + '\n\n开始前提醒：2026/11/9 12:00:00 · 会议室。\n独立新增的周一安排。\n\n温馨提示：请先确认资料清单和负责人。',
    scheduledAt: '2026-11-09T03:45:00.000Z', dedupeKey: 'preview-financing',
  }).notification;
  notifications.deliverInApp(notice);
}
db.createNoteItem({id:'connected-note',user_id:uid,content:'普通正文可以编辑。参考链接 https://example.invalid/ 与 [内部事项](/schedule?schedule=connected-fixture-1)。',is_optimized:0,completed:0,created_at:stamp,updated_at:stamp});
// Mobile compact fixtures exercise occupied lists without any external content or calls.
for (let i=0;i<18;i++) db.createLibraryEntry({id:'mobile-library-'+i,user_id:uid,kind:i%3?'article':'fragment',type:i%2?'knowledge':'reference',source_id:'synthetic-'+i,slug:'synthetic-'+i,title:i===0?'长标题用于核对知识库卡片和阅读返回行为'.repeat(5):'合成知识 '+i,content:'# 合成正文\n\n用于隔离浏览器验收的内容，不是实际知识库数据。\n\n'+Array.from({length:12},(_,section)=>`## 第 ${section+1} 节\n\n${'用于验证阅读滚动、章节定位和顶部遮挡的合成段落。'.repeat(35)}\n\n`).join(''),summary:'移动端紧凑布局、筛选条件、列表位置与搜索跳转的合成内容。',tags_json:'["合成","验收"]',status:'active',source_type:'local',source_ref:null,source_url:null,metadata_json:'{}',relations_json:'[]',content_hash:'synthetic-'+i,created_at:new Date(Date.now()-i*86400000).toISOString(),updated_at:stamp,published_at:stamp,archived_at:null});
for (let i=0;i<10;i++) activity.createDailyReport({userId:uid,reportDate:new Date(Date.now()-i*86400000).toISOString().slice(0,10),source:'local',deliveryStatus:i===9?'candidate':'received',markdown:'# 合成日报 '+i+'\n\n这是移动布局和筛选验收内容。'+ '长摘要用于核对卡片和正文换行。'.repeat(12),contentHash:'synthetic-report-'+i});
// Optional real API cards for visual review; only synthetic, isolated account data.
if (process.argv.includes('--notification-cards-preview')) {
  const daily = await import('../server/daily-action.js');
  const reminderStore = await import('../server/reminder-store.js');
  const sync = await import('../server/reminder-calendar-sync.js');
  const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const dueDate = new Date(Date.parse(today+'T12:00:00Z')+3*86400000).toISOString().slice(0,10);
  const task = reminderStore.createReminderTask({userId:uid,name:'合成周期报表',type:'generic',timezone:'Asia/Shanghai',config:{templateKey:'custom',rule:{frequency:'once',anchorDate:dueDate,advancePolicy:'calendar'},reminderOffsets:[3],reminderTime:'10:00',actionGuide:'',priority:'medium'}});
  sync.syncReminderTaskToCalendar(task);
  db.upsertReminder({...db.getReminder(uid)!,enabled:1,in_app_enabled:1,timezone:'Asia/Shanghai'});
  const notice=activity.enqueueNotificationDetailed({userId:uid,sourceType:'digest',sourceId:today,channel:'in_app',kind:'daily_digest',title:'今日行动提醒',body:'合成验收内容',scheduledAt:stamp,dedupeKey:'preview-daily-card'}).notification;
  const snapshot=daily.getDailyActionSnapshot(uid,today);
  notifications.deliverInApp(notice,undefined,false,{...daily.freezeDailyAction(snapshot),weather:{state:'available',place:'合成城市',code:1,description:'晴',low:2,high:13,rain:0,cached:false}});
  const report=reporting.createActivityReport(uid,{period:'week',date:today});
  const delivery=activity.enqueueNotificationDetailed({userId:uid,sourceType:'activity_report',sourceId:report.id,channel:'in_app',kind:'weekly_report',title:'Orbit Weekly · 个人活动报告',body:reporting.renderActivityReport(report),scheduledAt:stamp,dedupeKey:'preview-weekly-card'}).notification;
  notifications.deliverInApp(delivery);
}
if(process.argv.includes('--iteration')) {
  const cloud=await import('../server/daily-report-cloud-store.js');
  cloud.saveDailyReportCloudContext(uid,{
    profile:{identity:{language:'zh-CN',timezone:'Asia/Hong_Kong'},background:{career_context:'合成职业背景'},professional_interests:['合成专业兴趣'],research_projects:[],information_preferences:{answer_style:['说明依据']}},
    preferences:{prefer:['保留证据'],avoid:['凑数'],target_reading_time_minutes:10,evidence_policy:['来源核验']},
    recent_interests:{topics:[]},watchlist:{sectors:[],stocks:[{name:'合成公司',symbol:'TEST',priority:'high',sectors:[],thesis_file:'theses/fixture.yaml'}],companies:[]},
    theses:{fixture:{name:'合成公司',symbol:'TEST',priority:'high',status:'active',thesis:{one_liner:'合成研究框架'}}},extension:{preserved:true},
  },0);
  const rich=['---','sourceId: synthetic-reader','title: 合成阅读样本','---','# 长标题阅读验证'+ '标题'.repeat(20),'',
    '这是含有**粗体**、`行内代码`与长链接的正文：[来源](/'+ 'long-link-'.repeat(40)+')。','',
    '## 列表与引用','','- 第一项','- 第二项','','> 保留知识文章的引用结构。','','![合成图示](/orbit-logo.png)','','## 代码与表格','','```typescript',
    'const longLine = "'+ 'long-code-'.repeat(40)+'";','```','','| 第一列 | 第二列 | 第三列 |','| --- | --- | --- |','| '+ '内容'.repeat(30)+' | 长表格 | 可横向滚动 |','',
    '## 数学与图示','','\\[','\\sum_{i=1}^{100} x_i^2 = y','\\]','','```mermaid','flowchart TD','A[阅读] --> B[核对证据]','B --> C[明确确认]','```','',
    '## 后续段落','',...Array.from({length:8},(_,i)=>`### 第${i+1}段\n\n${'用于核对字号、段落、滚动和定位的合成文字。'.repeat(12)}\n\n`)].join('\n');
  const {createHash}=await import('node:crypto');
  db.createLibraryEntry({id:'iteration-reader',user_id:uid,kind:'article',type:'knowledge',source_id:'synthetic-reader',slug:'synthetic-reader',title:'知识库长标题阅读样本'.repeat(6),content:rich,summary:'合成阅读验收',tags_json:'["合成"]',status:'active',source_type:'local',source_ref:null,source_url:null,metadata_json:'{}',relations_json:'[]',content_hash:createHash('sha256').update(rich).digest('hex'),created_at:stamp,updated_at:stamp,published_at:stamp,archived_at:null});
  db.upsertUserApiKey({id:randomUUID(),user_id:uid,api_key:'synthetic-preview-only',base_url:null,created_at:stamp,updated_at:stamp});
  const queue=await import('../server/orbit-queue.js');
  const baseWorker = queue.setOrbitWorker(async command => {
    const { userId, body } = command;
    if (byokUi && ['openai', 'gemini', 'openai_compatible', 'anthropic'].includes(body.provider)) return baseWorker(command);
    if (homeFusion && (fusionUsers.has(userId) || !accountUi && userId === uid)) return baseWorker(command);
    const selected=body.notificationId?notifications.notificationContinuation(userId,body.notificationId):undefined;
    const message = state.saveAiScheduleHistoryMessage({userId,role:'user',type:'text',content:body.text});
    if (body.attachmentIds?.length) {
      const { linkMessageAttachments } = await import('../server/orbit-attachments.js');
      command.assertActive();
      linkMessageAttachments(userId, message.id, body.attachmentIds);
    }
    await new Promise(resolve=>setTimeout(resolve,1200));
    const result={success:true,intent:'chat',reply:selected?`合成回应：已明确关联“${selected.title}”。`:'合成回应：普通对话。'};
    return () => {
      const saved = state.saveAiScheduleResponseHistory(userId, result);
      return { ...result, historyMessageId: saved.id };
    };
  });
}
} // shared preview fixtures
if (homePreview) {
  const { workBuddyProvider } = await import('../server/ai-provider-workbuddy.js');
  const { recordAiUsage } = await import('../server/ai-usage.js');
  db.upsertUserApiKey({ id: 'home-preview-key', user_id: uid, api_key: 'synthetic-preview-only', base_url: null, created_at: stamp, updated_at: stamp });
  orbit.setHomePreferences(uid, { enabled: true, useContext: false, selection: { provider: 'workbuddy', models: { workbuddy: 'glm-5.1' } } });
  workBuddyProvider.generate = async request => {
    if (request.usageSource !== 'home') throw new Error('该隔离预览仅模拟首页推荐');
    await new Promise(resolve => setTimeout(resolve, 600));
    request.controller?.signal.throwIfAborted();
    const { facts } = JSON.parse(request.input[0]?.text || '{}');
    recordAiUsage(request, 'workbuddy', { input_tokens: 120, output_tokens: 42 }, 0.00021);
    return JSON.stringify({ items: facts.slice(0, 3).map((item: {id: string;explanation: string}) => ({
      id: item.id, explanation: item.explanation,
    })) });
  };
}
if (byokUi) {
  const { saveByok } = await import('../server/ai-provider-byok.js');
  const { setByokAddressResolverForTests, setByokTransportForTests } = await import('../server/ai-byok-transport.js');
  setByokAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }]);
  const byokMatrix = [390,430,768,1440].flatMap(width => ['light', 'dark'].map(theme => 'byok-matrix-' + width + '-' + theme));
  const costMatrix = [390,430,768,1440].flatMap(width => ['light', 'dark'].map(theme => 'byok-cost-' + width + '-' + theme));
  const byokAccounts = isolatedByok ? ['byok', 'byok-cost-isolated'] : ['byok', ...byokMatrix, ...costMatrix, ...(checkinUi ? ['byok-flow', 'byok-flow-retry'] : [])];
  for (const name of byokAccounts) {
    db.createUser({ id: 'preview-' + name, email: name + '@example.invalid', password_hash: previewPasswordHash,
      role: 'user', disabled: 0, created_at: stamp, updated_at: stamp });
  }
  const byokOwners = byokAccounts.map(name => 'preview-' + name);
  if (byokPreview) byokOwners.push(uid);
  for (const owner of byokOwners) {
    const model = owner.startsWith('preview-byok-cost-') ? 'local-preview-phase-e-long-model-name-' + 'ledger'.repeat(12) : 'local-preview';
    await saveByok(owner, 'openai', { apiKey: 'synthetic-openai-preview', models: ['gpt-4o-mini'] });
    await saveByok(owner, 'gemini', { apiKey: 'synthetic-gemini-preview', models: ['gemini-2.5-flash'] });
    await saveByok(owner, 'openai_compatible', { apiKey: 'synthetic-compatible-preview', name: '合成兼容服务',
      baseUrl: 'https://api.example.invalid/v1', models: [model] });
  }
  setByokTransportForTests(async (url, _key, signal, value) => {
    signal.throwIfAborted();
    if (url.pathname.endsWith('/models')) return { data: [{ id: url.hostname === 'api.openai.com' ? 'gpt-4o-mini' :
      url.hostname === 'generativelanguage.googleapis.com' ? 'gemini-2.5-flash' : 'local-preview' }] };
    if (url.pathname.endsWith('/messages')) return { content: [{ type: 'text', text: '来自隔离 Anthropic 服务的合成回复。' }],
      usage: { input_tokens: 120, output_tokens: 42 } };
    const request = value as { messages: { content?: unknown }[] };
    const candidate = request.messages[1]?.content;
    let reply = '来自隔离 BYOK 服务的合成回复。';
    if (typeof candidate === 'string') {
      try {
        const data = JSON.parse(candidate);
        if (Array.isArray(data.facts)) reply = JSON.stringify({ items: data.facts.slice(0, 3).map((fact: { id: string; explanation: string }) => fact) });
      } catch { /* A normal chat message is not a Home facts envelope. */ }
    }
    const usage = typeof candidate === 'string' && candidate.includes('缺少输出用量')
      ? { prompt_tokens: 120 }
      : { prompt_tokens: 120, completion_tokens: 42, cost_usd: .00021 };
    return { choices: [{ message: { content: reply } }], usage };
  });
}
if (homeFusion) {
  const { workBuddyProvider } = await import('../server/ai-provider-workbuddy.js');
  const existing = workBuddyProvider.generate;
  workBuddyProvider.generate = async request => {
    if (request.usageSource === 'home' && homePreview) return existing(request);
    if (!fusionUsers.has(request.userId) && (accountUi || request.userId !== uid)) throw new Error('仅支持合成账号');
    // Automated Home flows assert the result and confirmation, not provider
    // latency. Yield once, keeping the manual preview's simulated delay.
    if (checkinUi) await new Promise<void>(resolve => setImmediate(resolve));
    else await new Promise(resolve => setTimeout(resolve, 350));
    request.controller?.signal.throwIfAborted();
    const today = new Date().toISOString().slice(0, 10);
    if (request.userId === 'preview-schedule-recovery' && request.responseMode === 'draft') {
      if (!request.instructions.includes('2026-12-09') || !request.input[0]?.text?.includes('提醒我明天11点00-11点20去理发 高优先级')) {
        throw new Error('合成排期回归缺少固定日期或原始请求');
      }
      return JSON.stringify({ intent: 'create', reply: '请核对理发日程', operations: [{ type: 'create', data: {
        title: '理发', type: 'event', start_time: '2026-12-10T11:00:00', end_time:'2026-12-10T11:20:00', priority:'high',
      } }] });
    }
    if (request.responseMode === 'draft') return JSON.stringify({
      intent: 'create', reply: '已整理好演示日程草稿，请核对后确认。', warnings: [],
      operations: [{ type: 'create', data: { title: '合成资料校对', type: 'event',
        start_time: today + 'T15:00:00', end_time: today + 'T16:00:00', category: 'work' } }],
    });
    return '合成回复：我已核对今天的安排。可以先安排最紧急的事项，再留出时间回顾。';
  };
}

const chatRound = chatRoundPreview ? await import('./orbit-chat-round-preview.js') : undefined;
if (chatRound) await chatRound.seedChatRoundPreview();
const app=express();
if (chatRound) app.get('/api/models', (_req, res) => res.json({
  models: [{ modelId: chatRound.roundPreviewModel, displayName: '本地合成模型' }], defaultModel: chatRound.roundPreviewModel,
}));
if (homePreview || homeFusion) {
  const { authenticate } = await import('../server/application.js');
  app.get('/api/models', authenticate, (req, res, next) => {
    if (accountUi && !fusionUsers.has((req as typeof req & { user: { userId: string } }).user.userId)) return next();
    res.json({ models: [{ modelId: 'glm-5.1', name: 'GLM 5.1（合成）' }, { modelId: 'synthetic-backup', name: '备选模型（合成）' }], defaultModel: 'glm-5.1' });
  });
}
if(browserAudit||accountUi||isolatedByok) {
  // Read-only synthetic integration displays, never SDK/model/CalDAV calls.
  app.get('/api/models',(_req,res)=>res.json({models:[],defaultModel:'glm-5.1'}));
  app.get('/api/integrations/caldav/status',(_req,res)=>res.json({enabled:false,writeEnabled:false,automationAvailable:false,mode:'full-one-way',includeCompleted:true}));
}
if(process.argv.includes('--iteration')) {
  // Synthetic readiness must not cause SDK login/model discovery on this preview.
  app.get('/api/models',(_req,res)=>res.json({models:[{modelId:'glm-5.1',displayName:'合成 WorkBuddy 模型'}],defaultModel:'glm-5.1'}));
  app.get('/api/check-login',(_req,res)=>res.json({isLoggedIn:true}));
}
app.use(api.app);app.use(express.static(path.resolve('dist')));app.get('*',(_req,res)=>res.sendFile(path.resolve('dist/index.html')));
const port=Number(process.argv[2]||4183),server=app.listen(port,'127.0.0.1',()=>{
  const address = server.address();
  if (process.send && address && typeof address !== 'string') {
    process.send({ port: address.port }, error => { if (error) process.exit(1); });
    return;
  }
  console.log(`Isolated preview: http://127.0.0.1:${port}; synthetic login ${chatRound?.roundPreviewEmail || 'preview@example.invalid'} / OrbitPreview123!`);
});
if(browserAudit) Object.assign(process.env,{ORBIT_UI_AUDIT_SYNTHETIC:'true',API_PROXY_TARGET:`http://127.0.0.1:${port}`});
const auditFrontend=browserAudit ? await (await import('vite')).createServer({mode:'ui-audit',server:{host:'127.0.0.1',port:port+1,strictPort:true}}) : undefined;
if(auditFrontend) { await auditFrontend.listen(); console.log(`Synthetic browser audit: http://127.0.0.1:${port+1}`); }
async function stop(){await auditFrontend?.close();server.closeAllConnections();server.close(()=>process.exit(0));}
process.off('SIGINT', stopDuringStartup);
process.off('SIGTERM', stopDuringStartup);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
