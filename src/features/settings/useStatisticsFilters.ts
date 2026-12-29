import { useCallback, useEffect, useRef, useState } from 'react';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { readStatisticsFilters, sameFilters, saveStatisticsFilters } from '../../services/statistics-settings';
import { requestError } from '../../utils/request-error';
import type { StatisticsFilters } from '../../utils/statistics-filters';
import { uncertainWrite } from '../../utils/writeRecovery';
import { useSettingsDirty, useSettingsRequest } from './SettingsState';

type Field = keyof StatisticsFilters;
type FilterState = {
  saved: StatisticsFilters;
  draft: StatisticsFilters;
  at: Date;
  conflicts?: Field[];
  error?: string;
  notice?: string;
};

function refresh(old: FilterState | undefined, current: StatisticsFilters, checking: boolean): FilterState {
  const confirmed = { saved: current, draft: current, at: new Date() };
  if (!old || sameFilters(old.saved, old.draft)) return confirmed;
  const { saved, draft } = old;
  // Never send the old value of an untouched filter together with a retry.
  const next = {
    taskType: draft.taskType === saved.taskType ? current.taskType : draft.taskType,
    reportSource: draft.reportSource === saved.reportSource ? current.reportSource : draft.reportSource,
  };
  if (sameFilters(current, next)) return { ...confirmed, notice: '默认筛选已保存' };
  const conflicts = (['taskType', 'reportSource'] as const).filter(key =>
    next[key] !== current[key] && (saved[key] !== current[key] || old.conflicts?.includes(key)));
  const reason = old.error && old.error !== '保存结果待核对' ? old.error + ' ' : '';
  return { ...confirmed, draft: next, conflicts, error: checking
    ? reason + '当前设置与草稿不同，请核对后再保存。'
    : old.error || '已保留未保存的草稿。' };
}

export function useStatisticsFilters(active: boolean) {
  const request = useSettingsRequest();
  const [state, setState] = useState<FilterState>();
  const [loading, setLoading] = useState(true), [readError, setReadError] = useState('');
  const [busy, setBusy] = useState(false);
  const reading = useRef<AbortController>(), writing = useRef<AbortController>();
  const pending = useRef(false), visible = useRef(false);
  const dirty = !!state && !sameFilters(state.draft, state.saved);
  useSettingsDirty('statistics', dirty || busy);

  const load = useCallback(async () => {
    if (!visible.current || writing.current) return;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setReadError('');
    setLoading(true);
    try {
      const current = await readStatisticsFilters(request, controller.signal);
      if (controller.signal.aborted) return;
      const checking = pending.current;
      pending.current = false;
      setState(previous => refresh(previous, current, checking));
    } catch (error) {
      if (controller.signal.aborted) return;
      const hint = pending.current ? '保存结果尚未确认。' : '';
      setReadError(hint + requestError(error, '统计偏好读取失败。'));
    } finally {
      if (reading.current === controller) {
        reading.current = undefined;
        setLoading(false);
      }
    }
  }, [request]);
  useEffect(() => {
    visible.current = active;
    if (active) void load();
    return () => {
      visible.current = false;
      reading.current?.abort();
      reading.current = undefined;
      writing.current?.abort();
    };
  }, [active, load]);
  useReconnectRead(active && !!readError && !loading, load);

  const locked = !active || loading || busy || !!readError;
  const blocked = () => locked || !!reading.current || pending.current || !!writing.current;
  async function save(next: StatisticsFilters) {
    if (!state || blocked() || state.conflicts?.length) return;
    const controller = new AbortController();
    writing.current = controller;
    let submitted = false;
    setBusy(true);
    setState({ ...state, draft: next, error: '', notice: '' });
    try {
      // This preference route has no revision. Re-read before an explicit
      // retry, then stop for review if either field changed in the meantime.
      if (dirty) {
        const current = await readStatisticsFilters(request, controller.signal);
        if (controller.signal.aborted) return;
        if (!sameFilters(state.saved, current)) {
          setState(refresh({ ...state, error: '' }, current, true));
          return;
        }
      }
      submitted = true;
      const value = await saveStatisticsFilters(request, next, controller.signal);
      if (controller.signal.aborted) { pending.current = true; return; }
      setState({ saved: value, draft: value, at: new Date(), notice: '默认筛选已保存' });
    } catch (error) {
      if (!submitted) {
        if (!controller.signal.aborted) setReadError(requestError(error, '统计偏好读取失败。'));
        return;
      }
      pending.current = uncertainWrite(error);
      setState({ ...state, draft: next, notice: '', error: requestError(error, '统计偏好保存失败。', true) });
    } finally {
      writing.current = undefined;
      setBusy(false);
      if (pending.current || controller.signal.aborted) void load();
    }
  }
  function edit(next: StatisticsFilters, field: Field) {
    if (!state || blocked()) return;
    if (!dirty && !sameFilters(next, state.saved)) void save(next);
    else setState({ ...state, draft: next, error: '', notice: '',
      conflicts: state.conflicts?.filter(key => key !== field) });
  }
  function discard() {
    if (!state || !active || reading.current || writing.current) return;
    // Only discard the local choice. An interrupted write still needs a read.
    setState({ saved: state.saved, draft: state.saved, at: state.at });
  }
  return { state, busy, dirty, locked, loading, readError, load, save, edit, discard };
}
