import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import type { JsonFetcher } from '../../services/json-client';
import { readSchedule, type ScheduleSnapshot } from '../../services/schedules';
import { requestError } from '../../utils/request-error';

/** The URL is an initial selection. A subsequent action in the calendar wins,
 * including a draft that has already been opened by the time the read returns. */
export function useScheduleLink(request: JsonFetcher, link: { id: string } | null,
  open: (entry: ScheduleSnapshot | null) => void, occupied: boolean) {
  const blocked = useRef(occupied);
  const pending = useRef<AbortController>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const cancel = useCallback(() => {
    pending.current?.abort();
    pending.current = undefined;
    setError('');
    setLoading(false);
  }, []);
  useLayoutEffect(() => {
    blocked.current = occupied;
    if (occupied) cancel();
  }, [occupied, cancel]);

  const read = useCallback(async () => {
    cancel();
    if (!link || blocked.current) return;
    // Close a previous read-only detail when navigating to a new link.
    // A direct selection made during this request calls cancel instead.
    open(null);
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      const entry = await readSchedule(request, link.id, controller.signal);
      if (!controller.signal.aborted) open(entry);
    } catch (reason) {
      if (!controller.signal.aborted) setError(requestError(reason, '无法打开这条日程。'));
    } finally {
      if (!controller.signal.aborted && pending.current === controller) {
        pending.current = undefined;
        setLoading(false);
      }
    }
  }, [link, request, open, cancel]);

  useLayoutEffect(() => {
    void read();
    return () => pending.current?.abort();
  }, [read]);
  useReconnectRead(!!error && !occupied, read);
  return { error, loading, retry: read, cancel };
}
