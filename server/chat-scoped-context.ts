import { type ChatContextScope } from '../src/utils/chat-context.js';
import { addDateDays, dateInZone, resolveQueryDates } from './orbit-time.js';
import { getDailyReportView, listDailyReportViews } from './daily-report-service.js';
import { listNoteItems } from './db.js';
import { readReminderProjectionSources } from './reminder-store.js';
import { checkinTimezone, readCheckinRange } from './checkin-store.js';

export function readChatSourceContext(userId: string, scopes: ReadonlySet<ChatContextScope>, text: string, today: string, now = new Date()) {
  const context: Record<string, unknown> = {};
  if (scopes.has('reminder')) {
    context.周期提醒 = readReminderProjectionSources(userId, true)
      .filter(({ task, cycle }) => task.enabled && cycle)
      .sort((a, b) => a.cycle!.dueDate.localeCompare(b.cycle!.dueDate))
      .slice(0, 10).map(({ task, cycle }) => ({
        name: task.name.slice(0, 100), due: cycle!.dueDate, planned: cycle!.plannedDate, status: cycle!.status,
      }));
  }
  if (scopes.has('note')) {
    context.记事 = listNoteItems(userId).filter(note => !note.completed).slice(0, 8)
      .map(note => ({ id: note.id, text: note.content.slice(0, 240) }));
  }
  if (scopes.has('report')) {
    let dates: string[];
    try { dates = resolveQueryDates(text, today).slice(0, 3); }
    catch { dates = [today]; }
    const latest = listDailyReportViews(userId, 3);
    const reports = new Map([...dates.flatMap(date => getDailyReportView(userId, date) ?? []), ...latest]
      .map(report => [report.date, report]));
    context.日报 = [...reports.values()].slice(0, 3)
      .map(report => ({ date: report.date, title: report.headline?.slice(0, 120), excerpt: report.excerpt?.slice(0, 420) }));
  }
  if (scopes.has('checkin')) {
    const current = dateInZone(now, checkinTimezone(userId));
    const first = addDateDays(current, -6);
    const view = readCheckinRange(userId, first, current, now);
    context.打卡 = {
      from: first, to: current,
      todayPlans: view.instances.filter(item => item.day === current).slice(0, 32).map(item => ({
        name: item.config.name, state: item.state, outcome: item.record?.outcome,
      })),
      plansStarted: view.instances.filter(item => item.state !== 'upcoming').length,
      plansCompleted: view.instances.filter(item => item.record?.outcome === 'completed').length,
      records: view.records.slice(-16).map(record => {
        const config = view.definitions.get(record.revisionId ?? '');
        return {
          day: record.day, name: config?.name, outcome: record.outcome, plan: !!record.instanceId,
          value: record.numberValue, unit: record.numberValue === null ? undefined : config?.unit,
          options: record.choices.slice(0, 6),
        };
      }),
    };
  }
  return context;
}
