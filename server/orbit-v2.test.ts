import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type { Schedule } from './schedule-store.js';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'orbit-v2-test-'));
Object.assign(process.env,{DATA_DIR:root,NODE_ENV:'test',APP_ENV:'development',BACKGROUND_JOBS_ENABLED:'false',ORBIT_PROACTIVE_ENABLED:'false',BACKUP_ENCRYPTION_KEY:'synthetic-only'});
const api=await import('./index.js');await api.initializeServer();
const db=await import('./db.js'),store=await import('./orbit-store.js'),queue=await import('./orbit-queue.js'),schedules=await import('./schedule-store.js'),reminders=await import('./reminder-store.js'),sync=await import('./reminder-calendar-sync.js');
const {run,queryAll}=await import('./database/connection.js');
const time=await import('./orbit-time.js'),stats=await import('./orbit-statistics.js'),proactive=await import('./orbit-proactive.js');
const {schedulesForQuery}=await import('./orbit-schedule-context.js');
const {isReadOnlyScheduleQuery}=await import('./ai-intent.js');
const stamp='2026-10-01T00:00:00Z';
const users=['v2-owner','v2-other','v2-calendar','v2-days','v2-gap'].map(id=>db.createUser({id,email:`${id}@example.invalid`,password_hash:'synthetic',role:'user',disabled:0,created_at:stamp,updated_at:stamp}));
function item(title:string,date:string,extra:Partial<Schedule>={}) {return schedules.createSchedule({id:randomUUID(),user_id:'v2-owner',calendar_id:'personal',type:'event',title,start_time:date,end_time:date,all_day:false,category:'life',priority:'medium',is_completed:false,is_repeated:false,reminders:[],is_high_risk:false,created_at:stamp,updated_at:stamp,...extra});}
const localNow=new Date('2026-10-01T09:45:00Z');
test('natural query and all relative dates use supplied anchor across midnight and year boundary',()=>{
  for(const q of ['今天有什么事情要干吗','今天有啥要做的','今天要做什么','查询明天安排'])assert.equal(isReadOnlyScheduleQuery(q),true,q);
  assert.equal(isReadOnlyScheduleQuery('把今天的会议改到明天'),false);
  assert.deepEqual(time.resolveQueryDates('明天','2026-12-31'),['2027-01-01']);
  assert.deepEqual(time.resolveQueryDates('下周一和周五','2026-10-01'),['2026-10-02','2026-10-05']);
  assert.deepEqual(time.resolveQueryDates('下周末','2026-10-01'),['2026-10-10','2026-10-11']);
  assert.equal(time.resolveQueryDates('下周','2026-10-01').length,7);
  assert.deepEqual(time.resolveQueryDates('2026-10-20','2026-10-01'),['2026-10-20']);
  assert.throws(()=>time.resolveQueryDates('2月30日','2026-10-01'),/日期无效/);
  assert.equal(time.dateInZone(new Date('2026-09-30T16:01:00Z'),'Asia/Hong_Kong'),'2026-10-01');
});
test('query includes account timezone and overlapping event, excludes unscheduled placeholder',()=>{
  const cross=item('cross','2026-09-30T23:30:00',{end_time:'2026-10-01T00:30:00'}),utc=item('UTC','2026-09-30T17:00:00Z',{end_time:'2026-09-30T18:00:00Z'}),hanging=item('hanging','2026-10-01T09:00:00',{is_unscheduled:true,type:'todo'});
  const found=schedulesForQuery('v2-owner','2026-10-01','Asia/Hong_Kong');
  assert.ok(found.some(s=>s.id===cross.id));assert.ok(found.some(s=>s.id===utc.id));assert.ok(!found.some(s=>s.id===hanging.id));assert.equal(schedulesForQuery('v2-other','2026-10-01','Asia/Hong_Kong').length,0);
});
test('one permanent main chat preserves old history and scoped chats enforce ownership',()=>{
  const old=store.createConversation('v2-owner','old');
  db.createAiScheduleMessage({id:'legacy-v2',user_id:'v2-owner',role:'user',type:'text',content:'legacy',intent:null,schedule_items:null,plan:null,created_at:stamp});
  const id=store.ensureDefaultConversation('v2-owner');assert.equal(id,old.id);assert.equal(store.listConversations('v2-owner')[0].title,'Orbit');assert.equal(db.getAiScheduleMessages('v2-owner',0)[0].conversation_id,id);
  assert.throws(()=>store.deleteConversation('v2-owner',id),/主对话/);assert.throws(()=>store.renameConversation('v2-owner',id,'renamed'),/固定/);
  const s=item('Scoped','2026-10-01T19:00:00'),scope=store.createConversation('v2-owner','Scoped',s.id);
  assert.ok(store.workingContext('v2-owner',scope.id,'这个','2026-10-01').includes(s.id));assert.throws(()=>store.createConversation('v2-other','forbidden',s.id),/事项/);
  const other=store.createConversation('v2-owner','separate');store.renameConversation('v2-owner',other.id,'target row');assert.equal(store.conversation('v2-owner',scope.id).title,'Scoped');
});
test('stats use same task cohort denominator, avoid projected cycles, account isolation and week/month/year boundaries',()=>{
  const s=item('Done','2026-10-01T18:00:00',{is_completed:true}),task=reminders.createReminderTask({userId:'v2-owner',type:'generic',name:'stats-cycle',config:{templateKey:'custom',rule:{frequency:'once',anchorDate:'2026-10-02',advancePolicy:'calendar'},reminderOffsets:[0],reminderTime:'12:00',priority:'medium',actionGuide:''}});
  sync.syncReminderTaskToCalendar(task);
  const data=stats.getOrbitStatistics('v2-owner','week','2026-10-01',localNow);
  assert.equal(data.window.start,'2026-09-28');assert.equal(data.window.end,'2026-10-04');assert.equal(data.details.filter(d=>d.title==='stats-cycle').length,1);
  assert.equal(data.tasks.total,data.tasks.completed+data.tasks.pending);assert.ok(data.tasks.unknownCompletedAt>=1);assert.ok(data.details.some(d=>d.id===s.id));
  assert.equal(stats.getOrbitStatistics('v2-other','week','2026-10-01',localNow).tasks.total,0);
  assert.equal(stats.getOrbitStatistics('v2-owner','year','2026-10-01',localNow).trend.length,12);
  assert.equal(time.statisticsPeriod('month','2028-02-15').end,'2028-02-29');
});
test('statistics calendar bounds keep a continuous account range across a skipped or repeated midnight', () => {
  const userId = 'v2-calendar';
  const defaults = {
    id: randomUUID(), user_id: userId, enabled: 0, hour: 8, minute: 0, created_at: stamp, updated_at: stamp,
  };
  for (const [zone, start, expected] of [
    ['Asia/Amman', '2011-04-01', '2011-03-31T22:00:00.000Z'],
    ['Africa/Cairo', '2014-08-01', '2014-07-31T22:00:00.000Z'],
    ['America/Havana', '2015-11-01', '2015-11-01T04:00:00.000Z'],
    ['America/St_Johns', '2009-11-01', '2009-11-01T02:30:00.000Z'],
    ['Asia/Shanghai', '2026-03-01', '2026-02-28T16:00:00.000Z'],
  ]) {
    db.upsertReminder({ ...defaults, timezone: zone });
    const current = stats.getOrbitStatistics(userId, 'month', start, localNow);
    const earlier = stats.getOrbitStatistics(userId, 'month', time.addDateDays(start, -1), localNow);
    assert.equal(current.window.startAt, expected, zone);
    assert.equal(earlier.window.endAt, expected, zone);
    assert.equal(current.window.start, start);
    assert.equal(current.trend[0].date, start);
    assert.equal(time.dateInZone(new Date(Date.parse(expected) - 1), zone), earlier.window.end);
    assert.equal(time.dateInZone(new Date(expected), zone), start);
    const exact = stats.getOrbitStatistics(userId, 'custom', undefined, localNow, {
      from: current.window.startAt, to: current.window.endAt,
    });
    assert.deepEqual(exact.trend, current.trend);
  }
});

