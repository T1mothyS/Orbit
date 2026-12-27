import type { HomeItem } from '../../utils/home';
import { reportReads, reportVersion } from '../../utils/report-reading';

export type CardItem = HomeItem | (Omit<HomeItem, 'kind' | 'source'> & { kind: 'report'; source: 'report' });

export async function latestReport(userId: string, headers: Record<string, string>, signal: AbortSignal): Promise<CardItem | undefined> {
  const response = await fetch('/api/daily-reports?limit=1&offset=0&view=received', { headers, signal });
  if (!response.ok) throw new Error('日报读取失败');
  const { reports } = await response.json();
  const report = reports?.[0];
  if (!report?.id || report.shadow || report.deliveryStatus !== 'RECEIVED' ||
      !['local', 'cloud'].includes(report.source) || reportReads(userId).includes(reportVersion(report))) return;
  return {
    id: 'report:' + reportVersion(report), kind: 'report', source: 'report',
    title: report.headline || 'AI 与科技日报', explanation: '未读日报 · ' + report.date,
    href: '/reports/' + encodeURIComponent(report.date) + (report.dotUpdate !== undefined && report.contentHash
      ? '?edition=' + encodeURIComponent(report.contentHash) : '?source=' + report.source),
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
