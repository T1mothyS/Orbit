import { hasFinalJsonStatus, isRecord, requestJson, type JsonFetcher } from '../../services/json-client';
import {
  kindLabels, statusLabels, typeLabels, type LibraryEntry, type LibraryKind,
  type LibrarySort, type LibraryStatus, type LibraryType,
} from './library-shared';

export type LibraryFilters = {
  status: 'all' | LibraryStatus;
  kind: 'all' | LibraryKind;
  type: 'all' | LibraryType;
  sort: LibrarySort;
};
export type LibrarySummary = Pick<LibraryEntry, 'id' | 'title' | 'summary' | 'tags' | 'status' | 'type' | 'kind' | 'updatedAt'>;

function matches(value: unknown, labels: Record<string, string>, filter: string) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(labels, value) && (filter === 'all' || value === filter);
}

export function isLibrarySummary(value: unknown, filters: Pick<LibraryFilters, 'kind' | 'type' | 'status'> = {
  kind: 'all', type: 'all', status: 'all',
}): value is LibrarySummary {
  return isRecord(value) && typeof value.id === 'string' && !!value.id.trim()
    && (value.title === null || typeof value.title === 'string')
    && typeof value.summary === 'string' && typeof value.updatedAt === 'string'
    && Array.isArray(value.tags) && value.tags.every(tag => typeof tag === 'string')
    && matches(value.status, statusLabels, filters.status) && matches(value.kind, kindLabels, filters.kind)
    && matches(value.type, typeLabels, filters.type);
}

export async function readLibrary(fetcher: JsonFetcher, filters: LibraryFilters, signal: AbortSignal) {
  const pageSize = 100;
  const params = new URLSearchParams({ ...filters, pageSize: String(pageSize) });
  const { status, data } = await requestJson(`/api/library?${params}`, {
    fetcher, nestedError: true, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '知识库加载失败',
  });
  const { items, total } = data;
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(items)
    || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0
    || items.length !== Math.min(total, pageSize)
    || (data.page !== undefined && data.page !== 1) || (data.pageSize !== undefined && data.pageSize !== pageSize)
    || (data.sort !== undefined && data.sort !== filters.sort)
    || !items.every((entry): entry is LibrarySummary => isLibrarySummary(entry, filters))
    || new Set(items.map(item => item.id)).size !== items.length) {
    throw new Error('知识库列表不完整或与筛选条件不符，请重新读取。');
  }
  return { items, total };
}
