import { MAX_SEARCH_RESULTS, normalizeSearchQuery, SEARCH_SCOPES, type SearchResponse, type SearchResult } from '../types/search';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

function validResult(value: unknown): value is SearchResult {
  return isRecord(value) && value.type !== 'all' && SEARCH_SCOPES.some(scope => scope === value.type)
    && typeof value.id === 'string' && !!value.id.trim() && typeof value.title === 'string'
    && typeof value.snippet === 'string' && (value.date === undefined || typeof value.date === 'string')
    && isRecord(value.target) && typeof value.target.path === 'string' && !!value.target.path.trim()
    && (value.metadata === undefined || isRecord(value.metadata));
}

function completeSearch(value: unknown, query: string, limit: number): value is SearchResponse {
  if (!isRecord(value) || value.query !== normalizeSearchQuery(query) || !Array.isArray(value.results)
    || value.results.length > limit || !value.results.every(validResult) || !isRecord(value.counts)) return false;
  const ids = new Set<string>();
  for (const item of value.results) {
    const key = item.type + ':' + item.id;
    if (ids.has(key)) return false;
    ids.add(key);
  }
  // Each group is counted before the combined result is sliced.
  let total = 0;
  for (const scope of SEARCH_SCOPES) {
    if (scope === 'all') continue;
    const count = value.counts[scope];
    if (typeof count !== 'number' || !Number.isSafeInteger(count)
        || count < value.results.filter(item => item.type === scope).length) return false;
    total += count;
  }
  return value.results.length === Math.min(total, limit);
}

export async function readSearch(fetcher: JsonFetcher, query: string, limit: 8 | typeof MAX_SEARCH_RESULTS, signal: AbortSignal) {
  const params = new URLSearchParams({ q: query, scope: 'all', limit: String(limit) });
  const { data, status } = await requestJson('/api/search?' + params, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), fallback: '搜索暂时不可用。',
  });
  if (!hasFinalJsonStatus(data, status) || !completeSearch(data, query, limit)) {
    throw new JsonRequestError('搜索结果不完整，请重试。', status);
  }
  return data;
}
