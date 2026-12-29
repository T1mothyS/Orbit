import { useCallback, useEffect, useRef, useState } from 'react';
import { readConversations, type OrbitConversation } from '../services/conversations';
import { monitoredFetch } from '../utils/browser-performance';
import { usePageRequest } from './usePageRequest';

type Reading = { controller: AbortController; result: Promise<OrbitConversation[] | undefined> };

// The timeline poll, explicit retries and the first selection can share a
// read. A list from before a mutation must not undo its subsequent refresh.
export function useConversationList() {
  const request = usePageRequest(monitoredFetch);
  const pending = useRef<Reading>();
  const lastRead = useRef<Date>();
  const [conversations, setConversations] = useState<OrbitConversation[]>([]);
  const [listError, setError] = useState('');
  useEffect(() => () => {
    pending.current?.controller.abort();
    pending.current = undefined;
  }, [request]);

  const refreshConversations = useCallback((afterChange = false) => {
    if (pending.current && !afterChange) return pending.current.result;
    pending.current?.controller.abort();
    const controller = new AbortController();
    const result = readConversations(request, controller.signal).then(rows => {
      if (controller.signal.aborted) return;
      lastRead.current = new Date();
      setError('');
      setConversations(previous => JSON.stringify(previous) === JSON.stringify(rows) ? previous : rows);
      return rows;
    }).catch(() => {
      if (controller.signal.aborted) return;
      const time = lastRead.current?.toLocaleString('zh-CN', { hour12: false });
      setError('对话列表暂时无法更新。' + (time ? `上次读取于 ${time}。` : ''));
      return undefined;
    }).finally(() => {
      if (pending.current?.controller === controller) pending.current = undefined;
    });
    pending.current = { controller, result };
    return result;
  }, [request]);
  return { conversations, setConversations, refreshConversations, listError };
}
