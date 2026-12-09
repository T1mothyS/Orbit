import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../../../hooks/useAuth';
import { isAndroid } from '../../../services/android-bridge';
import { Accordion, AccordionItem, Button, ExternalLink, InlineNotice, SegmentedControl, TextLink } from '../../../ui';
import { SettingRow, SettingsGroup } from '../SettingFields';
import { AndroidNotificationRecords } from './AndroidNotificationRecords';
import { useAndroidNotificationBridge } from './useAndroidNotificationBridge';

const modes = [{ value: 'exact', label: '精确提醒' }, { value: 'inexact', label: '非精确提醒' }] as const;

export function AndroidNotificationDiagnostics() {
  const { user } = useAuth(), location = useLocation();
  const bridge = useAndroidNotificationBridge(isAndroid());
  const { android, native, cloud, cloudError, diagnostics, canTest, localAllowed, fcmAllowed, busy, action, method } = bridge;
  const [mode, setMode] = useState<'exact' | 'inexact'>('exact');

  if (!android) return <InlineNotice tone="warning" title="请在 Orbit Android 客户端中使用通知诊断">
    <TextLink to="/settings/notifications" state={location.state}>返回通知与提醒</TextLink>
  </InlineNotice>;
  if (!native) return bridge.nativeError ? <div className="settings-stack">
    <InlineNotice tone="danger" title="无法读取手机通知状态">{bridge.error || bridge.nativeError}</InlineNotice>
    <div><Button loading={action === 'status'} onClick={() => void method('status')}>重新读取</Button></div>
  </div> : <p className="settings-help" role="status">正在读取手机状态…</p>;
  if (!canTest) return <InlineNotice tone="warning" title="当前客户端不支持通知诊断">
    更新 Orbit Android 客户端后可使用常驻通知测试。
  </InlineNotice>;

  const exact = mode === 'exact';
  const exactDenied = exact && !native.exactAlarmPermission;
  const localHint = !native.notificationPermission ? '请先在通知与提醒中开启系统通知。'
    : diagnostics?.localChannelEnabled === false ? '请先在通知与提醒中开启本地提醒类别。'
    : exactDenied ? '精确提醒需要「闹钟和提醒」权限。你也可以切换为非精确提醒。' : null;

  return <div className="settings-group-stack settings-notification-groups" aria-label="Android 通知诊断">
    <SettingsGroup title="本地提醒测试" footer="每次安排会替换前一次；手机重启后需重新安排，强行停止也可能取消预约。">
      <div className="settings-card-body settings-stack">
        <p className="settings-help">安排一分钟后的提醒，可锁屏或断网测试。</p>
        <div className="settings-diagnostic-mode">
          <SegmentedControl label="本地提醒测试方式" options={modes} value={mode} disabled={busy} onChange={setMode} />
        </div>
        <div className="settings-diagnostic-actions">
          <Button variant="primary" disabled={busy || !localAllowed || exactDenied} loading={action === 'scheduleLocal'}
            aria-describedby={localHint ? 'android-local-test-permission' : undefined}
            onClick={() => void method('scheduleLocal', { exact })}>开始测试</Button>
          <Button variant="secondary" disabled={busy || !native.pendingLocal} loading={action === 'cancelLocal'}
            onClick={() => void method('cancelLocal')}>取消测试</Button>
        </div>
        {localHint && <p className="settings-help" id="android-local-test-permission" role="status">{localHint}</p>}
        <div className="settings-status" role="status">
          <strong>{native.pendingLocal ? `${native.pendingLocal.exact ? '精确' : '非精确'}测试待触发：${new Date(native.pendingLocal.dueAt).toLocaleTimeString()}`
            : '当前没有待触发的测试'}</strong>
          <p className="settings-help">{bridge.localResult}</p>
        </div>
      </div>
      {diagnostics && <SettingRow label="离线测试面板" disabled={busy} onPress={() => void method('openLocalDiagnostics')} />}
    </SettingsGroup>
    <SettingsGroup title="远程推送">
      <div className="settings-card-body settings-card-summary">
        <div className="settings-card-copy">
          <h3>谷歌推送 FCM</h3>
          <p className="settings-help">联网后发送一条测试通知。</p>
        </div>
        <Button variant="secondary" loading={action === 'sendTest'}
          disabled={busy || Boolean(cloudError) || !cloud?.configured || !native.fcmConfigured || !native.fid || !fcmAllowed}
          onClick={() => void bridge.sendTest()}>发送测试</Button>
      </div>
      <SettingRow label="服务端" value={bridge.result} />
      <SettingRow label="设备回调" value={bridge.fcmResult} />
      <div className="settings-card-body settings-card-divider settings-status" role="status">
        <p className="settings-help">{bridge.registrationSummary}</p>
        {bridge.googleSummary && <p className="settings-help">{bridge.googleSummary}</p>}
        <p className="settings-help">{bridge.cloudSummary}</p>
        {native.pendingRevocations > 0 && <p className="settings-help">待补偿解绑 {native.pendingRevocations} 项</p>}
      </div>
      <SettingRow label="刷新注册状态" trailingIcon={<RefreshCw size={18} />} disabled={busy} loading={action === 'refresh'}
        onPress={() => void bridge.refreshRegistration()} />
      <Accordion className="settings-card-divider">
        <AccordionItem title="无谷歌服务设备说明">
          <p className="settings-help">本地测试可用来检查权限和后台唤醒。谷歌推送还需要设备能连接 Google。荣耀系统推送需另行申请服务，并登记包名和签名指纹。</p>
          <ExternalLink href="https://developer.honor.com/cn/doc/guides/101074">查看荣耀 Push 申请条件</ExternalLink>
        </AccordionItem>
      </Accordion>
    </SettingsGroup>
    {user && <AndroidNotificationRecords key={user.id} accountId={user.id} summary={[
      `Orbit Android ${native.version ?? '未知'}${diagnostics ? ` · Android API ${diagnostics.androidApi}` : ''}`,
      bridge.permissionSummary, bridge.channelSummary, bridge.googleSummary, bridge.registrationSummary, bridge.cloudSummary,
      native.reminderSync ? `本地提醒 ${native.reminderSync.count} 条 · ${native.reminderSync.result} · 最近同步 ${native.reminderSync.lastSyncAt ? new Date(native.reminderSync.lastSyncAt).toLocaleString() : '尚未同步'}` : '',
      bridge.localResult, bridge.result, `手机回调：${bridge.fcmResult}`,
    ].filter(Boolean)} />}
    {bridge.error && <p className="orbit-inline-error" role="alert">{bridge.error}</p>}
  </div>;
}
