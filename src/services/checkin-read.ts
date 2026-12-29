import { isPerfectCheckinDay, type CheckinConfig, type CheckinDay, type CheckinDayStats, type CheckinEntry, type CheckinMonth, type CheckinProject, type CheckinTrack } from '../utils/checkin';
import { dateKeyDay, isValidDateKey, shiftedDateKey } from '../utils/date-key';
import { isDisplayTimezone } from '../utils/display-timezone';
import { dateInZone } from '../utils/schedule-time';
import { matchesCheckinRecord, validCheckin, validCheckinFields, validCheckinRecord, validCheckinTimestamp } from './checkin-slots';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

const id = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const dayKey = (value: unknown): value is string => id(value) && isValidDateKey(value);

function validConfig(row: unknown): row is CheckinConfig {
  return isRecord(row) && validCheckinFields(row)
    && id(row.icon) && ['check', 'meal', 'measure', 'care', 'medicine'].includes(row.icon)
    && id(row.status) && ['active', 'paused', 'archived'].includes(row.status)
    && Array.isArray(row.times) && row.times.length > 0 && new Set(row.times).size === row.times.length
    && row.times.every(clock => id(clock) && /^([01]\d|2[0-3]):[0-5]\d$/.test(clock))
    && Array.isArray(row.weekdays) && row.weekdays.length > 0 && new Set(row.weekdays).size === row.weekdays.length
    && row.weekdays.every(day => Number.isInteger(day) && day >= 0 && day < 7)
    && Number.isFinite(row.windowMinutes);
}

export function validProject(row: unknown): row is CheckinProject {
  return isRecord(row) && id(row.id) && id(row.projectId) && validConfig(row.config)
    && isDisplayTimezone(row.timezone) && validCheckinTimestamp(row.effectiveAt) && validCheckinTimestamp(row.createdAt);
}

function slotOnPage(value: unknown, day: string, today: string, timezone: string): value is CheckinEntry {
  if (!validCheckin(value)) return false;
  if (value.state === 'recorded' ? !matchesCheckinRecord(value.record, value) : value.record != null) return false;
  if (value.day === day) return true;
  // Today's reading also contains overlapping windows on the adjacent dates.
  return day === today && (value.state === 'open' || value.state === 'recorded')
    && (value.day === shiftedDateKey(day, -1) || value.day === shiftedDateKey(day, 1))
    && dateInZone(new Date(value.opensAt), timezone) <= today
    && dateInZone(new Date(Date.parse(value.endsAt) - 1), timezone) >= today;
}

function validDay(row: Record<string, unknown>, expected: string): row is Record<string, unknown> & CheckinDay {
  const { day, today, oldest, instances, adHoc, timezone } = row;
  return dayKey(today) && dayKey(day) && day === (expected || today) && day <= today
    && dayKey(oldest) && oldest <= today && isDisplayTimezone(timezone)
    && Array.isArray(instances) && instances.every(item => slotOnPage(item, day, today, timezone))
    && new Set(instances.map(item => item.instanceId)).size === instances.length
    && Array.isArray(adHoc) && adHoc.every(item => isRecord(item) && validConfig(item.config)
      && validCheckinRecord(item.record) && item.record.day === day && item.record.instanceId === null
      && item.record.plannedAt === null && (item.record.projectId === null || id(item.record.projectId))
      && (item.record.revisionId === null || (id(item.record.projectId) && id(item.record.revisionId))))
    && new Set(adHoc.map(item => item.record.id)).size === adHoc.length;
}

function read(fetcher: JsonFetcher, signal: AbortSignal, path: string) {
  return requestJson('/api/checkin/' + path, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '暂时无法读取打卡。',
  });
}

export async function readCheckinDay(fetcher: JsonFetcher, signal: AbortSignal, date: string): Promise<CheckinDay> {
  const { data, status } = await read(fetcher, signal, 'day' + (date ? '?date=' + encodeURIComponent(date) : ''));
  if (!hasFinalJsonStatus(data, status) || !validDay(data, date)) {
    throw new JsonRequestError('打卡日期或记录不完整，请重试。', status);
  }
  return data;
}

