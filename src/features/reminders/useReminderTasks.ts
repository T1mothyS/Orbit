import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { usePageRequest } from '../../hooks/usePageRequest';
import { cycleReminders } from '../../services/cycle-reminders';
import { requestError } from '../../utils/request-error';
import type { ReminderCycle, ReminderTask } from '../../reminder-types';

export function useReminderTasks(active: boolean, search: string) {
  const { user } = useAuth();
  const request = usePageRequest();
  const api = useMemo(() => cycleReminders(user?.id ?? '', request), [request, user?.id]);
  const [snapshot, setSnapshot] = useState<ReminderTask[] | null>(null);
  const [lastRead, setLastRead] = useState<Date | null>(null);
  const [loading, setLoading] = useState(active);
  const [error, setError] = useState('');
  const [needsRead, setNeedsRead] = useState(false);
  const pending = useRef<AbortController>();
  const load = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      const tasks = await api.list(controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot(tasks);
      setNeedsRead(false);
      setLastRead(new Date());
      setError('');
      return tasks;
    } catch (reason) {
      if (!controller.signal.aborted) setError(requestError(reason, '读取周期提醒失败'));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    setSnapshot(null);
    setLastRead(null);
    setError('');
    if (active) void load();
    return () => pending.current?.abort();
  }, [load, active]);
  // Close obsolete confirmation dialogs. Until a fresh read succeeds the
  // displayed list cannot authorize another mutation of an uncertain item.
  const reconcile = () => {
    setNeedsRead(true);
    return load();
  };

  // Keep a confirmed change visible even when the next list read fails.
  const refresh = (change?: ReminderTask | string) => {
    if (change !== undefined) setSnapshot(rows => {
      if (!rows) return rows;
      if (typeof change === 'string') return rows.filter(t => t.id !== change);
      return rows.some(t => t.id === change.id) ? rows.map(t => t.id === change.id ? change : t) : [change, ...rows];
    });
    return load();
  };

  const [history, setHistory] = useState<ReminderCycle | null>(null);
  const [historyError, setHistoryError] = useState('');
  const params = new URLSearchParams(search);
  const taskId = params.get('task'), cycleId = params.get('cycle');
  const linked = snapshot?.find(t => t.id === taskId);
  useEffect(() => {
    setHistory(null);
    setHistoryError('');
    if (!taskId || !cycleId || !linked) return;
    const controller = new AbortController();
    void api.period(taskId, cycleId, controller.signal).then(row => {
      if (!controller.signal.aborted) setHistory(row);
    }).catch(reason => {
      if (!controller.signal.aborted) setHistoryError(requestError(reason, '读取周期历史失败'));
    });
    return () => controller.abort();
  }, [api, taskId, cycleId, linked]);

  const retryable = !!error || !!historyError;
  useEffect(() => {
    if (!active || !retryable || loading) return;
    const retry = () => void load();
    window.addEventListener('online', retry, { once: true });
    return () => window.removeEventListener('online', retry);
  }, [active, retryable, loading, load]);

  const missing = taskId && snapshot && !linked && !loading ? '周期事项不存在或无权访问' : '';
  return {
    api, request, lastRead, needsRead, reconcile, tasks: snapshot ?? [], loaded: snapshot !== null, loading, load, refresh,
    linkedCycle: history?.id === cycleId && history?.taskId === taskId ? history : null,
    readError: error || missing || historyError, retryable,
  };
}
