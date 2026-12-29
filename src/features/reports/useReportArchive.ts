import { useCallback, useEffect, useRef, useState } from 'react';
import { usePageRequest } from '../../hooks/usePageRequest';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { requestError } from '../../utils/request-error';
import { readReportPage } from './report-data';

type Archive = Awaited<ReturnType<typeof readReportPage>> & { at: Date };
const HISTORY_PAGE_SIZE = 7;

export function useReportArchive(limit: number) {
  const request = usePageRequest();
  const [page, setPage] = useState<Archive>();
  const [mode, setMode] = useState<'first' | 'more' | null>('first');
  const [failure, setFailure] = useState<{ message: string; more: boolean }>();
  const latest = useRef<Archive>();
  const pending = useRef<AbortController>();
  const read = useCallback(async (more: boolean) => {
    const current = more ? latest.current : undefined;
    if (more && (!current?.hasMore || pending.current)) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setMode(more ? 'more' : 'first');
    setFailure(undefined);
    try {
      const next = await readReportPage(request, more ? HISTORY_PAGE_SIZE : limit, current?.offset ?? 0, controller.signal);
      if (controller.signal.aborted) return;
      const items = new Map(current?.reports.map(item => [item.id, item]));
      for (const item of next.reports) if (!items.has(item.id)) items.set(item.id, item);
      latest.current = { ...next, dot: current?.dot ?? next.dot, reports: [...items.values()], at: new Date() };
      setPage(latest.current);
    } catch (error) {
      if (controller.signal.aborted) return;
      setFailure({ more, message: requestError(error, '日报读取失败。') });
    } finally {
      if (!controller.signal.aborted) {
        pending.current = undefined;
        setMode(null);
      }
    }
  }, [limit, request]);
  useEffect(() => {
    void read(false);
    return () => pending.current?.abort();
  }, [read]);
  const retry = useCallback(async () => { if (failure && !pending.current) await read(failure.more); }, [read, failure]);
  useReconnectRead(!!failure && !mode, retry);
  const stale = page ? ` 上次读取于 ${page.at.toLocaleString('zh-CN', { hour12: false })}。` : '';
  return {
    reports: page?.reports ?? [], dot: page?.dot ?? null, offset: page?.offset ?? 0,
    loading: mode === 'first', loadingMore: mode === 'more', hasMore: page?.hasMore,
    error: failure && failure.message + stale, moreFailed: failure?.more,
    load: () => read(false), retry, loadMore: () => read(true),
    size: HISTORY_PAGE_SIZE,
  };
}
