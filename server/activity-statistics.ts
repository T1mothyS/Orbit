import { queryAll, queryOne } from './database/connection.js';
import { getAllSchedules } from './schedule-store.js';
import { readReminderProjectionSources } from './reminder-store.js';
import { listCompletions } from './activity-store.js';
import { dateInZone, addDateDays, reportClock } from './orbit-time.js';
import { parseScheduleStart, scheduleDateInTimezone } from './schedule-time.js';
import { orbitObjectPath } from '../src/utils/orbit-links.js';

export function activityStatistics(userId:string,range:{startAt:string;endAt:string;timezone:string},now:Date,taskType='all',naturalEnd?:string) {
  const start=Date.parse(range.startAt),end=Date.parse(range.endAt);
  const instant = reportClock(range.timezone);
  const inside=(value:string)=>{const at=instant(value);return at>=start&&at<end;};
  const schedules=getAllSchedules(userId).filter(s=>!s.id.startsWith('reminder-cycle:')&&(taskType==='all'||taskType===s.type));
  const projections=readReminderProjectionSources(userId).filter(p=>taskType==='all'||taskType==='reminder');
  // A civil day may start at 01:00 or be skipped altogether. Count seven
  // dates after the inclusive last day, not from a displaced midnight.
  const boundary = new Date(end);
  const nextDay = naturalEnd ? addDateDays(naturalEnd, 8) : addDateDays(dateInZone(boundary, range.timezone), 7);
  const nextEnd = naturalEnd ? instant(nextDay, true) : instant(nextDay + 'T' + new Intl.DateTimeFormat('en-GB', {
    timeZone: range.timezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(boundary)) + boundary.getUTCMilliseconds();
  const tasks=new Map(projections.map(p=>[p.task.id,p.task]));
  const completions=listCompletions(userId).filter(c=>!c.reopenedAt&&inside(c.completedAt)&&(taskType==='all'||(taskType==='reminder'?c.sourceType==='reminder':schedules.some(s=>s.id===c.sourceId))));
  const valid=new Map(completions.map(c=>[`${c.sourceType}:${c.instanceId||c.sourceId}`,c]));
  const notes=queryAll<any>('SELECT id,created_at FROM note_items WHERE user_id=?',[userId]);
  const messages=queryAll<any>("SELECT id,conversation_id,created_at FROM ai_schedule_messages WHERE user_id=? AND role='user'",[userId]);
  const allEvents=queryAll<any>('SELECT * FROM orbit_activity_events WHERE user_id=? AND occurred_at>=? AND occurred_at<? ORDER BY occurred_at',[userId,range.startAt,range.endAt]);
  const events=allEvents.map(e=>({...e,data:JSON.parse(e.metadata)}));
  const knowledge=queryAll<any>('SELECT entry_id,kind,created_at FROM orbit_knowledge_events WHERE user_id=? AND created_at>=? AND created_at<?',[userId,range.startAt,range.endAt]);
  const created=schedules.filter(s=>inside(s.created_at));
  const recurring=[...tasks.values()].filter(t=>inside(t.createdAt));
  const backlog=schedules.filter(s=>!s.is_completed&&s.type==='todo'&&s.is_unscheduled);
  const today = dateInZone(now, range.timezone);
  const pastDay = (value: string) => {
    const day = scheduleDateInTimezone(value, range.timezone, true);
    return !!day && day < today;
  };
  const overdue = schedules.filter(s => !s.is_completed && !s.is_unscheduled &&
    (s.all_day ? pastDay(s.start_time) : instant(s.start_time) < now.getTime()));
  const cycleOverdue=projections.filter(p=>p.cycle&&p.cycle.status!=='completed'&&p.cycle.status!=='cancelled'&&(p.cycle.plannedDate||p.cycle.dueDate)<dateInZone(now,p.task.timezone));
  const aging=backlog.filter(s=>now.getTime()-instant(s.created_at)>=7*86400000);
  const openSchedules = schedules.filter(s => !s.is_completed);
  const openCycles = projections.filter(p => p.current && p.task.enabled && p.cycle && ['pending', 'expired'].includes(p.cycle.status));
  const intervals=[...valid.values()].flatMap(c=>{const s=c.sourceType==='schedule'?schedules.find(s=>s.id===c.sourceId):null;const at=s?instant(s.created_at):NaN,done=instant(c.completedAt);return Number.isFinite(at)&&done>=at?[(done-at)/3600000]:[];});
  const heatmap=Array.from({length:7},()=>Array<number>(24).fill(0));
  const activityTimes=[...created.map(s=>s.created_at),...recurring.map(t=>t.createdAt),...[...valid.values()].map(c=>c.sourceType==='reminder'?c.createdAt:c.completedAt).filter(inside),...notes.filter(n=>inside(n.created_at)).map(n=>n.created_at),...messages.filter(m=>inside(m.created_at)).map(m=>m.created_at)];
  for(const value of activityTimes){const at=new Date(instant(value));if(!Number.isFinite(at.getTime()))continue;const day=dateInZone(at,range.timezone);const weekday=(new Date(`${day}T12:00:00Z`).getUTCDay()+6)%7;const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:range.timezone,hour:'2-digit',hourCycle:'h23'}).format(at));heatmap[weekday][hour]++;}
  const since=queryOne<{value:string}>('SELECT value FROM orbit_metrics_meta WHERE key=?',['activity_tracking_since'])?.value||now.toISOString();
  const coverage=end<=Date.parse(since)?'none':start<Date.parse(since)?'partial':'complete';
  const collaboration=events.filter(e=>e.kind==='ai_confirmed');
  const optimized=events.filter(e=>e.kind==='note_optimized');
  const rescheduled=events.filter(e=>e.kind==='task_rescheduled'&&(taskType==='all'||schedules.some(s=>s.id===e.source_id)||(taskType==='reminder'&&e.data.type==='reminder')));
  const steps=queryAll<any>("SELECT s.request_id,s.label,s.at,r.conversation_id FROM orbit_request_steps s JOIN orbit_requests r ON r.id=s.request_id AND r.user_id=s.user_id WHERE s.user_id=? AND s.state='completed' AND s.result_count>0 AND s.at>=? AND s.at<?",[userId,range.startAt,range.endAt]);
  const assisted=queryAll<any>("SELECT schedule_id,instance_id,handled_at FROM orbit_proactive_events WHERE user_id=? AND handled_action='complete' AND handled_at>=? AND handled_at<?",[userId,range.startAt,range.endAt]).filter(e=>[...valid.values()].some(c=>c.instanceId?c.instanceId===e.instance_id:c.sourceId===e.schedule_id));
  const categories=[...new Set(created.map(s=>s.category))].map(id=>({id,count:created.filter(s=>s.category===id).length}));
  const scheduleDetail=(s:typeof schedules[number])=>({id:s.id,title:s.title,date:s.created_at,href:orbitObjectPath({type:'schedule',id:s.id,date:s.start_time.slice(0,10)})});
  const taskDetail=(t:typeof projections[number]['task'])=>({id:t.id,title:t.name,date:t.createdAt,href:orbitObjectPath({type:'reminder',id:t.id})});
  const noteDetail=(id:string,date:string)=>({id,title:'查看记事',date,href:orbitObjectPath({type:'note',id})});
  const completedDetails=[...valid.values()].map(c=>{const s=schedules.find(s=>s.id===c.sourceId),t=tasks.get(c.sourceId);return {id:c.id,title:s?.title||t?.name||'已删除的事项',date:c.completedAt,href:s?orbitObjectPath({type:'schedule',id:s.id,date:s.start_time.slice(0,10)}):t?orbitObjectPath({type:'reminder',id:t.id,instanceId:c.instanceId||undefined}):null};});
  const metricDetails:Record<string,Array<{id:string;title:string;date:string;href:string|null}>>={created:[...created.map(scheduleDetail),...recurring.map(taskDetail)],completed:completedDetails,backlog:backlog.map(scheduleDetail),overdue:[...overdue.map(scheduleDetail),...cycleOverdue.map(p=>({...taskDetail(p.task),id:p.cycle!.id,href:orbitObjectPath({type:'reminder',id:p.task.id,instanceId:p.cycle!.id})}))],aging:aging.map(scheduleDetail),rescheduled:rescheduled.map(e=>({...(schedules.find(s=>s.id===e.source_id)?scheduleDetail(schedules.find(s=>s.id===e.source_id)!):tasks.has(e.source_id)?{title:tasks.get(e.source_id)!.name,href:orbitObjectPath({type:'reminder',id:e.source_id,instanceId:e.data.instanceId})}:{title:'已移除的事项',href:null}),id:e.id,date:e.occurred_at})),notes:notes.filter(n=>inside(n.created_at)).map(n=>noteDetail(n.id,n.created_at)),optimized:optimized.map(e=>noteDetail(e.source_id,e.occurred_at)),ai:collaboration.flatMap(e=>['created','updated','recurring'].flatMap(kind=>(Array.isArray(e.data[kind])?e.data[kind]:[]).map((id:string)=>{const item=schedules.find(s=>s.id===id),task=tasks.get(id);return {id:e.id+':'+kind+':'+id,title:(kind==='updated'?'修改':'创建')+' · '+(item?.title||task?.name||'已移除的事项'),date:e.occurred_at,href:item?scheduleDetail(item).href:task?taskDetail(task).href:null};}))),tools:steps.map((s,i)=>({id:`${s.request_id}:${i}`,title:s.label,date:s.at,href:orbitObjectPath({type:'conversation',id:s.conversation_id})})),assisted:assisted.map(e=>{const s=schedules.find(s=>s.id===e.schedule_id);return {id:e.schedule_id,title:s?.title||'查看周期事项',date:e.handled_at,href:s?orbitObjectPath({type:'schedule',id:s.id,date:s.start_time.slice(0,10)}):null};}),reads:[],citations:[]};
  for(const kind of ['read','citation'])for(const e of knowledge.filter(e=>e.kind===kind)){const k=queryOne<any>('SELECT title FROM library_entries WHERE user_id=? AND id=?',[userId,e.entry_id]);metricDetails[kind==='read'?'reads':'citations'].push({id:`${e.entry_id}:${e.created_at}`,title:k?.title||'已移除的知识条目',date:e.created_at,href:k?orbitObjectPath({type:'library',id:e.entry_id}):null});}
  metricDetails.knowledge=queryAll<any>('SELECT id,title,created_at FROM library_entries WHERE user_id=?',[userId]).filter(k=>inside(k.created_at)).map(k=>({id:k.id,title:k.title,date:k.created_at,href:orbitObjectPath({type:'library',id:k.id})}));
  const creationEvents=queryAll<any>("SELECT source_id,metadata FROM orbit_activity_events WHERE user_id=? AND kind='task_created'",[userId]);
  const sources=['manual','ai','import','unknown'].map(id=>{const rows=metricDetails.created.filter(d=>{const e=creationEvents.find(e=>e.source_id===d.id);const origin=e?JSON.parse(e.metadata).origin:'unknown';return origin===id;});metricDetails['source:'+id]=rows;return {id,count:rows.length};});
  for(const c of categories)metricDetails['category:'+c.id]=created.filter(s=>s.category===c.id).map(scheduleDetail);
  metricDetails.intervals=completedDetails.filter(d=>{const c=[...valid.values()].find(c=>c.id===d.id);const item=c?.sourceType==='schedule'?schedules.find(s=>s.id===c.sourceId):null;return item&&Number.isFinite(instant(item.created_at))&&instant(d.date)>=instant(item.created_at);});
  const daily=[...new Set([...activityTimes.map(v=>dateInZone(new Date(instant(v)),range.timezone)),...completedDetails.map(d=>dateInZone(new Date(instant(d.date)),range.timezone)),...rescheduled.map(e=>dateInZone(new Date(e.occurred_at),range.timezone))])].sort().map(date=>({date,created:metricDetails.created.filter(d=>dateInZone(new Date(instant(d.date)),range.timezone)===date).length,completed:completedDetails.filter(d=>dateInZone(new Date(instant(d.date)),range.timezone)===date).length,rescheduled:rescheduled.filter(e=>dateInZone(new Date(e.occurred_at),range.timezone)===date).length,notes:metricDetails.notes.filter(d=>dateInZone(new Date(instant(d.date)),range.timezone)===date).length}));
  const weeklyOverdue = openSchedules.filter(s => !s.is_unscheduled && (s.all_day
    ? pastDay(s.start_time)
    : instant(s.type === 'event' ? s.end_time || s.start_time : s.start_time) < now.getTime()))
    .map(s => ({ ...scheduleDetail(s), date: s.type === 'event' && !s.all_day ? s.end_time || s.start_time : s.start_time, allDay: s.all_day }));
  const upcomingSchedules = openSchedules.filter(s => {
    if (s.is_unscheduled) return false;
    if (s.all_day && naturalEnd) {
      const day = scheduleDateInTimezone(s.start_time, range.timezone, true);
      return day > naturalEnd && day < nextDay;
    }
    const at = instant(s.start_time, s.all_day);
    return at >= end && at < nextEnd;
  });
  const weeklyUpcoming = upcomingSchedules.map(s => ({ ...scheduleDetail(s), date: s.start_time, allDay: s.all_day }));
  for (const { task, cycle } of openCycles) {
    if (!cycle) continue;
    const dueDay = cycle.plannedDate || cycle.dueDate;
    const dueAt = parseScheduleStart(dueDay + 'T' + task.config.reminderTime, task.timezone);
    const item = { ...taskDetail(task), id: cycle.id, allDay: false,
      href: orbitObjectPath({ type: 'reminder', id: task.id, instanceId: cycle.id }) };
    if (dueDay < dateInZone(now, task.timezone)) weeklyOverdue.push({ ...item, date: dueAt?.toISOString() ?? dueDay });
    if (dueAt && dueAt.getTime() >= end && dueAt.getTime() < nextEnd) weeklyUpcoming.push({ ...item, date: dueAt.toISOString() });
  }
  const weekly = {
    open: openSchedules.length + openCycles.length,
    overdue: weeklyOverdue.length,
    overdueDetails: weeklyOverdue.sort((a, b) => instant(a.date, a.allDay) - instant(b.date, b.allDay)).slice(0, 8),
    upcomingDetails: weeklyUpcoming.sort((a, b) => instant(a.date, a.allDay) - instant(b.date, b.allDay)).slice(0, 8),
  };
  // Preserve the legacy upcoming list shape while ordering by the same
  // instants used for inclusion. Weekly details have a separate contract.
  const upcoming = [
    ...upcomingSchedules.map(s => ({
      at: instant(s.start_time, s.all_day), detail: { ...scheduleDetail(s), date: s.start_time },
    })),
    ...projections.flatMap(({ task, cycle }) => {
      if (!task.enabled || !cycle || ['completed', 'cancelled'].includes(cycle.status)) return [];
      const date = cycle.dueDate + 'T' + task.config.reminderTime;
      const at = parseScheduleStart(date, task.timezone)?.getTime() ?? NaN;
      if (!(at >= end && at < nextEnd)) return [];
      const href = orbitObjectPath({ type: 'reminder', id: task.id, instanceId: cycle.id });
      return [{ at, detail: { ...taskDetail(task), id: cycle.id, date, href } }];
    }),
  ].sort((a, b) => a.at - b.at).map(entry => entry.detail);
  return {range,weekly,coverage:{since,mode:coverage},created:created.length+recurring.length,actualCompleted:valid.size,backlog:backlog.length,overdue:metricDetails.overdue.length,aging:aging.length,averageCompletionHours:intervals.length?Math.round(intervals.reduce((a,b)=>a+b,0)/intervals.length*10)/10:null,completionSamples:intervals.length,rescheduled:coverage==='none'?null:rescheduled.length,notesAdded:metricDetails.notes.length,notesOptimized:coverage==='none'?null:optimized.length,aiConfirmed:coverage==='none'?null:metricDetails.ai.length,aiAcceptedPlans:coverage==='none'?null:collaboration.length,reminderCompleted:assisted.length,toolUses:steps.length,heatmap,categories,sources,daily,metricDetails,upcoming};
}