test('statistics adjacent weeks and years share a skipped midnight without losing the boundary item', () => {
  const userId = 'v2-calendar';
  for (const [period, zone, day, expected] of [
    ['week', 'Asia/Tehran', '2021-03-22', '2021-03-21T20:30:00.000Z'],
    ['year', 'Asia/Kathmandu', '1986-01-01', '1985-12-31T18:30:00.000Z'],
  ]) {
    db.upsertReminder({ id: randomUUID(), user_id: userId, enabled: 0, hour: 8, minute: 0,
      created_at: stamp, updated_at: stamp, timezone: zone });
    const previous = new Date(Date.parse(expected) - 1).toISOString();
    const before = item(period + ' before', previous, { user_id: userId });
    const first = item(period + ' first', expected, { user_id: userId });
    const after = item(period + ' after', new Date(Date.parse(expected) + 1).toISOString(), { user_id: userId });
    const a = stats.getOrbitStatistics(userId, period, time.addDateDays(day, -1), localNow);
    const b = stats.getOrbitStatistics(userId, period, day, localNow);
    assert.equal(a.window.endAt, expected);
    assert.equal(b.window.startAt, expected);
    assert.deepEqual(a.details.map(x => x.id), [before.id]);
    assert.deepEqual(b.details.map(x => x.id).sort(), [first.id, after.id].sort());
    assert.equal(a.trend.at(-1)?.tasks, 1);
    assert.equal(b.trend[0].tasks, 2);
  }
});

