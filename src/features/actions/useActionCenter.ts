import { useCallback, useEffect, useRef, useState } from 'react';
import type { JsonFetcher } from '../../services/json-client';
import { readActionCenter, type ActionSnapshot } from '../../services/action-center';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { requestError } from '../../utils/request-error';

export function useActionCenter(request: JsonFetcher) {
  const [days, setDays] = useState(7);
  const [result, setResult] = useState<{ data: ActionSnapshot; read: Date } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const pending = useRef<AbortController>();
  const [invalidated, setInvalidated] = useState<{ message?: string }>();
  const invalidate = useCallback((message?: string) => {
    // No request started before this write can confirm its outcome.
    pending.current?.abort();
    setLoading(false);
    setInvalidated({ message });
  }, []);

  const load = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      const data = await readActionCenter(request, days, controller.signal);
      if (controller.signal.aborted) return;
      setResult({ data, read: new Date() });
      setInvalidated(undefined);
      setError('');
    } catch (reason) {
      if (!controller.signal.aborted) setError(requestError(reason, '暂时无法读取今日事项。'));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [request, days]);

  useEffect(() => {
    setResult(null);
    setInvalidated(undefined);
    setError('');
  }, [request]);
  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener('orbit:data-change', refresh);
    return () => {
      pending.current?.abort();
      window.removeEventListener('orbit:data-change', refresh);
    };
  }, [load]);
  useReconnectRead(!!error && !loading, load);
  return { data: result?.data, lastRead: result?.read, error, loading, days, setDays, load, invalidate, invalidated };
}
