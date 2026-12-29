import { isReminderEmail, readWeatherLocations } from '../../../services/notification-preferences';
import { recipientLabel } from '../display';
import { foregroundNotificationPermission } from '../../../services/browser-notification-permission';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, ErrorState, FormField, InlineNotice, Input, LoadingState, SearchableSelect, SettingRow, Switch } from '../../../ui';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../../hooks/useAuth';
import { SettingSection, SettingsGroup } from '../SettingFields';
import { useNotificationView, useSettingsActive, useSettingsFeedback, useSettingsRequest } from '../SettingsState';
import type { HomeLocation } from '../types';
import { NotificationReceipts } from './NotificationReceipts';
import { AndroidNotificationSettings } from './AndroidNotificationSettings';
import { formatSettingsTime, SettingsTimeRow } from './SettingsTimeRow';

const locationId = ({ latitude, longitude }: HomeLocation) => `${latitude}:${longitude}`;
const locationLabel = ({ name, admin1, country }: HomeLocation) => [...new Set([name, admin1, country].filter(Boolean))].join(' · ');

export function NotificationSettings() {
  const { owner, saved, draft, loading, pending, error, notice, readRequired, stale, retry } = useNotificationView();
  const request = useSettingsRequest();
  const { user } = useAuth();
  const active = useSettingsActive(), feedback = useSettingsFeedback();
  const navigation = useLocation();
  const [emailOpen, setEmailOpen] = useState(false), [emailError, setEmailError] = useState('');
  const [permissionPending, setPermissionPending] = useState(false), permissionLock = useRef(false);
  const emailRow = useRef<HTMLElement>(null), emailInput = useRef<HTMLInputElement>(null);
  const results = useRef(new Map<string, HomeLocation>());
  const disabled = loading || pending > 0 || !saved || readRequired || permissionPending;
  const zone = saved?.timezone;
  const digestTime = zone === 'Asia/Shanghai' ? '按北京时间发送。' : zone ? `按账号时区 ${zone} 发送。` : '按账号时区发送。';
  const registrationEmail = user?.email ?? '';
  const savedEmail = String(saved?.reminderEmail || '');
  const mailText = String(draft.reminderEmail ?? '');
  const defaultEmail = !savedEmail || savedEmail === registrationEmail;
  const address = mailText.trim() || registrationEmail;
  const confirmed = !readRequired && !loading && !!savedEmail && address === savedEmail;
  const location = draft.homeLocation as HomeLocation | null | undefined;

  // The shared store owns the last confirmed values. Only the visible section
  // knows which immediate control initiated a save or needs focus back.
  const prefix = useId();
  const controls = {
    enabled: prefix + 'daily', hour: 'setting-notifications-1fhsl', homeLocation: 'setting-notifications-jguncx',
    emailEnabled: prefix + 'mail', inAppEnabled: prefix + 'in-app', browserEnabled: prefix + 'browser',
    quietHoursEnabled: prefix + 'quiet', quietStart: prefix + 'start', quietEnd: prefix + 'end',
  };
  type Field = keyof typeof controls;
  const [field, setField] = useState<Field>();
  // A fresh read can disable or remove the time row. Return to its parent switch.
  const row = field === 'hour' && !saved?.enabled ? 'enabled'
    : (field === 'quietStart' || field === 'quietEnd') && !saved?.quietHoursEnabled
      ? 'quietHoursEnabled' : field;
  const control = row && controls[row];
  const restoring = useRef(false);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) return;
    restoring.current = false;
    setField(undefined);
    setEmailOpen(false);
  }, [active]);
  useLayoutEffect(() => {
    if (!active || !control || !restoring.current) return;
    // Native controls can lose focus while disabled. Respect a deliberate move.
    // Switch forwards id to its input. Target the visible switch or the row button.
    const trigger = document.querySelector<HTMLElement>(`[data-notification-switch="${control}"]`)
      ?? document.getElementById(control);
    const focused = document.activeElement;
    // While the picker closes it can still own focus during the first pending render.
    if (!loading && !pending) restoring.current = false;
    if (focused !== document.body && focused !== trigger && !result.current?.contains(focused)) return;
    if (!loading && !pending) {
      const target = readRequired ? result.current?.querySelector('button') : trigger;
      if (target !== focused) target?.focus();
    }
    result.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [active, control, loading, pending, readRequired]);

  const save = (key: Field, value: unknown, extra?: { minute: number }) => {
    const state = owner.snapshot();
    if (state.pending || state.loading || state.readRequired || !state.saved) return;
    setField(key);
    restoring.current = true;
    return owner.saveImmediate({ [key]: value, ...extra });
  };
  const response = (key: Field) => {
    if (key !== row || (!loading && !pending && !error && !notice)) return null;
    return <div className="settings-card-body" ref={result}>
      {loading || pending ? <p role="status" className="oui-help">{pending ? '正在保存…' : '正在重新读取…'}</p>
        : error ? <InlineNotice tone="danger" title={error}>
          {stale && <span>{stale}</span>}
          <Button variant="link"
            onFocus={() => { restoring.current = true; }}
            onBlur={() => { if (!owner.snapshot().loading) restoring.current = false; }}
            onClick={() => { restoring.current = true; void retry(); }}>重新读取</Button>
        </InlineNotice>
        : <p role="status" className="oui-help">{notice}</p>}
    </div>;
  };
  const saveTime = (value: string) => {
    const [hour, minute] = value.split(':').map(Number);
    void save('hour', hour, { minute });
  };
  const searchLocations = useCallback(async (query: string, signal: AbortSignal) => {
    if (query.length < 2 || isReminderEmail(query)) return [];
    const locations = await readWeatherLocations(request, query, signal);
    signal.throwIfAborted();
    const found = new Map(locations.map(location => [locationId(location), location]));
    results.current = found;
    return [...found].map(([value, place]) => ({ value, label: locationLabel(place) }));
  }, [request]);

  const closeEmail = () => {
    if (owner.snapshot().pending) return;
    owner.discard('reminderEmail');
    setEmailError('');
    setEmailOpen(false);
  };
  const submitEmail = async () => {
    if (disabled || confirmed || owner.snapshot().pending) return;
    // This API accepts a valid address only. The account's email is the effective default.
    if (!isReminderEmail(address)) { setEmailError('请输入有效的邮箱地址。'); emailInput.current?.focus(); return; }
    setEmailError('');
    setField(undefined);
    if (await owner.save(['reminderEmail'], { reminderEmail: address }, 'input')) setEmailOpen(false);
    else {
      const latest = owner.snapshot();
      setEmailError(latest.readRequired ? '' : latest.error || '邮箱保存失败，请重试。');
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
    await save('browserEnabled', value);
  };

  return <SettingSection id="notifications" bare title="通知与提醒" description="选择提醒方式和接收时间。">
    {!field && loading && <LoadingState label="加载通知设置中…" />}
    {!field && error && <ErrorState title="通知设置需要核对" description={error + stale} onRetry={() => void retry()} />}
    {!field && notice && <InlineNotice title={notice} />}
    <div className="settings-group-stack settings-notification-groups">
      <SettingsGroup title="每日摘要">
        <SettingRow compact id="setting-notifications-aqnlsu" label="每日提醒" description="每天发送日程摘要。">
          <Switch data-setting-focus data-notification-switch={controls.enabled} label="开启每日提醒" checked={!!draft.enabled} disabled={disabled}
            onCheckedChange={enabled => void save('enabled', enabled)} />
        </SettingRow>
        {response('enabled')}
        <SettingsTimeRow id={controls.hour} label="提醒时间" pickerLabel="每日提醒时间"
          description={draft.enabled ? digestTime : '开启每日提醒后可设置时间。'}
          value={formatSettingsTime(draft.hour ?? 8, draft.minute ?? 0)} disabled={disabled || !draft.enabled} onSave={saveTime} />
        {response('hour')}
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
            if (next !== undefined) void save('homeLocation', next);
          }}
          trigger={<SettingRow id={controls.homeLocation} label="常驻城市" value={location?.name ?? '未设置'}
            description="用于每日天气和未指定地点的天气查询。" />} />
        {response('homeLocation')}
      </SettingsGroup>
      <SettingsGroup title="日报">
        <SettingRow label="日报偏好" description="管理日报接收和阅读偏好。" to="/settings/reports?settings=setting-notifications-1ov9hhr" state={navigation.state} />
      </SettingsGroup>
      <SettingsGroup title="提醒渠道与免打扰" id="setting-notifications-1q1t6v5" description="免打扰结束后补发提醒，高优先级日程邮件照常发送。">
        <SettingRow compact label="邮件通知">
          <Switch data-setting-focus data-notification-switch={controls.emailEnabled} label="邮件通知" checked={draft.emailEnabled !== false} disabled={disabled}
            onCheckedChange={emailEnabled => void save('emailEnabled', emailEnabled)} />
        </SettingRow>
        {response('emailEnabled')}
        <SettingRow compact label="站内通知">
          <Switch data-notification-switch={controls.inAppEnabled} label="站内通知" checked={draft.inAppEnabled !== false} disabled={disabled}
            onCheckedChange={inAppEnabled => void save('inAppEnabled', inAppEnabled)} />
        </SettingRow>
        {response('inAppEnabled')}
        <SettingRow compact label="浏览器前台通知" description={browserPermission === 'denied' ? '浏览器已阻止通知，可在浏览器的站点设置中调整权限。' : undefined}>
          <Switch data-notification-switch={controls.browserEnabled} label="浏览器前台通知" checked={draft.browserEnabled !== false} disabled={disabled} onCheckedChange={value => void changeBrowser(value)} />
        </SettingRow>
        {response('browserEnabled')}
        {draft.browserEnabled !== false && browserPermission === 'default' && <SettingRow label="授权此浏览器" disabled={disabled}
          loading={permissionPending} onPress={() => void authorizeBrowser()} />}
        <SettingRow compact id="setting-notifications-1tv1uzi" label="免打扰时段">
          <Switch data-setting-focus data-notification-switch={controls.quietHoursEnabled} label="免打扰时段" checked={!!draft.quietHoursEnabled} disabled={disabled}
            onCheckedChange={quietHoursEnabled => void save('quietHoursEnabled', quietHoursEnabled)} />
        </SettingRow>
        {response('quietHoursEnabled')}
        {saved?.quietHoursEnabled && <>
          <SettingsTimeRow id={controls.quietStart} label="开始时间" pickerLabel="免打扰开始时间" value={draft.quietStart ?? '22:00'} disabled={disabled}
            onSave={quietStart => void save('quietStart', quietStart)} />
          {response('quietStart')}
          <SettingsTimeRow id={controls.quietEnd} label="结束时间" pickerLabel="免打扰结束时间" value={draft.quietEnd ?? '08:00'} disabled={disabled}
            onSave={quietEnd => void save('quietEnd', quietEnd)} />
          {response('quietEnd')}
        </>}
        <NotificationReceipts key={user?.role} />
      </SettingsGroup>
      <AndroidNotificationSettings />
    </div>
    <Dialog open={active && emailOpen} title="编辑接收邮箱" onOpenChange={next => { if (!next) closeEmail(); }} busy={pending > 0}
      initialFocus={emailInput} returnFocus={emailRow} description="清空后将使用注册邮箱接收。"
      footer={<>
        {readRequired && <Button disabled={loading} aria-label="重新读取通知设置" onClick={() => {
          setEmailError('');
          emailInput.current?.focus();
          void retry();
        }}>重新读取</Button>}
        <Button disabled={pending > 0} onClick={closeEmail}>取消</Button>
        <Button variant="primary" type="submit" form="settings-notification-email-form" disabled={disabled || confirmed}
          loading={pending > 0}>保存邮箱</Button>
      </>}>
      <form id="settings-notification-email-form" noValidate onSubmit={event => { event.preventDefault(); void submitEmail(); }}>
        <FormField id="settings-reminder-email" label="提醒收件邮箱" hint={confirmed ? '已与当前接收邮箱一致。' : undefined}
          error={readRequired ? error + stale : emailError || undefined}>
          <Input ref={emailInput} id="settings-reminder-email" type="email" autoComplete="email"
            value={defaultEmail && mailText === savedEmail ? '' : mailText} disabled={pending > 0}
            aria-invalid={!!emailError || undefined} aria-describedby={emailError || readRequired || confirmed ? 'settings-reminder-email-description' : undefined}
            onChange={event => { owner.change('reminderEmail', event.target.value); setEmailError(''); }} placeholder={registrationEmail} />
        </FormField>
      </form>
    </Dialog>
  </SettingSection>;
}
