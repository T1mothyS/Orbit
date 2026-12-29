import { useCallback, useEffect, useRef, useState } from 'react';
import { useSnapshotRead } from '../../hooks/useSnapshotRead';
import { JsonRequestError, type JsonFetcher } from '../../services/json-client';
import { requestError } from '../../utils/request-error';
import { definiteRejection } from '../../utils/writeRecovery';
import { DEFAULT_LIBRARY_SORT, sortLabels, type LibrarySort } from './library-shared';
import { readLibrarySort, saveLibrarySort } from './library-sort';

export function useLibrarySort(request: JsonFetcher) {
  const read = useCallback((signal: AbortSignal) => readLibrarySort(request, signal), [request]);
  const { data, error, loading, isCurrent, update, load, lastRead } = useSnapshotRead(read);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const writing = useRef(false);
  const sort = data ?? DEFAULT_LIBRARY_SORT;
  const locked = !data || loading || saving || !!error;
  // A preference retry must not suspend a list already using the default order.
  const [fallback, setFallback] = useState<typeof read>();
  useEffect(() => {
    if (error && !data) setFallback(() => read);
    else if (data) setFallback(undefined);
  }, [data, error, read]);

  async function save(next: LibrarySort) {
    if (locked || !isCurrent() || writing.current || next === data) return;
    writing.current = true;
    setSaving(true);
    setNotice('');
    try {
      await saveLibrarySort(request, next);
      update(() => next);
    } catch (reason) {
      const message = requestError(reason, '无法确认排序偏好。', true);
      if (definiteRejection(reason)) {
        setNotice(`${message} 当前仍按${sortLabels[sort]}显示。`);
      } else {
        const stored = await load();
        if (stored && stored !== next) {
          const detail = reason instanceof JsonRequestError && reason.reported ? message + ' ' : '';
          setNotice(`${detail}已核对，当前按${sortLabels[stored]}显示。`);
        }
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  const failure = data && lastRead
    ? `排序偏好需要核对，暂按${sortLabels[sort]}显示。上次读取于 ${lastRead.toLocaleString('zh-CN', { hour12: false })}。`
    : `${error} 已使用默认排序。`;
  return {
    sort, save, saving, locked, ready: !!data || !!error || fallback === read,
    progress: saving ? (loading ? '正在核对排序…' : '正在保存排序…') : loading ? '正在读取排序…' : '',
    error: error ? failure : notice,
    retry: () => { if (!saving && !loading) { setNotice(''); void load(); } },
  };
}