test('statistics saved range can re-read its canonical UTC instant before year zero', async () => {
  const userId = 'v2-calendar';
  db.upsertReminder({ id: randomUUID(), user_id: userId, enabled: 0, hour: 8, minute: 0,
    created_at: stamp, updated_at: stamp, timezone: 'Asia/Shanghai' });
  const reports = await import('./activity-reports.js');
  const report = reports.createActivityReport(userId, { period: 'month', date: '0000-01-01' }, localNow);
  assert.match(report.rangeStart, /^-000001-12-31T/);
  const window = (from: string) => stats.getOrbitStatistics(userId, 'custom', undefined, localNow,
    { from, to: report.rangeEnd }).window;
  assert.equal(window(report.rangeStart).start, '0000-01-01');
  assert.throws(() => window('-000001-12-30T24:00:00.000Z'), /含时区的起止时间/);
  assert.throws(() => window('-000001-11-31T23:59:59.999Z'), /含时区的起止时间/);
  assert.throws(() => window('-000001-12-30T23:59:59.999Z'), /日期超出支持范围/);
  assert.equal(reports.activityReportFreshness(userId, report.id).changed, false);
  assert.deepEqual(reports.getActivityReport(userId, report.id), report);
});

test('statistics month length uses the full Gregorian year including year zero', () => {
  for (const year of ['0000', '0004', '0099', '0100', '0400', '1900', '2000', '2028']) {
    assert.deepEqual(time.statisticsPeriod('month', year + '-02-15'), {
      start: year + '-02-01', end: time.addDateDays(year + '-03-01', -1),
    });
  }
});

test('statistics custom bounds require real dates and keep offset-aware half-open instants', () => {
  const window = (from: string, to: string) =>
    stats.getOrbitStatistics('v2-other', 'custom', undefined, localNow, { from, to }).window;
  for (const invalid of ['2026-02-29T16:00:00Z', '2026-02-28T24:00:00+08:00', '2026-02-28T09:00', '2026-02-28T12:00:00+24:00']) {
    assert.throws(() => window(invalid, '2026-03-03T09:00:00Z'), /含时区的起止时间/);
    assert.throws(() => window('2026-02-27T09:00:00Z', invalid), /含时区的起止时间/);
  }
  assert.throws(() => window('2026-01-01T00:00:00Z', '2026-01-01T08:00+08:00'), /结束晚于开始/);
  assert.throws(() => window('2024-01-01T00:00:00Z', '2025-01-02T00:00:00.001Z'), /1 年以内/);
  const range = window('2026-11-01T01:30:00.003-0400', '2026-11-01T01:30:00.004-05:00');
  assert.equal(range.startAt, '2026-11-01T05:30:00.003Z');
  assert.equal(range.endAt, '2026-11-01T06:30:00.004Z');
});

test('statistics count date-only and midnight all-day schedules on the same account day', () => {
  const userId = 'v2-days';
  const add = (title: string, date: string, extra: Partial<Schedule> = {}) =>
    item(title, date, { user_id: userId, all_day: true, ...extra });
  add('earlier', '2026-09-28');
  add('today', '2026-10-01T00:00:00');
  add('done', '2026-10-01', { is_completed: true });
  add('tomorrow', '2026-10-02');
  add('before', '2026-09-27');
  add('next', '2026-10-05');
  add('later', '2026-10-10T00:00');
  add('outside', '2026-10-12');
  add('at midnight', '2026-10-04T16:00:00Z', { all_day: false });
  const data = stats.getOrbitStatistics(userId, 'week', '2026-10-01', localNow);
  assert.deepEqual(data.details.map(d => d.title).sort(), ['done', 'earlier', 'today', 'tomorrow']);
  assert.deepEqual(data.trend.map(d => d.tasks), [1, 0, 0, 2, 1, 0, 0]);
  assert.equal(data.tasks.total, 4);
  assert.equal(data.tasks.completed, 1);
  assert.equal(data.tasks.unknownCompletedAt, 1);
  assert.equal(data.tasks.overdue, 1);
  assert.equal(data.activity.overdue, 2);
  assert.deepEqual(data.activity.weekly.overdueDetails.map(d => d.title), ['before', 'earlier']);
  const upcoming = data.activity.weekly.upcomingDetails;
  assert.deepEqual(upcoming.map(d => d.title).sort(), ['at midnight', 'later', 'next']);
  assert.equal(upcoming.at(-1)?.title, 'later');
  assert.deepEqual(data.activity.upcoming.map(d => d.title), upcoming.map(d => d.title));
  assert.equal(data.activity.upcoming.some(d => 'allDay' in d), false);
  assert.equal(upcoming.find(d => d.title === 'next')?.allDay, true);
  const exact = (from: string, to: string) =>
    stats.getOrbitStatistics(userId, 'custom', undefined, localNow, { from, to }).details.map(d => d.title).sort();
  assert.deepEqual(exact('2026-10-01T00:00+08:00', '2026-10-02T00:00+08:00'), ['done', 'today']);
  assert.deepEqual(exact('2026-10-01T00:00:00.001+08:00', '2026-10-02T00:00:00.001+08:00'), ['tomorrow']);
});

