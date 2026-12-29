import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorState, LoadingState, SelectSheet, SettingRow, Switch } from '../../../ui';
import { useReconnectRead } from '../../../hooks/useReconnectRead';
import { readWeeklyPreferences, sameWeeklySchedule, saveWeeklyPreferences } from '../../../services/weekly-preferences';
import type { WeeklyFields, WeeklyPreferences } from '../../../types/weekly-preferences';
import { requestError } from '../../../utils/request-error';
import { uncertainWrite } from '../../../utils/writeRecovery';
import { useSettingsActive, useSettingsDirty, useSettingsRequest } from '../SettingsState';
import { formatSettingsTime, SettingsTimeRow } from './SettingsTimeRow';

const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map((label, i) => ({ value: String(i), label }));

function describe(fields: WeeklyFields) {
  return fields.enabled ? `开启，${weekdays[fields.weekday].label} ${formatSettingsTime(fields.hour, fields.minute)}` : '关闭';
}

export function WeeklySettings() {
  const request = useSettingsRequest(), active = useSettingsActive();
  const [snapshot, setSnapshot] = useState<{ value: WeeklyPreferences; time: Date }>();
  const [saving, setSaving] = useState(false), [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const reading = useRef<AbortController>();
  const writing = useRef(false), visible = useRef(false);
  const pending = useRef<WeeklyFields>();
  useSettingsDirty('weekly', saving);

  const load = useCallback(async () => {
    if (!visible.current || writing.current) return;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setLoading(true); setError(''); setNotice('');
    try {
      const value = await readWeeklyPreferences(request, controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot({ value, time: new Date() });
      const submitted = pending.current;
      if (submitted && !sameWeeklySchedule(submitted, value)) {
        setNotice(`最新周报设置与刚才的选择（${describe(submitted)}）不同。请核对后再调整。`);
      }
      pending.current = undefined;
    } catch (failure) {
      if (controller.signal.aborted) return;
      const attempt = pending.current;
      const hint = attempt ? `周报保存结果尚未确认。刚才的选择为“${describe(attempt)}”。` : '';
      setError(hint + requestError(failure, '暂时无法读取周报设置。'));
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
    };
  }, [active, load]);
  useReconnectRead(active && !!error && !loading, load);

  const data = snapshot?.value;
  const disabled = !active || saving || loading || !!error;
  const save = async (change: Partial<WeeklyFields>) => {
    if (!data || disabled || reading.current || writing.current || pending.current) return;
    const next = { ...data, ...change };
    if (sameWeeklySchedule(next, data)) return;
    writing.current = true;
    setSaving(true); setNotice('');
    try {
      const value = await saveWeeklyPreferences(request, next);
      setSnapshot({ value, time: new Date() });
    } catch (failure) {
      if (uncertainWrite(failure)) pending.current = next;
      else setNotice(requestError(failure, '周报设置保存失败。'));
    } finally {
      writing.current = false;
      setSaving(false);
      if (pending.current) void load();
    }
  };

  const stale = snapshot ? `上次确认于 ${snapshot.time.toLocaleString('zh-CN', { hour12: false })}。` : '';
  return <>
    <SettingRow compact id="setting-notifications-1s4l7g6" label="自动周报"
      description={data ? `回顾过去七天，发送时区为 ${data.timezone}。` : '通过已开启的通知渠道接收过去七天的回顾。'}>
      <Switch data-setting-focus label="开启自动周报" checked={!!data?.enabled} disabled={disabled || !data}
        onCheckedChange={enabled => void save({ enabled })} />
    </SettingRow>
    {(loading || saving) && <div className="settings-card-body">
      <LoadingState label={saving ? '正在保存周报设置…' : data ? '正在核对周报设置…' + stale : '正在读取周报设置…'} />
    </div>}
    {data?.enabled && <>
      <SelectSheet label="周报星期" disabled={disabled} value={String(data.weekday)} options={weekdays}
        onValueChange={value => { if (value !== null) void save({ weekday: Number(value) }); }}
        trigger={<SettingRow label="发送星期" value={weekdays[data.weekday]?.label} />} />
      <SettingsTimeRow label="发送时间" pickerLabel="周报时间" value={formatSettingsTime(data.hour, data.minute)} disabled={disabled}
        onSave={value => { const [hour, minute] = value.split(':').map(Number); void save({ hour, minute }); }} />
    </>}
    {error && <div className="settings-card-body">
      <ErrorState title="周报设置需要核对" description={stale + error} onRetry={() => void load()} />
    </div>}
    {notice && <p className="settings-device-footer" role="status">{notice}</p>}
    <SettingRow label="个人活动报告" to="/project?view=statistics"
      description={data && !data.runnerEnabled ? '自动报告服务未启用，设置会保留。你也可以手动生成报告。' : undefined} />
    {data?.enabled && !data.emailRunnerEnabled && <div className="settings-device-footer oui-help" role="status">邮件发送服务未启用时，邮件会等待队列处理。站内投递独立运行。</div>}
  </>;
}
