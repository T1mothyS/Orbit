import { hasScheduleOffset, parseScheduleDate } from '../utils/schedule-time';
import { parseStatisticsFilters, type StatisticsFilters } from '../utils/statistics-filters';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

const preferences = '/api/orbit/preferences';
const invalid = (status: number) => new JsonRequestError('统计偏好返回内容不完整，请重新读取。', status);

export function sameFilters(a: StatisticsFilters, b: StatisticsFilters) {
  return a.taskType === b.taskType && a.reportSource === b.reportSource;
}

export async function readStatisticsFilters(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson(preferences, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '统计偏好读取失败',
  });
  if (!hasFinalJsonStatus(data, status)) throw invalid(status);
  // Older accounts also receive explicit defaults from getStatisticsFilters on the server.
  return parseStatisticsFilters(data.statisticsFilters);
}

export async function saveStatisticsFilters(fetcher: JsonFetcher, values: StatisticsFilters, signal?: AbortSignal) {
  const statisticsFilters = parseStatisticsFilters(values);
  try {
    const timeout = AbortSignal.timeout(30_000);
    const { data, status } = await requestJson(preferences, {
      fetcher, method: 'PATCH', body: { statisticsFilters },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, fallback: '统计偏好保存失败',
    });
    if (!hasFinalJsonStatus(data, status)) throw invalid(status);
    // The current route acknowledges the transaction. Also accept an exact echo.
    if ('statisticsFilters' in data) {
      if (!sameFilters(parseStatisticsFilters(data.statisticsFilters), statisticsFilters)) throw invalid(status);
    } else if (data.success !== true) throw invalid(status);
    return statisticsFilters;
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite(error);
  }
}

export interface SavedReport { id: string; rangeStart: string; rangeEnd: string }

export async function readSavedReports(fetcher: JsonFetcher, signal: AbortSignal): Promise<SavedReport[]> {
  const { data, status } = await requestJson('/api/orbit/activity-reports', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '报告列表读取失败',
  });
  const invalid = new JsonRequestError('已保存报告的列表不完整，请重新读取。', status);
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.reports)) throw invalid;
  const ids = new Set<string>();
  return data.reports.map((row: unknown) => {
    if (!isRecord(row)) throw invalid;
    const { id, rangeStart, rangeEnd } = row;
    if (typeof id !== 'string' || !id.trim() || ids.has(id) ||
        typeof rangeStart !== 'string' || !hasScheduleOffset(rangeStart) ||
        typeof rangeEnd !== 'string' || !hasScheduleOffset(rangeEnd)) throw invalid;
    const start = parseScheduleDate(rangeStart), end = parseScheduleDate(rangeEnd);
    if (!(start < end)) throw invalid;
    ids.add(id);
    return { id, rangeStart: start.toISOString(), rangeEnd: end.toISOString() };
  });
}
