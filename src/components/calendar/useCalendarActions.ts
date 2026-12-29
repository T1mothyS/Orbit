import { useLayoutEffect, useRef, useState } from 'react';
import type { JsonFetcher } from '../../services/json-client';
import { deleteSchedule, setScheduleCompleted } from '../../services/schedules';
import { requestError } from '../../utils/request-error';
import { uncertainWrite } from '../../utils/writeRecovery';
import type { Schedule } from './schedule-types';

export type CalendarActions = {
  blocked: (id: string) => boolean;
  toggle: (row: Schedule, feedback?: 'overlay') => Promise<boolean>;
  remove: (row: Schedule) => Promise<boolean>;
};

type Options = {
  request: JsonFetcher;
  putSchedule: (updated: Schedule) => void;
  setSchedules: (change: (rows: Schedule[]) => Schedule[]) => void;
  load: () => Promise<{ schedules: Schedule[] } | undefined>;
  lastRead?: Date;
  schedules: Schedule[];
  isCurrent: () => boolean;
  stale: boolean;
};

type Check = { row: Schedule; removing: boolean };

function discrepancy({ row, removing }: Check, schedules: Schedule[]) {
  const latest = schedules.find(item => item.id === row.id);
  if (!latest) return removing ? '' : '没有找到原事项';
  if (removing) return '该事项仍在列表中';
  if (latest.title !== row.title) return '原事项已变化';
  return latest.is_completed === row.is_completed ? '完成状态未变化' : '';
}

export function useCalendarActions({ request, setSchedules, putSchedule, load, lastRead, schedules, isCurrent, stale }: Options) {
  const pending = useRef(new Set<string>());
  const checks = useRef(new Map<string, Check>());
  const [active, setActive] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');
  const [unknown, setUnknown] = useState(false);
  // A confirmation keeps the callback captured when it was opened. It may
  // outlive the row, e.g. when another item's receipt triggers a recheck.
  const current = useRef({ lastRead, stale });
  useLayoutEffect(() => {
    current.current = { lastRead, stale: stale || unknown };
  }, [lastRead, stale, unknown]);
  // Two uncertain writes may each start a read. Only the latest list is
  // applied, and it must account for both actions, including after reconnect.
  useLayoutEffect(() => {
    if (!isCurrent()) return;
    const messages: string[] = [];
    for (const check of checks.current.values()) {
      const issue = discrepancy(check, schedules);
      if (issue) messages.push(`“${check.row.title}”${issue}`);
    }
    checks.current.clear();
    if (messages.length) setError(messages.join('。') + '，请核对最新日历。');
    setUnknown(false);
  }, [isCurrent, schedules]);

  function refresh(unconfirmed: boolean) {
    if (unconfirmed) setUnknown(true);
    window.dispatchEvent(new Event('orbit:data-change'));
    return load();
  }

  const blocked = (id: string) => stale || unknown || active.has(id);
  async function run(row: Schedule, command: 'toggle' | 'remove', feedback?: 'overlay') {
    const { id } = row;
    const removing = command === 'remove';
    if (removing && (current.current.stale || current.current.lastRead !== lastRead || (lastRead && !isCurrent()))) {
      setError('日历正在刷新或已更新，未执行删除。请重新核对。');
      return true; // Dismiss the obsolete prompt, never run it against a later list.
    }
    if (blocked(id) || pending.current.has(id)) return false;
    pending.current.add(id);
    setActive(new Set(pending.current));
    setError('');
    try {
      if (removing) {
        await deleteSchedule(request, id);
        setSchedules(rows => rows.filter(item => item.id !== id));
      } else {
        // Use the state of the actual card or dialog the user acted on.
        const updated = await setScheduleCompleted(request, id, !row.is_completed);
        putSchedule(updated);
      }
      window.dispatchEvent(new Event('orbit:data-change'));
      return true;
    } catch (reason) {
      if (uncertainWrite(reason)) {
        checks.current.set(id, { row, removing });
        await refresh(true);
        // Close the old prompt even if the read failed. Its retry must not
        // submit the action again or refer to a renamed item.
        return true;
      }
      // Modal and confirmation errors belong to the active overlay.
      if (feedback === 'overlay') throw reason;
      setError(requestError(reason, '操作未完成，请核对后重试。'));
      return false;
    } finally {
      pending.current.delete(id);
      setActive(new Set(pending.current));
    }
  }
  const actions: CalendarActions = {
    blocked,
    toggle: (row, feedback) => run(row, 'toggle', feedback),
    remove: row => run(row, 'remove', 'overlay'),
  };
  return { actions, mutating: active.size > 0, unknown, refresh, error, dismiss: () => setError('') };
}
