import { useCallback, useEffect, useRef, useState } from 'react';
import { useReconnectRead } from './useReconnectRead';
import { requestError } from '../utils/request-error';

type Reader<T> = (signal: AbortSignal) => Promise<T>;
type Snapshot<T> = { read: Reader<T>; value: T; at: Date };

/** A different selection starts empty. Refreshing the same list may keep a
 * dated snapshot, but only the last read may replace it or unlock an action. */
export function useSnapshotRead<T>(read: Reader<T>) {
  const [result, setResult] = useState<Snapshot<T>>();
  const [failure, setFailure] = useState<{ read: Reader<T>; message: string }>();
  // The selection can change a render before its next request starts.
  // Only carry a refresh error over the snapshot it belongs to.
  const error = failure?.read === read ? failure.message : '';
  const [loading, setLoading] = useState(true);
  const pending = useRef<AbortController>();
  const latest = useRef<Date>();

  const load = useCallback(async () => {
    pending.current?.abort();
    latest.current = undefined;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setFailure(undefined);
    try {
      const value = await read(controller.signal);
      if (controller.signal.aborted) return;
      const at = new Date();
      latest.current = at;
      setResult({ value, at, read });
      return value;
    } catch (reason) {
      if (!controller.signal.aborted) {
        setFailure({ read, message: requestError(reason, '暂时无法读取，请稍后重试。') });
      }
    } finally {
      if (!controller.signal.aborted) {
        pending.current = undefined;
        setLoading(false);
      }
    }
  }, [read]);

  useEffect(() => {
    void load();
    return () => pending.current?.abort();
  }, [load]);
  const retry = useCallback(async () => { await load(); }, [load]);
  useReconnectRead(!!error && !loading, retry);
  const current = result?.read === read ? result : undefined;
  // Each completed read has a distinct Date object, even within one clock
  // tick. An older callback cannot overwrite a newer or in-flight list.
  const isCurrent = useCallback(() => !!current && current.at === latest.current, [current]);
  const update = useCallback((change: (value: T) => T) => {
    if (!isCurrent()) {
      void load();
      return false;
    }
    setResult(previous => previous?.at === current?.at && previous?.read === read
      ? { ...previous, value: change(previous.value) } : previous);
    return true;
  }, [current, read, load, isCurrent]);
  return { load, update, isCurrent, loading, error, data: current?.value, lastRead: current?.at };
}
