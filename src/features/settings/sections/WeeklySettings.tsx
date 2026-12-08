import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorState, LoadingState, SelectSheet, SettingRow, Switch } from '../../../ui';
import { useSettingsActive, useSettingsDirty, useSettingsFeedback, useSettingsState } from '../SettingsState';
import { formatSettingsTime, SettingsTimeRow } from './SettingsTimeRow';

interface WeeklyPreferences {
  enabled: boolean;
  weekday: number;
  hour: number;
  minute: number;
  timezone: string;
  runnerEnabled: boolean;
  emailRunnerEnabled: boolean;
}
type WeeklyFields = Pick<WeeklyPreferences, 'enabled' | 'weekday' | 'hour' | 'minute'>;
const endpoint = '/api/orbit/weekly/preferences';
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map((label, i) => ({ value: String(i), label }));

export function WeeklySettings() {
  const { request } = useSettingsState(), feedback = useSettingsFeedback(), active = useSettingsActive();
  const [data, setData] = useState<WeeklyPreferences | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const locked = useRef(false);
  useSettingsDirty('weekly', busy);

  const load = useCallback(async (signal?: AbortSignal) => {
    setError('');
    try {
      const response = await request(endpoint, { signal });
      const actual = await response.json();
      if (!response.ok) throw new Error(actual.error || '周报设置加载失败');
      if (!signal?.aborted && !locked.current) setData(actual);
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : '周报设置加载失败');
    }
  }, [request]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [active, load]);

  const save = async (change: Partial<WeeklyFields>) => {
    if (!data || locked.current) return;
    const previous = data, next = { ...data, ...change };
    const { enabled, weekday, hour, minute } = next;
    locked.current = true;
    setBusy(true); setError(''); setData(next);
    try {
      const response = await request(endpoint, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled, weekday, hour, minute }) });
      const actual = await response.json();
      if (!response.ok) throw new Error(actual.error || '周报设置保存失败');
      setData(actual);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '周报设置保存失败';
      setData(previous); setError(message); feedback.error(message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  return <>
    <SettingRow compact id="setting-notifications-1s4l7g6" label="自动周报"
      description={data ? `回顾过去七天，发送时区为 ${data.timezone}。` : '通过已开启的通知渠道接收过去七天的回顾。'}>
      <Switch data-setting-focus label="开启自动周报" checked={!!data?.enabled} disabled={busy || !data}
        onCheckedChange={enabled => void save({ enabled })} />
    </SettingRow>
    {!data && !error && <LoadingState label="正在读取周报设置…" />}
    {data?.enabled && <>
      <SelectSheet label="周报星期" disabled={busy || !active} value={String(data.weekday)} options={weekdays}
        onValueChange={value => { if (value !== null) void save({ weekday: Number(value) }); }}
        trigger={<SettingRow label="发送星期" value={weekdays[data.weekday]?.label} />} />
      <SettingsTimeRow label="发送时间" pickerLabel="周报时间" value={formatSettingsTime(data.hour, data.minute)} disabled={busy}
        onSave={value => { const [hour, minute] = value.split(':').map(Number); void save({ hour, minute }); }} />
    </>}
    {error && <ErrorState title="周报设置需要核对" description={error} onRetry={() => void load()} />}
    <SettingRow label="个人活动报告" to="/project?view=statistics"
      description={data && !data.runnerEnabled ? '自动报告服务未启用，设置会保留。你也可以手动生成报告。' : undefined} />
    {data?.enabled && !data.emailRunnerEnabled && <div className="settings-device-footer oui-help" role="status">邮件发送服务未启用时，邮件会等待队列处理。站内投递独立运行。</div>}
  </>;
}
