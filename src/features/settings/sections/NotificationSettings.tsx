import { isReminderEmail } from '../../../services/notification-preferences';
import { recipientLabel } from '../display';
import { foregroundNotificationPermission } from '../../../services/browser-notification-permission';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Dialog, ErrorState, FormField, InlineNotice, Input, LoadingState, SearchableSelect, SettingRow, Switch } from '../../../ui';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../../hooks/useAuth';
import { SettingSection, SettingsGroup } from '../SettingFields';
import { useNotificationState, useSettingsActive, useSettingsFeedback, useSettingsState } from '../SettingsState';
import type { HomeLocation } from '../types';
import { NotificationReceipts } from './NotificationReceipts';
import { AndroidNotificationSettings } from './AndroidNotificationSettings';
import { formatSettingsTime, SettingsTimeRow } from './SettingsTimeRow';

const locationId = ({ latitude, longitude }: HomeLocation) => `${latitude}:${longitude}`;
const locationLabel = ({ name, admin1, country }: HomeLocation) => [...new Set([name, admin1, country].filter(Boolean))].join(' · ');

export function NotificationSettings() {
  const { owner, saved, draft, loading, pending, error, notice } = useNotificationState();
  const { request } = useSettingsState(), { user } = useAuth();
  const active = useSettingsActive(), feedback = useSettingsFeedback();
  const navigation = useLocation();
  const [emailOpen, setEmailOpen] = useState(false), [emailError, setEmailError] = useState('');
  const [permissionPending, setPermissionPending] = useState(false), permissionLock = useRef(false);
  const emailRow = useRef<HTMLElement>(null), emailInput = useRef<HTMLInputElement>(null);
  const results = useRef(new Map<string, HomeLocation>());
  const disabled = loading || pending > 0 || !saved || permissionPending;
  const registrationEmail = user?.email ?? '';
  const savedEmail = String(saved?.reminderEmail || '');
  const mailText = String(draft.reminderEmail ?? '');
  const defaultEmail = !savedEmail || savedEmail === registrationEmail;
  const location = draft.homeLocation as HomeLocation | null | undefined;

  useEffect(() => { void owner.ensure(); }, [owner]);
  useEffect(() => { if (!active) setEmailOpen(false); }, [active]);

  const save = async (values: Record<string, unknown>) => {
    if (owner.snapshot().pending) return;
    if (!await owner.saveImmediate(values)) feedback.error(owner.snapshot().error || '通知设置保存失败，请重试。');
  };
  const saveTime = (value: string) => {
    const [hour, minute] = value.split(':').map(Number);
    void save({ hour, minute });
  };
  const searchLocations = useCallback(async (query: string, signal: AbortSignal) => {
    if (query.length < 2 || isReminderEmail(query)) return [];
    const response = await request('/api/weather/locations?q=' + encodeURIComponent(query), { signal });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '地点搜索失败');
    signal.throwIfAborted();
    const found = new Map(((result.locations ?? []) as HomeLocation[]).map(location => [locationId(location), location]));
    results.current = found;
    return [...found].map(([value, place]) => ({ value, label: locationLabel(place) }));
  }, [request]);

  const closeEmail = () => {
    if (owner.snapshot().pending) return;
    owner.change('reminderEmail', saved?.reminderEmail);
    setEmailError('');
    setEmailOpen(false);
  };
  const submitEmail = async () => {
    if (owner.snapshot().pending) return;
    // This API accepts a valid address only. The account's email is the effective default.
    const address = mailText.trim() || registrationEmail;
    if (!isReminderEmail(address)) { setEmailError('请输入有效的邮箱地址。'); emailInput.current?.focus(); return; }
    setEmailError('');
    if (await owner.save(['reminderEmail'], { reminderEmail: address })) setEmailOpen(false);
    else {
      const latest = owner.snapshot();
      if (latest.draft.reminderEmail === address) owner.change('reminderEmail', mailText);
      setEmailError(latest.error || '邮箱保存失败，请重试。');
    }
  };
  const authorizeBrowser = async () => {
    if (permissionLock.current) return false;
    permissionLock.current = true;
    setPermissionPending(true);
    try { await Notification.requestPermission(); return true; }
    catch {
      feedback.error('浏览器通知授权请求失败，请在浏览器设置中核对权限。');
      return false;
    } finally {
      permissionLock.current = false;
      setPermissionPending(false);
    }
  };
  const browserPermission = foregroundNotificationPermission();
  const changeBrowser = async (value: boolean) => {
    if (permissionLock.current) return;
    if (value && browserPermission === 'default' && !await authorizeBrowser()) return;
    await save({ browserEnabled: value });
  };

  return <SettingSection id="notifications" bare title="通知与提醒" description="选择提醒方式和接收时间。">
    {loading && <LoadingState label="加载通知设置中…" />}
    {error && <ErrorState title="通知设置需要核对" description={error} onRetry={() => void owner.reload()} />}
    {notice && <InlineNotice title={notice} />}
    <div className="settings-group-stack settings-notification-groups">
      <SettingsGroup title="每日摘要">
        <SettingRow compact id="setting-notifications-aqnlsu" label="每日提醒" description="每天发送日程摘要。">
          <Switch data-setting-focus label="开启每日提醒" checked={!!draft.enabled} disabled={disabled}
            onCheckedChange={enabled => void save({ enabled })} />
        </SettingRow>
        <SettingsTimeRow id="setting-notifications-1fhsl" label="提醒时间" pickerLabel="每日提醒时间"
          description={draft.enabled ? '按北京时间发送。' : '开启每日提醒后可设置时间。'}
          value={formatSettingsTime(draft.hour ?? 8, draft.minute ?? 0)} disabled={disabled || !draft.enabled} onSave={saveTime} />
        <SettingRow ref={emailRow} id="setting-notifications-x4nqrq" label="接收邮箱" valueBelow value={defaultEmail ? '默认使用注册邮箱' : recipientLabel(savedEmail)}
          description="接收摘要、周期提醒和日报，默认使用注册邮箱。" disabled={disabled} onPress={() => { setEmailError(''); setEmailOpen(true); }}
          aria-haspopup="dialog" aria-expanded={active && emailOpen} />
      </SettingsGroup>
      <SettingsGroup title="位置与天气">
        <SearchableSelect label="常驻城市" value={location ? locationId(location) : null}
          options={location ? [{ value: locationId(location), label: locationLabel(location) }] : []} disabled={disabled || !active}
          searchPlaceholder="输入至少两个字符，例如深圳" onSearch={searchLocations} clearable
          onValueChange={value => {
            const next = value === null ? null : results.current.get(value);
            if (next !== undefined) void save({ homeLocation: next });
          }}
          trigger={<SettingRow id="setting-notifications-jguncx" label="常驻城市" value={location?.name ?? '未设置'}
            description="用于每日天气和未指定地点的天气查询。" />} />
      </SettingsGroup>
      <SettingsGroup title="日报">
        <SettingRow label="日报偏好" description="管理日报接收和阅读偏好。" to="/settings/reports?settings=setting-notifications-1ov9hhr" state={navigation.state} />
      </SettingsGroup>
      <SettingsGroup title="提醒渠道与免打扰" id="setting-notifications-1q1t6v5" description="免打扰结束后补发提醒，高优先级日程邮件照常发送。">
        <SettingRow compact label="邮件通知">
          <Switch data-setting-focus label="邮件通知" checked={draft.emailEnabled !== false} disabled={disabled}
            onCheckedChange={emailEnabled => void save({ emailEnabled })} />
        </SettingRow>
        <SettingRow compact label="站内通知">
          <Switch label="站内通知" checked={draft.inAppEnabled !== false} disabled={disabled}
            onCheckedChange={inAppEnabled => void save({ inAppEnabled })} />
        </SettingRow>
        <SettingRow compact label="浏览器前台通知" description={browserPermission === 'denied' ? '浏览器已阻止通知，可在浏览器的站点设置中调整权限。' : undefined}>
          <Switch label="浏览器前台通知" checked={draft.browserEnabled !== false} disabled={disabled} onCheckedChange={value => void changeBrowser(value)} />
        </SettingRow>
        {draft.browserEnabled !== false && browserPermission === 'default' && <SettingRow label="授权此浏览器" disabled={disabled}
          loading={permissionPending} onPress={() => void authorizeBrowser()} />}
        <SettingRow compact id="setting-notifications-1tv1uzi" label="免打扰时段">
          <Switch data-setting-focus label="免打扰时段" checked={!!draft.quietHoursEnabled} disabled={disabled}
            onCheckedChange={quietHoursEnabled => void save({ quietHoursEnabled })} />
        </SettingRow>
        {draft.quietHoursEnabled && <>
          <SettingsTimeRow label="开始时间" pickerLabel="免打扰开始时间" value={draft.quietStart ?? '22:00'} disabled={disabled}
            onSave={quietStart => void save({ quietStart })} />
          <SettingsTimeRow label="结束时间" pickerLabel="免打扰结束时间" value={draft.quietEnd ?? '08:00'} disabled={disabled}
            onSave={quietEnd => void save({ quietEnd })} />
        </>}
        <NotificationReceipts key={user?.role} />
      </SettingsGroup>
      <AndroidNotificationSettings />
    </div>
    <Dialog open={active && emailOpen} title="编辑接收邮箱" onOpenChange={next => { if (!next) closeEmail(); }} busy={pending > 0}
      initialFocus={emailInput} returnFocus={emailRow} description="清空后将使用注册邮箱接收。"
      footer={<><Button disabled={pending > 0} onClick={closeEmail}>取消</Button><Button variant="primary" type="submit" form="settings-notification-email-form"
        loading={pending > 0}>保存邮箱</Button></>}>
      <form id="settings-notification-email-form" noValidate onSubmit={event => { event.preventDefault(); void submitEmail(); }}>
        <FormField id="settings-reminder-email" label="提醒收件邮箱" error={emailError || undefined}>
          <Input ref={emailInput} id="settings-reminder-email" type="email" autoComplete="email"
            value={defaultEmail && mailText === savedEmail ? '' : mailText} disabled={pending > 0}
            aria-invalid={!!emailError || undefined} aria-describedby={emailError ? 'settings-reminder-email-description' : undefined}
            onChange={event => { owner.change('reminderEmail', event.target.value); setEmailError(''); }} placeholder={registrationEmail} />
        </FormField>
      </form>
    </Dialog>
  </SettingSection>;
}