export async function readCheckinProjects(fetcher: JsonFetcher, signal: AbortSignal): Promise<CheckinProject[]> {
  const { data, status } = await read(fetcher, signal, 'projects');
  const { projects } = data;
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(projects) || !projects.every(validProject)
    || new Set(projects.map(project => project.projectId)).size !== projects.length) {
    throw new JsonRequestError('打卡项目不完整，请重试。', status);
  }
  return projects;
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function validStats(value: unknown, month: string, size: number): value is Record<string, unknown> & {
  days: CheckinDayStats[]; planned: number; completed: number;
} {
  if (!isRecord(value) || !count(value.currentStreak) || !count(value.longestStreak)
    || value.longestStreak < value.currentStreak || !Array.isArray(value.days) || value.days.length !== size) return false;
  let planned = 0, completed = 0;
  for (const [i, row] of value.days.entries()) {
    if (!isRecord(row) || row.day !== month + '-' + String(i + 1).padStart(2, '0')
      || !count(row.scheduled) || !count(row.planned) || !count(row.completed) || !count(row.missed)
      || !count(row.incomplete) || !count(row.offTarget) || !count(row.adHoc) || row.planned > row.scheduled
      || row.completed + row.missed + row.incomplete + row.offTarget > row.planned) return false;
    planned += row.planned;
    completed += row.completed;
  }
  return value.planned === planned && value.completed === completed;
}

function validTrack(value: unknown, month: string, size: number): value is CheckinTrack {
  if (!validStats(value, month, size) || !id(value.projectId) || !id(value.name)) return false;
  const { trend } = value;
  if (trend === undefined) return true;
  if (!isRecord(trend) || typeof trend.unit !== 'string' || !Array.isArray(trend.points) || trend.points.length > size) return false;
  let previous = '';
  for (const point of trend.points) {
    if (!isRecord(point) || !dayKey(point.day) || !point.day.startsWith(month + '-')
      || point.day <= previous || !Number.isFinite(point.value)) return false;
    const row = value.days[Number(point.day.slice(8)) - 1];
    if (!row || (!row.completed && !row.adHoc)) return false;
    previous = point.day;
  }
  return true;
}

function sameDailyCounts(days: CheckinDayStats[], tracks: CheckinTrack[], filtered: boolean) {
  const planFields = ['scheduled', 'planned', 'completed', 'missed', 'incomplete', 'offTarget'] as const;
  return days.every((row, i) => {
    // Free notes belong to the overall chart only. Planned entries always
    // belong to a project, even when it has since been archived.
    const notes = tracks.reduce((total, track) => total + track.days[i].adHoc, 0);
    return (filtered ? notes === row.adHoc : notes <= row.adHoc)
      && planFields.every(field => tracks.reduce((total, track) => total + track.days[i][field], 0) === row[field]);
  });
}

function validMonth(data: Record<string, unknown>, requested: string, projectId: string): data is Record<string, unknown> & CheckinMonth {
  const { month, currentMonth, tracks, choices } = data;
  if (!id(currentMonth) || !dayKey(currentMonth + '-01') || !id(month) || month !== (requested || currentMonth)
    || month > currentMonth || month < '0001-01') return false;
  const last = dateKeyDay(month + '-01');
  if (!last) return false;
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const size = last.getUTCDate();
  if (!validStats(data, month, size) || data.perfectDays !== data.days.filter(isPerfectCheckinDay).length
    || data.adHoc !== data.days.reduce((total, row) => total + row.adHoc, 0)
    || data.totalRecords !== data.completed + data.adHoc
    || !Array.isArray(tracks) || !tracks.every(row => validTrack(row, month, size))
    || new Set(tracks.map(row => row.projectId)).size !== tracks.length) return false;
  // Only the selected track is included even when empty. Its streak uses
  // exactly the same history as the filtered overview, beyond this month.
  if (projectId) {
    if (tracks.length !== 1 || tracks[0].projectId !== projectId || tracks[0].currentStreak !== data.currentStreak
      || tracks[0].longestStreak !== data.longestStreak) return false;
  } else if (tracks.some(track => !track.days.some(day => day.scheduled || day.adHoc))) return false;
  if (!sameDailyCounts(data.days, tracks, !!projectId)) return false;
  if (choices === undefined) return true;
  if (!projectId || !isRecord(choices) || !count(choices.records) || !Array.isArray(choices.options)) return false;
  const records = choices.records;
  return records > 0 && records <= data.totalRecords && choices.options.length > 0 && choices.options.every(option => isRecord(option)
    && id(option.label) && count(option.count) && option.count > 0 && option.count <= records)
    && choices.options.reduce((total, option) => total + option.count, 0) >= records
    && new Set(choices.options.map(option => option.label)).size === choices.options.length;
}

export async function readCheckinMonth(fetcher: JsonFetcher, signal: AbortSignal, month: string, projectId: string): Promise<CheckinMonth> {
  const query = new URLSearchParams();
  if (month) query.set('month', month);
  if (projectId) query.set('projectId', projectId);
  const { data, status } = await read(fetcher, signal, 'month?' + query);
  if (!hasFinalJsonStatus(data, status) || !validMonth(data, month, projectId)) {
    throw new JsonRequestError('打卡统计与所选月份或项目不符，或内容不完整，请重试。', status);
  }
  return data;
}