test('statistics keep all-day dates when the account month starts with a clock jump', () => {
  const userId = 'v2-gap';
  db.upsertReminder({ id: randomUUID(), user_id: userId, enabled: 0, hour: 8, minute: 0,
    created_at: stamp, updated_at: stamp, timezone: 'Asia/Amman' });
  for (const date of ['2011-04-01', '2011-04-01T00:00:00']) item(date, date, { user_id: userId, all_day: true });
  const month = (anchor: string) => stats.getOrbitStatistics(userId, 'month', anchor, localNow);
  assert.equal(month('2011-03-31').tasks.total, 0);
  const april = month('2011-04-01');
  assert.equal(april.tasks.total, 2);
  assert.equal(april.trend[0].tasks, 2);
  const exact = stats.getOrbitStatistics(userId, 'custom', undefined, localNow,
    { from: april.window.startAt, to: april.window.endAt });
  assert.deepEqual(exact.details, april.details);
});

test('statistics following days do not repeat a skipped final date from the current month', () => {
  const userId = 'v2-gap';
  db.upsertReminder({ id: randomUUID(), user_id: userId, enabled: 0, hour: 8, minute: 0,
    created_at: stamp, updated_at: stamp, timezone: 'Pacific/Kiritimati' });
  const dates = ['1994-12-31', '1995-01-01', '1995-01-07', '1995-01-08'];
  for (const date of dates) item(date, date, { user_id: userId, all_day: true });
  const december = stats.getOrbitStatistics(userId, 'month', '1994-12-15', localNow);
  assert.deepEqual(december.details.map(v => v.title), [dates[0]]);
  assert.deepEqual(december.activity.upcoming.map(v => v.title), dates.slice(1, 3));
  assert.deepEqual(december.activity.weekly.upcomingDetails.map(v => v.title), dates.slice(1, 3));
});

test('statistics following days do not carry a skipped midnight hour into the next week', () => {
  const userId = 'v2-gap';
  db.upsertReminder({ id: randomUUID(), user_id: userId, enabled: 0, hour: 8, minute: 0,
    created_at: stamp, updated_at: stamp, timezone: 'Asia/Amman' });
  const last = item('late', '2011-04-07T23:59:59.999', { user_id: userId });
  const next = item('outside', '2011-04-08T00:00:00', { user_id: userId, all_day: true });
  const march = stats.getOrbitStatistics(userId, 'month', '2011-03-31', localNow);
  assert.ok(march.activity.upcoming.some(v => v.id === last.id));
  assert.ok(!march.activity.weekly.upcomingDetails.some(v => v.id === next.id));
  assert.ok(!march.activity.upcoming.some(v => v.id === next.id));
});

test('statistics following custom ranges preserve milliseconds at the exclusive next cutoff', () => {
  const userId = 'v2-days';
  const first = item('still inside', '2029-10-09', { user_id: userId, all_day: true });
  item('after', '2029-10-09T00:00:00.001+08:00', { user_id: userId });
  const custom = stats.getOrbitStatistics(userId, 'custom', undefined, localNow, {
    from: '2029-10-01T00:00+08:00', to: '2029-10-02T00:00:00.001+08:00',
  });
  assert.deepEqual(custom.activity.weekly.upcomingDetails.map(v => v.id), [first.id]);
  assert.deepEqual(custom.activity.upcoming.map(v => v.id), [first.id]);
});

test('statistics following natural periods retain their day membership and trend when compared', async () => {
  const userId = 'v2-gap';
  const reports = await import('./activity-reports.js');
  for (const [timezone, period, date] of [
    ['Asia/Amman', 'month', '2011-03-31'], ['Pacific/Kiritimati', 'month', '1994-12-15'],
    ['Asia/Shanghai', 'year', '2025-07-19'], ['Asia/Shanghai', 'week', '2025-07-19'],
  ]) {
    db.upsertReminder({ id: randomUUID(), user_id: userId, enabled: 0, hour: 8, minute: 0,
      created_at: stamp, updated_at: stamp, timezone });
    const saved = reports.createActivityReport(userId, { period, date });
    assert.equal(reports.activityReportFreshness(userId, saved.id).changed, false, timezone + period);
    item('new in ' + period, date, { user_id: userId, all_day: true });
    assert.equal(reports.activityReportFreshness(userId, saved.id).changed, true);
    assert.deepEqual(reports.getActivityReport(userId, saved.id), saved);
  }
});

