import { mergeDraftReceipt } from '../services/plan-draft';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { readHistory, readRequestStatus, replyAfterSnapshot } from '../services/chat-timeline';
import type { OrbitConversation } from '../services/conversations';
import { monitoredFetch } from '../utils/browser-performance';
import type { AiSchedulePlan, HistoryMessage, OrbitRequest } from '../utils/chat-types';
import { usePageRequest } from './usePageRequest';
import { useReconnectRead } from './useReconnectRead';

function merge<T extends { id: string }>(previous: T[], incoming: T[], fresh = false) {
  const rows = new Map(previous.map(row => [row.id, row]));
  for (const row of incoming) rows.set(row.id, row);
  const next = [...rows.values()];
  return !fresh && JSON.stringify(next) === JSON.stringify(previous) ? previous : next;
}

type Options = {
  cid: string;
  authenticated: boolean;
  current: RefObject<string>;
  mutating: RefObject<boolean>;
  refreshConversations: (afterChange?: boolean) => Promise<OrbitConversation[] | undefined>;
  markRead: (id: string, observedAt: string) => Promise<unknown>;
};

export function useChatTimeline({ cid, authenticated, current, mutating, refreshConversations, markRead }: Options) {
  const request = usePageRequest(monitoredFetch);
  const [history, setHistory] = useState<HistoryMessage[]>([]);
  const [requests, setRequests] = useState<OrbitRequest[]>([]);
  const [confirmed, setConfirmed] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState('');
  const cursor = useRef<string | null>(null);
  const lastRead = useRef<Date | undefined>(undefined);
  const polling = useRef<AbortController | undefined>(undefined);
  const paging = useRef<AbortController | undefined>(undefined);
  const readRevision = useRef(0);
  const marking = useRef(new Set<string>());
  const acknowledged = useRef<string>();
  const historyReady = !!cid && confirmed === cid;
  const pendingNotification = useRef<string | null>(null);

  const invalidateReads = useCallback(() => {
    readRevision.current++;
    polling.current?.abort();
    paging.current?.abort();
    polling.current = paging.current = undefined;
    setLoadingOlder(false);
  }, []);

  const resetTimeline = useCallback(() => {
    invalidateReads();
    cursor.current = null;
    lastRead.current = undefined;
    acknowledged.current = undefined;
    pendingNotification.current = null;
    setNextBefore(null);
    setHistory([]);
    setRequests([]);
    setConfirmed('');
    setRefreshError('');
    setOlderError('');
  }, [invalidateReads]);

  const acceptPlan = useCallback((plan: AiSchedulePlan) => {
    if (current.current === cid) setHistory(previous => previous.map(message => mergeDraftReceipt(message, plan)));
  }, [cid, current]);

  const refresh = useCallback(async (reason?: 'notification' | 'poll' | 'saved') => {
    if (!authenticated || !cid || current.current !== cid || mutating.current) return;
    if (reason === 'poll' && polling.current) return;
    if (reason === 'notification') pendingNotification.current = cid;
    const revision = ++readRevision.current;
    polling.current?.abort();
    const controller = new AbortController();
    polling.current = controller;
    const { signal } = controller;
    try {
      // The list has its own retry state. Keep it in the same poll, but show
      // the accepted messages and request states without waiting for titles.
      const titles = refreshConversations(reason !== 'poll');
      const [page, jobs] = await Promise.all([
        readHistory(request, cid, signal, { after: cursor.current }),
        readRequestStatus(request, cid, signal),
      ]);
      if (signal.aborted || current.current !== cid) return;
      lastRead.current = new Date();
      setConfirmed(cid);
      setRefreshError('');
      // A poll may supersede a notification refresh. Deliver the next accepted
      // projection even when it has returned to its pre-write JSON.
      const fresh = pendingNotification.current === cid;
      if (fresh) pendingNotification.current = null;
      setHistory(previous => {
        const edits = new Map(previous.filter(row => row.type === 'plan' && row.plan).map(row => [row.id, row.plan!]));
        const incoming = page.messages.map(row => {
          const plan = edits.get(row.id);
          return plan ? mergeDraftReceipt(row, plan) : row;
        });
        return merge(previous, incoming, fresh);
      });
      setRequests(previous => merge(previous, [...jobs, ...page.requests]));
      cursor.current = page.start || cursor.current;
      setNextBefore(page.nextBefore);
      // A slow title list can span several polls. Only the latest accepted
      // page can acknowledge it, and never with the server's default (now).
      const latest = page.messages[page.messages.length - 1];
      const observedAt = latest?.timestamp || latest?.created_at;
      if (observedAt && Number.isFinite(Date.parse(observedAt))) {
        void titles.then(async list => {
          if (revision !== readRevision.current || current.current !== cid || document.visibilityState !== 'visible'
            || marking.current.has(cid)) return;
          const row = list?.find(item => item.id === cid);
          if (!row || (!row.unread && (acknowledged.current === observedAt || !replyAfterSnapshot(row, latest)))) return;
          marking.current.add(cid);
          try {
            await markRead(cid, observedAt);
            if (current.current === cid) acknowledged.current = observedAt;
          } catch {
            if (revision === readRevision.current && current.current === cid) setRefreshError('已读状态暂时无法更新，正在重新连接…');
          } finally {
            marking.current.delete(cid);
          }
        });
      }
    } catch (error) {
      if (signal.aborted || current.current !== cid) return;
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      setRefreshError(timedOut ? '对话内容读取超时，正在重新连接…' : '对话内容暂时无法刷新，正在重新连接…');
      if (!reason) throw error;
    } finally {
      controller.abort();
      if (polling.current === controller) polling.current = undefined;
    }
  }, [cid, current, mutating, authenticated, request, markRead, refreshConversations]);

  const retryTimeline = useCallback(() => refresh('poll'), [refresh]);
  useReconnectRead(!!refreshError, retryTimeline);
  useEffect(() => {
    resetTimeline();
    if (!authenticated || !cid) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await retryTimeline();
      if (!stopped) timer = setTimeout(tick, 2000);
    };
    void tick();
    return () => { stopped = true; clearTimeout(timer); invalidateReads(); };
  }, [authenticated, cid, resetTimeline, retryTimeline, invalidateReads]);

  const loadOlder = useCallback(async () => {
    if (!historyReady || !nextBefore || paging.current || current.current !== cid || mutating.current) return false;
    const controller = new AbortController();
    paging.current = controller;
    setLoadingOlder(true);
    setOlderError('');
    try {
      const page = await readHistory(request, cid, controller.signal, { before: nextBefore });
      if (controller.signal.aborted || current.current !== cid) return false;
      // A poll launched with the former boundary may not advance the new cursor.
      readRevision.current++;
      polling.current?.abort();
      setHistory(previous => merge(page.messages, previous));
      setRequests(previous => merge(page.requests, previous));
      cursor.current = page.start || cursor.current;
      setNextBefore(page.nextBefore);
      return true;
    } catch {
      if (!controller.signal.aborted && current.current === cid) setOlderError('暂时无法读取更早记录，请重试。');
      return false;
    } finally {
      if (paging.current === controller) {
        paging.current = undefined;
        setLoadingOlder(false);
      }
    }
  }, [cid, current, mutating, nextBefore, historyReady, request]);

  return {
    history, acceptPlan, requests: historyReady ? requests : [], setRequests, refresh, refreshError, setRefreshError,
    retryTimeline, invalidateReads, resetTimeline, historyReady, lastRead: historyReady ? lastRead.current : undefined,
    nextBefore: historyReady ? nextBefore : null, loadOlder, loadingOlder, olderError,
  };
}
