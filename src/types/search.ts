export const SEARCH_SCOPES = ['all', 'schedule', 'note', 'report', 'library', 'conversation', 'reminder', 'setting', 'tool', 'activity-report'] as const;
export type SearchScope = (typeof SEARCH_SCOPES)[number];

export interface SearchTarget {
  path: string;
}

export interface SearchResult {
  type: Exclude<SearchScope, 'all'>;
  id: string;
  title: string;
  snippet: string;
  date?: string;
  target: SearchTarget;
  metadata?: Record<string, unknown>;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
  counts: Record<Exclude<SearchScope, 'all'>, number>;
}

const MAX_QUERY_LENGTH = 120;
export const MAX_SEARCH_RESULTS = 40;

export function normalizeSearchQuery(value: unknown): string {
  return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, MAX_QUERY_LENGTH);
}
