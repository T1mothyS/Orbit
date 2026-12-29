import { useCallback, useRef, useState } from 'react';
import { readKnowledgePreference, saveKnowledgePreference } from '../services/knowledge-preference';
import { monitoredFetch } from '../utils/browser-performance';
import { requestError } from '../utils/request-error';
import { uncertainWrite } from '../utils/writeRecovery';
import { usePageRequest } from './usePageRequest';
import { useSnapshotRead } from './useSnapshotRead';

export function useKnowledgePreference(active: boolean) {
  const request = usePageRequest(monitoredFetch);
  const read = useCallback(async (signal: AbortSignal) =>
    active ? readKnowledgePreference(request, signal) : undefined, [active, request]);
  const { data, error, load, loading, lastRead, isCurrent } = useSnapshotRead(read);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const writing = useRef(false);
  const busy = loading || saving;
  const value = error || !active ? undefined : data;

  async function change(next: boolean) {
    if (writing.current || busy || value === undefined || next === value || !isCurrent()) return;
    writing.current = true;
    setSaving(true);
    setFailure('');
    try {
      try {
        await saveKnowledgePreference(request, next);
      } catch (reason) {
        if (!uncertainWrite(reason)) {
          setFailure(requestError(reason, '自动检索设置未保存。'));
          return;
        }
      }
      request.assertCurrent();
      const current = await load();
      if (current !== undefined && current !== next) setFailure('已重新读取，当前设置与选择不同。');
    } catch (reason) {
      if (!(reason instanceof Error && reason.name === 'AbortError')) {
        setFailure(requestError(reason, '请重新读取自动检索设置。'));
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  const stale = lastRead ? `上次读取于 ${lastRead.toLocaleString('zh-CN', { hour12: false })}。` : '';
  return {
    value, busy, change, failure,
    error: error && '未能确认自动检索设置。' + stale,
    retry: () => { if (!busy && error) void load(); },
  };
}
