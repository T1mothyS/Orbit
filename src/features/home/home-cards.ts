import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from '../../services/json-client';
import { isValidDateKey } from '../../utils/date-key';
import type { HomeItem } from '../../utils/home';
import { reportReads, reportVersion } from '../../utils/report-reading';

export type CardItem = HomeItem | (Omit<HomeItem, 'kind' | 'source'> & { kind: 'report'; source: 'report' });

export async function latestReport(userId: string, fetcher: JsonFetcher, signal: AbortSignal): Promise<CardItem | undefined> {
  const { data, status } = await requestJson('/api/daily-reports?limit=1&offset=0&view=received', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '日报读取失败。',
  });
  const invalid = new JsonRequestError('日报列表不完整，请重新读取。', status);
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.reports)) throw invalid;
  if (!data.reports.length) return;
  const report: unknown = data.reports[0];
  if (!isRecord(report) || (report.deliveryStatus !== 'RECEIVED' && report.deliveryStatus !== 'CANDIDATE')) throw invalid;
  if (report.shadow || report.deliveryStatus !== 'RECEIVED') return;
  const { id, headline, contentHash, source, date, deliveryStatus } = report;
  if (typeof id !== 'string' || !id.trim() || typeof date !== 'string' || !isValidDateKey(date)
      || (source !== 'local' && source !== 'cloud') || (headline != null && typeof headline !== 'string')
      || (contentHash !== undefined && typeof contentHash !== 'string')) throw invalid;
  if (report.dotUpdate !== undefined && (typeof report.dotUpdate !== 'number'
      || !Number.isSafeInteger(report.dotUpdate) || report.dotUpdate < 0
      || !contentHash || !/^[a-f0-9]{64}$/.test(contentHash))) throw invalid;
  const version = reportVersion({ id, contentHash, deliveryStatus });
  if (reportReads(userId).includes(version)) return;
  return {
    id: 'report:' + version, kind: 'report', source: 'report',
    title: headline || 'AI 与科技日报', explanation: '未读日报 · ' + date,
    href: '/reports/' + encodeURIComponent(date) + (report.dotUpdate !== undefined && contentHash
      ? '?edition=' + encodeURIComponent(contentHash) : '?source=' + source),
  };
}

export function projectKey(item: CardItem) {
  if (item.source === 'report') return 'report';
  if (item.checkin) return 'checkin:' + item.checkin.projectId;
  if (item.source === 'reminder') {
    const task = new URL(item.href, window.location.origin).searchParams.get('task');
    if (task) return 'reminder:' + task;
  }
  return item.id;
}

export const hiddenKey = (userId: string) => 'orbit:hidden-home-cards:' + userId;

export function hiddenCards(userId: string) {
  try {
    const data = JSON.parse(localStorage.getItem(hiddenKey(userId)) || '[]');
    if (Array.isArray(data)) return data.filter((id): id is string => typeof id === 'string');
  } catch { /* Use the current page when storage is unavailable. */ }
  return [];
}
