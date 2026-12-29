import { reportRangeIssue, reportTimestamp } from '../utils/report-range';
import { isDisplayTimezone } from '../utils/display-timezone';
import { dateKeyDay, isValidDateKey, shiftedDateKey } from '../utils/date-key';
import { dateInZone } from '../utils/schedule-time';
import { DEFAULT_STATISTICS_FILTERS, parseStatisticsFilters, type StatisticsFilters } from '../utils/statistics-filters';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { readStatisticsFilters, sameFilters } from './statistics-settings';

export interface Detail { id: string; title: string; date: string; href: string | null }
interface Counts { id: string; count: number }
export interface Statistics {
  filters?: StatisticsFilters;
  window: { period?: string; anchor?: string; start: string; end: string; startAt: string; endAt: string; timezone: string; asOf: string };
  trackingSince: string;
  historyTracked: boolean;
  tasks: { total: number; completed: number; pending: number; rate: number | null; unknownCompletedAt: number };
  reports: { total: number; candidates: number };
  knowledge: { active: number; added: number; reads: number; citations: number };
  details: Array<Detail & { completed: boolean }>;
  knowledgeDetails: Detail[];
  reportDetails: Array<{ id: string; reportDate: string; source: string }>;
  activity: {
    created: number; actualCompleted: number; backlog: number; overdue: number; aging: number;
    averageCompletionHours: number | null; completionSamples: number; rescheduled: number | null;
    notesAdded: number; notesOptimized: number | null; aiConfirmed: number | null;
    reminderCompleted: number; toolUses: number; heatmap: number[][]; sources?: Counts[]; categories: Counts[];
    daily: Array<{ date: string; created: number; completed: number; notes: number; rescheduled: number }>;
    coverage: { since: string; mode: string };
    metricDetails: Record<string, Detail[]>;
    upcoming: Detail[];
  };
}

export interface Report {
  id: string;
  rangeStart: string;
  rangeEnd: string;
  snapshotHash: string;
  snapshot: Statistics;
  insights: Array<{ text: string; metrics: string[]; objects: string[] }>;
  insightError: string | null;
  deliveries?: Array<{ id: string; channel: string; status: string; lastError: string | null }>;
}

const invalid = () => new JsonRequestError('活动报告内容不完整或与所选范围不符，请重新读取。', 200);
const isText = (v: unknown): v is string => typeof v === 'string';
const nonempty = (v: unknown): v is string => isText(v) && !!v.trim();
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
const key = (v: unknown): v is string => isText(v) && isValidDateKey(v);
const instant = (v: unknown): v is string =>
  isText(v) && !!reportTimestamp(v);
const rows = (list: unknown, valid: (row: Record<string, unknown>) => boolean) =>
  Array.isArray(list) && list.every(item => isRecord(item) && valid(item));
const detail = (row: Record<string, unknown>) => isText(row.id) && isText(row.title)
  && isText(row.date) && (row.href == null || isText(row.href));
const group = (row: Record<string, unknown>) => isText(row.id) && count(row.count);
const strings = (list: unknown) => Array.isArray(list) && list.every(isText);

// Old saved reports can predate filters and source grouping. New live
// queries must echo the selected filters. Missing metrics must not read as 0.
function statistics(value: unknown, filters?: StatisticsFilters): Statistics {
  if (!isRecord(value)) throw invalid();
  const { window: w, tasks, reports, knowledge, activity: a } = value;
  if (!isRecord(w) || !key(w.start) || !key(w.end) || w.start > w.end
    || Date.parse(w.end) - Date.parse(w.start) > 368 * 86400000
    || !instant(w.startAt) || !instant(w.endAt) || Date.parse(w.startAt) >= Date.parse(w.endAt)
    || !isDisplayTimezone(w.timezone) || !instant(w.asOf)) throw invalid();
  if (filters || 'filters' in value) {
    const echoed = parseStatisticsFilters(value.filters);
    if (filters && !sameFilters(filters, echoed)) throw invalid();
  }
  if (!isText(value.trackingSince) || typeof value.historyTracked !== 'boolean'
    || !isRecord(tasks) || !isRecord(reports) || !isRecord(knowledge)
    || ![tasks.total, tasks.completed, tasks.pending, tasks.unknownCompletedAt, reports.total, reports.candidates,
      knowledge.active, knowledge.added, knowledge.reads, knowledge.citations].every(count)
    || (tasks.rate !== null && (!count(tasks.rate) || Number(tasks.rate) > 100))
    || !rows(value.details, d => detail(d) && typeof d.completed === 'boolean')
    || !rows(value.knowledgeDetails, detail)
    || !rows(value.reportDetails, r => isText(r.id) && isText(r.reportDate) && isText(r.source))) throw invalid();
  if (!isRecord(a) || !isRecord(a.coverage) || !isText(a.coverage.since) || !isText(a.coverage.mode)
    || ![a.created, a.actualCompleted, a.backlog, a.overdue, a.aging, a.completionSamples,
      a.notesAdded, a.reminderCompleted, a.toolUses].every(count)
    || ![a.rescheduled, a.notesOptimized, a.aiConfirmed].every(v => v === null || count(v))
    || (a.averageCompletionHours !== null && !Number.isFinite(a.averageCompletionHours))
    || !Array.isArray(a.heatmap) || a.heatmap.length !== 7
    || !a.heatmap.every(row => Array.isArray(row) && row.length === 24 && row.every(count))
    || !rows(a.categories, group) || (a.sources !== undefined && !rows(a.sources, group))
    || !rows(a.daily, d => key(d.date) && [d.created, d.completed, d.notes, d.rescheduled].every(count))
    || !isRecord(a.metricDetails) || !Object.values(a.metricDetails).every(items => rows(items, detail))
    || !rows(a.upcoming, detail)) throw invalid();
  return value as unknown as Statistics;
}