test('knowledge reads deduplicate reloads, citations count only actual referenced sources and backups do not double count',()=>{
  run('INSERT INTO library_entries (id,user_id,kind,type,title,content,content_hash,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',['entry-v2','v2-owner','article','knowledge','Entry','Body','synthetic-hash','active',stamp,stamp]);
  stats.recordKnowledgeRead('v2-owner','entry-v2',localNow);stats.recordKnowledgeRead('v2-owner','entry-v2',localNow);assert.throws(()=>stats.recordKnowledgeRead('v2-other','entry-v2',localNow),/不存在/);
  stats.recordKnowledgeRead('v2-owner','entry-v2',new Date('2026-10-01T10:01:00Z'));
  stats.recordKnowledgeCitations('v2-owner','answer',[{id:'entry-v2',referenced:true},{id:'entry-v2',referenced:true},{id:'missing',referenced:true}],localNow);
  stats.recordKnowledgeCitations('v2-owner','unused',[{id:'entry-v2',referenced:false}],localNow);
  let d=stats.getOrbitStatistics('v2-owner','week','2026-10-01',localNow);assert.equal(d.knowledge.reads,1);assert.equal(d.knowledge.citations,1);
  const exported=store.exportOrbit('v2-owner');store.restoreOrbit('v2-owner',exported,'merge');d=stats.getOrbitStatistics('v2-owner','week','2026-10-01',localNow);assert.equal(d.knowledge.reads,1);
});
test('proactive default is off; explicit reminder preserved, durable dedupe and unread main chat',async()=>{
  const s=item('Take parcel','2026-10-01T18:00:00',{location:'驿站',notes:'取件码',reminders:['15']});
  const old=proactive.setProactiveEnhancer(async()=> '提前准备取件码。');
  try {
    assert.equal((await proactive.runOrbitProactiveTick(localNow)).sent,0);proactive.setProactivePreference('v2-owner',true);
    assert.ok(proactive.proactiveCandidates('v2-owner').some(c=>c.schedule.id===s.id&&c.trigger==='2026-10-01T09:45:00.000Z'));
    assert.equal((await proactive.runOrbitProactiveTick(localNow)).sent,1);assert.equal((await proactive.runOrbitProactiveTick(localNow)).sent,0);
    schedules.updateSchedule(s.id,{notes:'Updated notes after notification'});assert.equal((await proactive.runOrbitProactiveTick(localNow)).sent,0);
    const main=store.listConversations('v2-owner')[0];assert.equal(main.unread,1);store.markConversationRead('v2-owner',main.id,new Date().toISOString());assert.equal(store.listConversations('v2-owner')[0].unread,0);
    assert.equal(queryAll<any>('SELECT * FROM orbit_proactive_events WHERE schedule_id=?',[s.id])[0].state,'sent');
  }finally{proactive.setProactiveEnhancer(old);proactive.setProactivePreference('v2-owner',false);}
});
test('AI result cannot send after task moves, completes, gets disabled or account turns off; no past flood',async()=>{
  const s=item('Race','2026-10-01T18:01:00');let release!:()=>void;
  const old=proactive.setProactiveEnhancer(async()=>{await new Promise<void>(r=>{release=r;});return 'old';});
  proactive.setProactivePreference('v2-owner',true);
  try {
    const work=proactive.runOrbitProactiveTick(new Date('2026-10-01T09:46:00Z'));
    for(let i=0;i<50&&!release;i++)await new Promise(r=>setTimeout(r,5));assert.ok(release);
    schedules.updateSchedule(s.id,{start_time:'2026-10-02T18:01:00',end_time:'2026-10-02T18:01:00'});release();assert.equal((await work).sent,0);
    proactive.setScheduleReminder('v2-owner',s.id,false,15);assert.ok(!proactive.proactiveCandidates('v2-owner').some(c=>c.schedule.id===s.id));
    item('Past','2020-01-01T09:00:00');assert.equal((await proactive.runOrbitProactiveTick(new Date('2026-10-01T10:00:00Z'))).sent,0);
  }finally{release?.();proactive.setProactiveEnhancer(old);proactive.setProactivePreference('v2-owner',false);}
});
test('snooze changes reminder only, tomorrow uses account morning, action is one-time and owner-only',async()=>{
  const s=item('Snooze','2026-10-01T18:05:00');const old=proactive.setProactiveEnhancer(async()=> '');proactive.setProactivePreference('v2-owner',true);
  try {
    const now=new Date('2026-10-01T09:50:00Z');assert.equal((await proactive.runOrbitProactiveTick(now)).sent,1);
    const event=queryAll<any>('SELECT * FROM orbit_proactive_events WHERE schedule_id=?',[s.id])[0];
    assert.throws(()=>proactive.actOnProactiveEvent('v2-other',event.id,'tomorrow',now),/不存在/);
    proactive.actOnProactiveEvent('v2-owner',event.id,'tomorrow',now);assert.equal(schedules.getSchedule(s.id)?.start_time,s.start_time);assert.equal(proactive.getScheduleReminder('v2-owner',s.id).snoozedUntil,'2026-10-02T01:00:00.000Z');assert.throws(()=>proactive.actOnProactiveEvent('v2-owner',event.id,'complete',now),/已处理/);
    assert.equal((await proactive.runOrbitProactiveTick(new Date('2026-10-02T01:00:00Z'))).sent,1);assert.equal((await proactive.runOrbitProactiveTick(new Date('2026-10-02T01:01:00Z'))).sent,0);
  }finally{proactive.setProactiveEnhancer(old);proactive.setProactivePreference('v2-owner',false);}
});
test('HTTP natural today query uses real schedules without an AI key; new endpoints require authentication and ownership',async()=>{
  const server=api.app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const req=(url:string,user=0,method='GET',body?:unknown)=>fetch(base+url,{method,headers:{Authorization:'Bearer '+api.signUserToken(users[user]),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  try {
    assert.equal((await fetch(base+'/api/orbit/statistics')).status,401);assert.equal((await req('/api/orbit/statistics?period=invalid')).status,400);
    const today=time.dateInZone(new Date()),s=item('HTTP today',`${today}T18:00:00`),cid=store.ensureDefaultConversation('v2-owner'),id=randomUUID();
    assert.equal((await req('/api/orbit/requests',0,'POST',{requestId:id,conversationId:cid,text:'今天有什么事情要干吗'})).status,202);
    for(let i=0;i<100&&store.getRequest('v2-owner',id)?.state!=='completed';i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(store.getRequest('v2-owner',id)?.state,'completed');assert.ok(JSON.parse(store.getRequest('v2-owner',id)!.result!).scheduleItems.some((x:any)=>x.id===s.id));
    assert.equal((await req(`/api/orbit/schedules/${s.id}/reminder`,1,'PATCH',{enabled:true,minutes:15})).status,400);
    assert.equal((await req('/api/orbit/knowledge/entry-v2/read',1,'POST',{})).status,400);
    assert.equal((await req(`/api/orbit/conversations/${cid}/read`,1,'POST',{})).status,400);
  }finally{await new Promise<void>(r=>server.close(()=>r()));}
});
test('quiet hours suppress proactive chat; explicit zero minute reminders, completion and restore are safe',async()=>{
  const s=item('At start','2026-10-03T12:00:00',{reminders:['0']});const now=new Date('2026-10-03T04:00:00Z');const old=proactive.setProactiveEnhancer(async()=> '');
  db.upsertReminder({id:'v2-pref',user_id:'v2-owner',enabled:0,hour:8,minute:0,timezone:'Asia/Shanghai',quiet_hours_enabled:1,quiet_start:'11:00',quiet_end:'13:00',created_at:stamp,updated_at:stamp});proactive.setProactivePreference('v2-owner',true);
  try{
    assert.equal((await proactive.runOrbitProactiveTick(now)).sent,0);db.upsertReminder({...db.getReminder('v2-owner')!,quiet_hours_enabled:0});
    assert.equal((await proactive.runOrbitProactiveTick(now)).sent,1);const e=queryAll<any>('SELECT * FROM orbit_proactive_events WHERE schedule_id=?',[s.id])[0];
    proactive.actOnProactiveEvent('v2-owner',e.id,'complete',now);assert.equal(schedules.getSchedule(s.id)?.is_completed,true);assert.equal((await proactive.runOrbitProactiveTick(now)).sent,0);
    const snapshot=store.exportOrbit('v2-owner');store.restoreOrbit('v2-owner',snapshot,'replace');assert.equal(proactive.getProactivePreference('v2-owner'),db.getReminder('v2-owner')?.in_app_enabled===1);assert.equal(store.listConversations('v2-owner').filter(c=>c.is_main===1).length,1);
  }finally{proactive.setProactiveEnhancer(old);proactive.setProactivePreference('v2-owner',false);}
});
test('cycle proactive completion records one real cycle and its next projection; no deadline or recurrence change',async()=>{
  const task=reminders.createReminderTask({userId:'v2-owner',type:'generic',name:'proactive-cycle',config:{templateKey:'custom',rule:{frequency:'interval',anchorDate:'2026-10-04',interval:7,unit:'day',advancePolicy:'calendar'},reminderOffsets:[0],reminderTime:'12:00',priority:'medium',actionGuide:''}});sync.syncReminderTaskToCalendar(task);
  const old=proactive.setProactiveEnhancer(async()=> ''),now=new Date('2026-10-04T04:00:00Z');proactive.setProactivePreference('v2-owner',true);
  const before=stats.getOrbitStatistics('v2-owner','week','2026-10-04',now).tasks.actualCompleted;
  try{
    assert.equal((await proactive.runOrbitProactiveTick(now)).sent,1);const e=queryAll<any>('SELECT * FROM orbit_proactive_events WHERE instance_id=?',[task.currentCycle!.id])[0];proactive.actOnProactiveEvent('v2-owner',e.id,'complete',now);
    assert.equal(reminders.getReminderHistory(task.id,'v2-owner').find(c=>c.id===task.currentCycle!.id)?.status,'completed');assert.equal(schedules.getSchedule(`reminder-cycle:${task.currentCycle!.id}`)?.is_completed,true);
    const next=reminders.getReminderTask(task.id,'v2-owner')!;assert.ok(next.currentCycle!.dueDate>task.currentCycle!.dueDate);assert.equal(next.currentCycle?.plannedDate,null);assert.ok(schedules.getSchedule(`reminder-cycle:${next.currentCycle!.id}`));
    assert.equal(stats.getOrbitStatistics('v2-owner','week','2026-10-04',now).tasks.actualCompleted,before+1);
  }finally{proactive.setProactiveEnhancer(old);proactive.setProactivePreference('v2-owner',false);}
});
test('proactive worker lifecycle is independent from mail and other background jobs',async()=>{
  const {createRuntime}=await import('./runtime/bootstrap.js');let proactiveStarts=0,mailStarts=0,stops=0;
  const runtime=createRuntime({app:api.app,initializeServer:async()=>{},runtimeConfig:{PORT:'0',backgroundJobsEnabled:false},backgroundJobs:{start(){mailStarts++;},async stop(){}},proactiveJobs:{start(){proactiveStarts++;},async stop(){stops++;}},runtimeProactiveEnabled:true,logServiceStarted(){}});
  await runtime.start();await runtime.start();assert.equal(proactiveStarts,1);assert.equal(mailStarts,0);await runtime.stop();assert.equal(stops,1);
});
test('reports dedupe same date/source and exclude candidates; initial and unchanged knowledge versions are not updates',async()=>{
  const activity=await import('./activity-store.js');
  for(const [source,status] of [['local','received'],['local','received'],['cloud','received'],['cloud','candidate']] as const)activity.createDailyReport({userId:'v2-owner',reportDate:'2026-10-01',source,deliveryStatus:status,markdown:'synthetic',contentHash:randomUUID()});
  for(const [i,hash] of ['baseline','changed','changed'].entries())run('INSERT INTO library_entry_versions (id,entry_id,user_id,content_hash,content,created_at) VALUES (?,?,?,?,?,?)',[`v2-version-${i}`,'entry-v2','v2-owner',hash,'synthetic',`2026-10-01T0${i}:00:00Z`]);
  const data=stats.getOrbitStatistics('v2-owner','week','2026-10-01',localNow);assert.equal(data.reports.total,2);assert.equal(data.reportDetails.length,2);assert.equal(data.reports.candidates,1);assert.equal(data.knowledge.updates,1);
  assert.equal(stats.getOrbitStatistics('v2-owner','week','2026-10-01',localNow,{reportSource:'cloud'}).reports.total,1);
  assert.equal(stats.getOrbitStatistics('v2-owner','month','2020-01-01',localNow).historyTracked,false);
});
test('query windows start on the first actual instant and skip dates with no instants', () => {
  for (const [day, instant] of [['2011-04-01', '2011-03-31T22:00:00Z'], ['2014-08-01', '2014-07-31T22:00:00Z']]) {
    const zone = day.startsWith('2011') ? 'Asia/Amman' : 'Africa/Cairo';
    const previous = time.addDateDays(day, -1);
    const edge = item('midnight', instant);
    const prior = item('before', new Date(Date.parse(instant) - 1).toISOString());
    const today = schedulesForQuery('v2-owner', day, zone).map(row => row.id);
    const yesterday = schedulesForQuery('v2-owner', previous, zone).map(row => row.id);
    assert.ok(today.includes(edge.id));
    assert.ok(!today.includes(prior.id));
    assert.ok(yesterday.includes(prior.id));
    assert.ok(!yesterday.includes(edge.id));
  }
  const span = item('skip', '2011-12-29T20:00:00Z', { end_time: '2011-12-30T18:00:00Z' });
  const written = item('written', '2011-12-30', { all_day: true });
  const skipped = schedulesForQuery('v2-owner', '2011-12-30', 'Pacific/Apia');
  assert.ok(!skipped.some(s => s.id === span.id));
  assert.ok(skipped.some(s => s.id === written.id));
});

test('an ordinary local schedule query uses the account day, order and period of each card', async () => {
  const requestId = randomUUID();
  const userId = 'v2-owner';
  const conversationId = store.ensureDefaultConversation(userId);
  const targetDate = '2032-12-31';
  const zulu = item('one', '2032-12-30T17:00:00Z', { category: 'work' });
  const floating = item('earlier', '2032-12-31T00:15:00', { category: 'travel' });
  const overnight = item('continues', '2032-12-30T23:30:00', { end_time: '2032-12-31T00:30:00', category: 'health' });
  const entries = schedules.getAllSchedules(userId).map(row => row.id).sort();
  queue.submitOrbitRequest(userId, { requestId, conversationId, targetDate, text: '今天有哪些日程' });
  for (let step = 0; step < 200 && store.getRequest(userId, requestId)?.state !== 'completed'; step++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const record = store.getRequest(userId, requestId);
  assert.equal(record?.state, 'completed');
  const result = JSON.parse(record!.result!);
  assert.equal(result.changed, false);
  assert.deepEqual(result.scheduleItems.map((s: Schedule) => s.id), [overnight.id, floating.id, zulu.id]);
  assert.match(result.reply, /上午有出行和工作安排/);
  assert.match(result.reply, /跨日延续的健康安排/);
  assert.doesNotMatch(result.reply, /下午有|晚上有/);
  assert.match(result.reply, /2032-12-31（Asia\/Shanghai）/);
  assert.deepEqual(schedules.getAllSchedules(userId).map(row => row.id).sort(), entries);
});

test('schedule date queries keep years before 0100 and reject overflowing adjacent months', () => {
  const dates = time.resolveQueryDates('本月', '0000-02-12');
  assert.deepEqual([dates[0], dates.at(-1), dates.length], ['0000-02-01', '0000-02-29', 29]);
  assert.equal(time.resolveQueryDates('下月', '0099-12-30')[0], '0100-01-01');
  assert.throws(() => time.resolveQueryDates('上月', '0000-01-01'), /超出支持范围/);
});

test('the calendar tool orders one account day before taking the first 50 schedules', async () => {
  const { createOrbitTools } = await import('./orbit-tools.js');
  const date = '2034-08-01';
  const { withPersistenceTransaction } = await import('./persistence.js');
  const later = withPersistenceTransaction(() => Array.from({ length: 50 }, (_, i) =>
    item('afternoon ' + i, date + 'T08:' + String(i).padStart(2, '0') + ':00Z')));
  const early = item('noon', date + 'T12:00:00');
  const expected = [early, ...later.slice(0, 49)].map(row => row.id);
  const batches: string[][] = [];
  const context = createOrbitTools({
    userId: 'v2-owner', timezone: 'Asia/Hong_Kong', allowKnowledge: false, allowHistory: false,
    onSchedules: rows => batches.push(rows.map(row => row.id)),
  });
  const calendar = context.tools.find(tool => tool.name === 'calendar')!;
  const response = await calendar.execute({ date }) as { data: Schedule[] };
  assert.equal(response.data.length, 50);
  assert.equal(response.data[0].title, 'noon');
  assert.deepEqual(response.data.map(row => row.id), expected);
  assert.deepEqual(batches, [expected]);
});

test('a floating time in a midnight gap belongs to its written date for day queries', () => {
  const day = '2011-04-01', last = '2011-03-31', zone = 'Asia/Amman';
  const floating = item('floating', day + 'T00:30:00');
  const todo = item('todo', day + 'T00:20:00', { type: 'todo' });
  const starts = item('starts in gap', day + 'T00:30', { end_time: day + 'T01:15' });
  const overnight = item('ends in gap', last + 'T23:40', { end_time: day + 'T00:30:00' });
  const midnight = item('ends on boundary', last + 'T23:50', { end_time: day + 'T00:00' });
  const during = schedulesForQuery('v2-owner', day, zone).map(s => s.id);
  const before = schedulesForQuery('v2-owner', last, zone).map(s => s.id);
  for (const row of [floating, todo, starts]) {
    assert.ok(during.includes(row.id), row.title);
    assert.ok(!before.includes(row.id), row.title);
  }
  assert.ok(during.includes(overnight.id) && before.includes(overnight.id));
  assert.ok(!during.includes(midnight.id) && before.includes(midnight.id));
});

test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
