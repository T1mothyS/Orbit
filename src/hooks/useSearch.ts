import { useCallback } from 'react';
import { readSearch } from '../services/search';
import { MAX_SEARCH_RESULTS } from '../types/search';
import { usePageRequest } from './usePageRequest';
import { useSnapshotRead } from './useSnapshotRead';

function pauseForTyping(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 220);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

export function useSearch(query: string, mode: 'home' | 'global') {
  const request = usePageRequest();
  const read = useCallback(async (signal: AbortSignal) => {
    if (!query) return;
    if (mode === 'global') await pauseForTyping(signal);
    return readSearch(request, query, mode === 'home' ? 8 : MAX_SEARCH_RESULTS, signal);
  }, [request, query, mode]);
  const { data, loading, error, load } = useSnapshotRead(read);
  return { data: loading || error ? undefined : data, loading: !!query && loading, error: query && error, retry: load };
}