const reports = '/api/orbit/activity-reports/';
function reportPath(id: string) {
  if (!nonempty(id) || id === '.' || id === '..') throw invalid();
  return reports + encodeURIComponent(id);
}

export function parseActivityReport(value: unknown, id?: string): Report {
  if (!isRecord(value) || !nonempty(value.id) || (id !== undefined && value.id !== id)
    || !nonempty(value.snapshotHash) || !rows(value.insights, row =>
      isText(row.text) && strings(row.metrics) && strings(row.objects))
    || !(value.insightError == null || isText(value.insightError))
    || (value.deliveries !== undefined && !rows(value.deliveries, d => isText(d.id)
      && isText(d.channel) && isText(d.status) && (d.lastError == null || isText(d.lastError))))) throw invalid();
  reportPath(value.id);
  const { window } = statistics(value.snapshot);
  if (window.startAt !== value.rangeStart || window.endAt !== value.rangeEnd) throw invalid();
  return value as unknown as Report;
}

async function get(path: string, fetcher: JsonFetcher, signal: AbortSignal) {
  const { status, data } = await requestJson(path, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '报告加载失败',
  });
  if (!hasFinalJsonStatus(data, status)) throw invalid();
  return data;
}

export async function readReportChange(fetcher: JsonFetcher, id: string, signal: AbortSignal) {
  const data = await get(reportPath(id) + '/current', fetcher, signal);
  if (typeof data.changed !== 'boolean') throw invalid();
  return data.changed;
}

// Half-open intervals need the last included instant. A natural day can
// start after a skipped midnight or be skipped entirely. Check its edges
// using account dates, without assuming a fixed number of hours.
function matchesWindow(w: Statistics['window'], period: string) {
  const { start, end, timezone } = w;
  const day = (at: number) => dateInZone(new Date(at), timezone);
  const left = Date.parse(w.startAt), right = Date.parse(w.endAt);
  if (period === 'custom') return day(left) === start && day(right - 1) === end;
  if (day(left - 1) >= start || day(left) < start || day(right - 1) > end || day(right) <= end) return false;
  if (period === 'week') return dateKeyDay(start)?.getUTCDay() === 1 && shiftedDateKey(start, 6) === end;
  if (period === 'month') return start.endsWith('-01') && start.slice(0, 7) === end.slice(0, 7)
    && (end === '9999-12-31' || shiftedDateKey(end, 1)?.endsWith('-01'));
  return period === 'year' && start.endsWith('-01-01') && end === start.slice(0, 4) + '-12-31';
}

export type Selection = { reportId: string } | { period: string; date: string; from: string; to: string };
export interface ActivityReading { data: Statistics; report?: Report }

export async function readActivity(fetcher: JsonFetcher, selection: Selection, signal: AbortSignal): Promise<ActivityReading> {
  if ('reportId' in selection) {
    const { reportId } = selection;
    const report = parseActivityReport(await get(reportPath(reportId), fetcher, signal), reportId);
    return { data: report.snapshot, report };
  }
  const { period, date, from, to } = selection;
  if (period === 'custom') {
    if (!instant(from) || !instant(to)) throw new Error('请选择有效的开始和结束时间，链接中的时刻需包含时区。');
    const issue = reportRangeIssue(from, to);
    if (issue) throw new Error(issue);
  }
  const filters = await readStatisticsFilters(fetcher, signal);
  const query = new URLSearchParams({ period, ...filters, ...(date ? { date } : {}),
    ...(period === 'custom' ? { from, to } : {}) });
  const data = statistics(await get('/api/orbit/statistics?' + query, fetcher, signal), filters);
  if (period === 'custom' && (data.window.startAt !== from || data.window.endAt !== to)) throw invalid();
  const { window } = data;
  if (window.period !== period || !matchesWindow(window, period)
    || (period !== 'custom' && (!key(window.anchor)
    || (date && window.anchor !== date) || window.start > window.anchor || window.anchor > window.end))) throw invalid();
  return { data };
}

export async function createReport(fetcher: JsonFetcher, selected: Statistics): Promise<Report> {
  const filters = selected.filters ?? DEFAULT_STATISTICS_FILTERS;
  const { startAt: from, endAt: to } = selected.window;
  const { data, status } = await requestJson('/api/orbit/activity-reports', {
    fetcher, method: 'POST', body: { period: 'custom', from, to, ...filters },
    signal: AbortSignal.timeout(30_000), fallback: '报告保存失败。',
  });
  if (!hasFinalJsonStatus(data, status)) throw invalid();
  const report = parseActivityReport(data);
  if (report.rangeStart !== from || report.rangeEnd !== to
    || !matchesWindow(report.snapshot.window, 'custom')
    || !report.snapshot.filters || !sameFilters(filters, report.snapshot.filters)) throw invalid();
  return report;
}

// Home uses the service's current date and requests no saved filters.
export async function readActivityMonth(fetcher: JsonFetcher, signal: AbortSignal): Promise<Statistics> {
  const value = await get('/api/orbit/statistics?period=month', fetcher, signal);
  const data = statistics(value, DEFAULT_STATISTICS_FILTERS);
  const w = data.window;
  const today = dateInZone(new Date(w.asOf), w.timezone);
  if (w.period !== 'month' || w.anchor !== today || w.start > today || w.end < today
    || !matchesWindow(w, 'month')) throw invalid();
  return data;
}
