import { RefreshCw } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { Button, StatusIndicator, Switch } from '../../../ui';
import { SettingRow, SettingsGroup } from '../SettingFields';
import { useSettingsActive } from '../SettingsState';
import { reminderHealth } from './reminderHealth';
import { WeeklySettings } from './WeeklySettings';
import { allowed, useAndroidNotificationBridge } from './useAndroidNotificationBridge';

export function AndroidNotificationSettings() {
  const location = useLocation();
  const bridge = useAndroidNotificationBridge(useSettingsActive());
  const { android, native, cloud, diagnostics, canTest, nativeError, cloudError, cloudSummary, busy, action, method } = bridge;
  const sync = native?.reminderSync;
  const health = native && reminderHealth(native, Date.now(), cloudError ? undefined : cloud?.enabled, bridge.bound);
  const syncTone = sync?.result.includes('失败') ? 'danger'
    : sync?.lastSyncAt && sync.count > 0 && sync.result === '本地提醒同步完成' ? 'success' : 'neutral';

  return <>
    <SettingsGroup title="周报与手机提醒">
      <WeeklySettings />
      <div aria-label="Android 手机提醒设置">
        <SettingRow compact id="android-push-enabled" label="Android 手机提醒" description={<>
          在 Orbit Android 应用里开启手机提醒。
          {android || cloudError ? <span className="settings-android-status" role="status">{cloudSummary}</span> : <>
            {!cloud?.configured && <span className="settings-android-status">手机通知暂不可用。</span>}
            {cloud?.enabled && !cloud.scannerEnabled && <span className="settings-android-status">当前暂停发送事项提醒。</span>}
          </>}
        </>}>
          <Switch data-setting-focus label="Android 手机提醒" checked={cloud?.enabled ?? false}
            disabled={busy || !cloud || Boolean(cloudError)} onCheckedChange={value => void bridge.setEnabled(value)} />
        </SettingRow>
        {!android && <p className="settings-device-footer" role="status">当前设备：Web</p>}
      </div>
    </SettingsGroup>
    {android && <>
      {health && <SettingsGroup title="提醒健康检查" footer="同步条数是本机记录，无法证明系统闹钟仍有效或一定响铃。">
        <div className="settings-card-body settings-sync-summary">
          <div role="status">
            {health.checks.length ? health.checks.map(issue => <p key={issue}>{issue}</p>) : <p>已检查的通知权限和同步状态未发现异常。</p>}
            <p className="settings-help">{health.boot}</p>
          </div>
          <details>
            <summary>需手动确认 · 荣耀自启动设置</summary>
            <p>打开手机设置，搜索「应用启动管理」或「启动管理」，找到正在使用的 Orbit。关闭自动管理，选择手动管理并允许自启动。</p>
            <p>无需为此打开关联启动或后台活动。重启并首次解锁后，可用一条测试提醒核验。若没有到达，请打开 Orbit 并立即同步。</p>
            <p className="settings-help">应用无法读取或更改厂商的自启动开关。电池优化与自启动是不同设置。</p>
          </details>
        </div>
      </SettingsGroup>}
      <SettingsGroup title="系统权限" id="android-notification-permission"
        footer={sync && !native?.exactAlarmPermission ? '未授权精确闹钟，手机仍会安排提醒，系统可能延后展示。' : undefined}>
        <SettingRow label="系统通知" value={native ? allowed(native.notificationPermission) : nativeError ? '查看' : '读取中…'}
          disabled={busy || (!native && !nativeError)} onPress={() => void method('permission')} />
        {canTest && (!diagnostics || diagnostics.androidApi >= 31) && <SettingRow label="闹钟和提醒"
          value={native ? allowed(native.exactAlarmPermission) : '查看'} disabled={busy} onPress={() => void method('exactPermission')} />}
        {sync && <SettingRow label="电池优化" value={sync.batteryUnrestricted ? '不受限制' : '受系统管理'}
          disabled={busy} onPress={() => void method('batterySettings')} />}
        {nativeError && <p className="settings-card-body orbit-inline-error" role="alert">{nativeError}</p>}
      </SettingsGroup>
      {(diagnostics || sync) && <SettingsGroup title="通知类别">
        {diagnostics && <>
          <SettingRow label="本地提醒" value={allowed(diagnostics.localChannelEnabled)} disabled={busy}
            onPress={() => void method('notificationChannel', { kind: 'local' })} />
          <SettingRow label="推送通知" value={allowed(diagnostics.fcmChannelEnabled)} disabled={busy}
            onPress={() => void method('notificationChannel', { kind: 'fcm' })} />
        </>}
        {sync && <SettingRow label="强提醒" value={diagnostics?.urgentChannelEnabled == null ? '查看' : allowed(diagnostics.urgentChannelEnabled)} disabled={busy} onPress={() => void method('notificationChannel', { kind: 'urgent' })} />}
      </SettingsGroup>}
      {sync && <SettingsGroup title="本地提醒同步" footer="同步未来 14 天的提醒，断网时仍可触发已同步的事项。">
        <div className="settings-card-body settings-sync-summary">
          <div className="settings-card-summary">
            <div className="settings-sync-count" role="status"><strong>{sync.count}</strong> 条</div>
            <Button variant="quiet" tone="brand" leadingIcon={<RefreshCw size={16} aria-hidden="true" />}
              disabled={busy} loading={action === 'syncReminders'} onClick={() => void bridge.syncReminders()}>立即同步</Button>
          </div>
          <StatusIndicator label={sync.result} tone={syncTone} role="status" />
          <p className="settings-help">最近同步：{sync.lastSyncAt > 0 ? new Date(sync.lastSyncAt).toLocaleString() : '尚未同步'}</p>
          {sync.lastOutcome && <p className="settings-help" role="status">
            {sync.lastOutcomeAt ? new Date(sync.lastOutcomeAt).toLocaleString() + ' · ' : ''}{sync.lastOutcome}
          </p>}
        </div>
      </SettingsGroup>}
      {(canTest || native) && <SettingsGroup title="高级" id={canTest ? undefined : 'android-notification-diagnostics'}
        footer={canTest ? undefined : '更新 Orbit Android 客户端后可使用常驻通知测试。'}>
        {canTest ? <SettingRow id="android-notification-diagnostics" label="通知诊断" description="测试本地提醒与推送服务"
          to="/settings/notifications/diagnostics" state={location.state} /> : <>
          <SettingRow label="刷新注册状态" trailingIcon={<RefreshCw size={18} />} disabled={busy} loading={action === 'refresh'}
            onPress={() => void bridge.refreshRegistration()} />
          <p className="settings-card-body settings-help settings-card-divider" role="status">
            {bridge.registrationSummary}{native?.pendingRevocations ? ` · 待补偿解绑 ${native.pendingRevocations} 项` : ''}
          </p>
        </>}
      </SettingsGroup>}
    </>}
    {bridge.error && <p className="orbit-inline-error" role="alert">{bridge.error}</p>}
  </>;
}
