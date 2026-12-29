import { useCallback } from 'react';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { JsonRequestError, type JsonFetcher } from '../services/json-client';
import { matchesItemReminder, readItemReminder, writeItemReminder } from '../services/item-reminders';
import type { ScheduleSnapshot } from '../services/schedules';
import { ReadFailure } from '../ui';
import { uncertainWrite } from '../utils/writeRecovery';
import { ScheduleReminderOptions } from './ScheduleReminderOptions';

export function OrbitReminderSettings({ entry, request, blocked, onBusy, refresh }: {
  entry: ScheduleSnapshot;
  request: JsonFetcher;
  blocked: boolean;
  onBusy: (busy: boolean) => void;
  refresh: (reason: 'compare' | 'verify') => Promise<ScheduleSnapshot | undefined>;
}) {
  const { id, all_day, is_unscheduled, reminders } = entry.schedule;
  const read = useCallback((signal: AbortSignal) => readItemReminder(request, id, signal), [request, id]);
  const { data: reminder, loading, load, error, lastRead } = useSnapshotRead(read);
  const stale = error && lastRead ? `上次读取于 ${lastRead.toLocaleString('zh-CN', { hour12: false })}。` : '';

  return <>
    {error ? <ReadFailure message={error + stale} onRetry={() => void load()} />
      : loading && <p role="status">正在读取提醒设置…</p>}
    {reminder && <ScheduleReminderOptions reminder={all_day ? { ...reminder, strong: undefined } : reminder}
      blocked={blocked || loading || !!error}
      multiple={!all_day && reminders.length > 1}
      explanation={reminder.linked ? '沿用周期提醒时间，在周期提醒中调整。' :
        !reminder.applicable || is_unscheduled ? '先设置明确的日期和时间，才能自动触发提前提醒。' : undefined}
      onSave={async (next, change) => {
        onBusy(true);
        try {
          let conflict = false, uncertain = false;
          try {
            await writeItemReminder(request, entry, change, next, () => refresh('compare'));
          } catch (cause) {
            conflict = cause instanceof JsonRequestError && cause.status === 409;
            uncertain = uncertainWrite(cause);
            if (!conflict && !uncertain) throw cause;
          }
          const [rule, current] = await Promise.all([load(), refresh('verify')]);
          if (!rule || !current) throw new Error('未能核对保存结果。读取恢复后，请对照当前设置。');
          if (conflict) throw new Error('日程已变化，未保存本次提醒。请核对最新内容。');
          if (!matchesItemReminder(change, next, rule, current, entry)) {
            throw new Error('当前提醒与选择不同，请核对后再决定是否调整。');
          }
          if (uncertain) return '已重新读取，当前提醒与选择一致。';
        } finally {
          onBusy(false);
        }
      }} />}
  </>;
}
