import { hasFinalJsonStatus, isRecord, requestJson, type JsonFetcher } from './json-client';
import { parseScheduleDate } from '../utils/schedule-time';

export const experienceBase = '/api/library/experience-sessions';

interface Resume {
  id: string;
  title: string;
  updatedAt: string;
}

function isResume(row: unknown): row is Resume {
  return isRecord(row) && typeof row.id === 'string'
    && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(row.id)
    && typeof row.title === 'string' && typeof row.updatedAt === 'string'
    && Number.isFinite(parseScheduleDate(row.updatedAt).getTime());
}

export async function readExperiences(fetcher: JsonFetcher, signal: AbortSignal) {
  const { status, data } = await requestJson(experienceBase, {
    fetcher, nestedError: true, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    fallback: '暂时无法读取未完成的复盘。',
  });
  const { items } = data;
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(items) || !items.every(isResume)
    || new Set(items.map(item => item.id)).size !== items.length) {
    throw new Error('复盘列表不完整，请重新读取。');
  }
  return items;
}
