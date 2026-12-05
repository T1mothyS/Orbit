import {
  isPerfectCheckinDay, type CheckinConfig, type CheckinDayStats, type CheckinEntry,
  type CheckinMonth, type CheckinRecord,
} from '../src/utils/checkin.js';
import { CheckinError, checkinTimezone, listCheckinProjects, readCheckinRange } from './checkin-store.js';
import { isValidDateKey } from './date-key.js';
import { addDateDays, dateInZone } from './orbit-time.js';

function emptyDay(day: string): CheckinDayStats {
  return { day, scheduled: 0, planned: 0, completed: 0, missed: 0, incomplete: 0, offTarget: 0, adHoc: 0 };
}

function getDay(days: Map<string, CheckinDayStats>, day: string) {
  let value = days.get(day);
  if (!value) { value = emptyDay(day); days.set(day, value); }
  return value;
}

function addPlan(days: Map<string, CheckinDayStats>, item: CheckinEntry) {
  const day = getDay(days, item.day);
  day.scheduled++;
  if (item.state === 'upcoming') return;
  day.planned++;
  if (item.record) day[item.record.outcome]++;
  else if (item.state === 'missed') day.missed++;
}

function totals(days: CheckinDayStats[]) {
  return days.reduce((acc, day) => {
    acc.completed += day.completed;
    acc.planned += day.planned;
    acc.perfectDays += Number(isPerfectCheckinDay(day));
    acc.adHoc += day.adHoc;
    return acc;
  }, { completed: 0, planned: 0, perfectDays: 0, adHoc: 0 });
}

function streak(days: Map<string, CheckinDayStats>, today: string) {
  let currentStreak = 0, longestStreak = 0, pending = false;
  for (const key of [...days.keys()].sort()) {
    if (key > today) break;
    const day = days.get(key)!;
    if (!day.scheduled) continue;
    if (isPerfectCheckinDay(day)) {
      currentStreak = pending ? 1 : currentStreak + 1;
      longestStreak = Math.max(currentStreak, longestStreak);
      pending = false;
    } else if (day.missed || day.incomplete || day.offTarget) {
      currentStreak = 0;
      pending = false;
    } else {
      // An open day at the end holds the previous streak without extending it.
      pending = true;
    }
  }
  return { currentStreak, longestStreak };
}

function numericTrend(records: CheckinRecord[], definitions: Map<string, CheckinConfig>) {
  const numbers = records.filter(record => record.outcome === 'completed' && record.numberValue !== null);
  const last = numbers.at(-1);
  if (!last) return undefined;
  const unit = definitions.get(last.revisionId ?? '')?.unit ?? '';
  const points = new Map<string, number>();
  for (const record of numbers) {
    if (definitions.get(record.revisionId ?? '')?.unit === unit) points.set(record.day, record.numberValue!);
  }
  return { unit, points: [...points].sort(([left], [right]) => left.localeCompare(right)).map(([day, value]) => ({ day, value })) };
}

function optionCounts(records: CheckinRecord[]) {
  const counts = new Map<string, number>();
  const selected = records.filter(record => record.outcome === 'completed' && record.choices.length > 0);
  if (!selected.length) return undefined;
  for (const record of selected) for (const label of record.choices) counts.set(label, (counts.get(label) ?? 0) + 1);
  const options = [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'));
  return { records: selected.length, options };
}

export function readCheckinMonth(userId: string, month?: string, projectId?: string, now = new Date()): CheckinMonth {
  const today = dateInZone(now, checkinTimezone(userId)), currentMonth = today.slice(0, 7);
  const selected = month ?? currentMonth, first = selected + '-01';
  if (!isValidDateKey(first) || selected > currentMonth) throw new CheckinError('请选择有效的月份');
  const projects = listCheckinProjects(userId).filter(project => !projectId || project.projectId === projectId);
  if (projectId && projects.length === 0) throw new CheckinError('找不到这个打卡项目', 404);

  const next = addDateDays(first, 32).slice(0, 7) + '-01';
  const last = addDateDays(next, -1);
  const calendar: string[] = [];
  for (let day = first; day <= last; day = addDateDays(day, 1)) calendar.push(day);
  const { instances, records, definitions } = readCheckinRange(userId, '0001-01-01', last > today ? last : today, now, projectId);
  const all = new Map<string, CheckinDayStats>();
  const group = new Map(projects.map(project => [project.projectId, new Map<string, CheckinDayStats>()]));
  for (const item of instances) {
    addPlan(all, item);
    addPlan(group.get(item.projectId)!, item);
  }
  const instant = now.toISOString();
  const monthRecords = new Map<string, CheckinRecord[]>();
  for (const record of records) {
    if (record.day < first || record.day > last || record.actualAt > instant) continue;
    if (record.projectId) {
      if (!monthRecords.has(record.projectId)) monthRecords.set(record.projectId, []);
      monthRecords.get(record.projectId)!.push(record);
    }
    if (record.instanceId) continue;
    getDay(all, record.day).adHoc++;
    if (record.projectId) getDay(group.get(record.projectId)!, record.day).adHoc++;
  }

  const days = calendar.map(day => all.get(day) ?? emptyDay(day));
  const overall = totals(days);
  const tracks = projects.flatMap(project => {
    const groupDays = group.get(project.projectId)!;
    const days = calendar.map(day => groupDays.get(day) ?? emptyDay(day));
    if (!projectId && !days.some(day => day.scheduled || day.adHoc)) return [];
    const { planned, completed } = totals(days);
    return [{
      projectId: project.projectId, name: project.config.name, days, planned, completed,
      ...streak(groupDays, today), trend: numericTrend(monthRecords.get(project.projectId) ?? [], definitions),
    }];
  });
  return {
    month: selected, currentMonth, days, ...overall, ...streak(all, today), totalRecords: overall.completed + overall.adHoc, tracks,
    choices: projectId ? optionCounts(monthRecords.get(projectId) ?? []) : undefined,
  };
}
