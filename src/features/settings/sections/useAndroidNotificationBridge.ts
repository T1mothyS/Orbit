import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../hooks/useAuth';
import { androidCall, isAndroid, syncAndroid, type AndroidStatus } from '../../../services/android-bridge';
import { useSettingsRequest } from '../SettingsState';

interface PushTest {
  status: string;
  error?: string | null;
  createdAt: string;
}
interface CloudStatus {
  enabled: boolean;
  configured: boolean;
  scannerEnabled: boolean;
  devices: { id: string; lastTest: PushTest | null }[];
}

export const allowed = (value: boolean) => value ? '已开启' : '未开启';
const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

function describeTest(test: PushTest | null | undefined) {
  if (!test) return '尚未发起服务端测试';
  const state = test.status === 'sent' ? '服务端已接受，等待真机观察'
    : test.status === 'failed' ? '发送失败'
    : test.status === 'suppressed' ? '测试已失效'
    : '等待发送';
  const code = test.error && /^[a-z][a-z_/-]{0,79}$/.test(test.error) ? ' · ' + test.error : '';
  return `FCM：${state}${code} · ${new Date(test.createdAt).toLocaleString()}`;
}

export function useAndroidNotificationBridge(active: boolean) {
  const settingsFetch = useSettingsRequest();
  const { user } = useAuth();
  const android = isAndroid();
  const [native, setNative] = useState<AndroidStatus | null>(null);
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const [lastSent, setLastSent] = useState<{ deviceId: string; test: PushTest } | null>(null);
  const [nativeError, setNativeError] = useState('');
  const [cloudError, setCloudError] = useState('');
  const [error, setError] = useState('');
  const [action, setAction] = useState<string | null>(null);

  const readCloud = useCallback(async (signal?: AbortSignal) => {
    const response = await settingsFetch('/api/android-push', { signal });
    if (!response.ok) throw new Error('服务端通知状态暂不可用，请联网后重试。');
    const status: CloudStatus = await response.json();
    if (!signal?.aborted) {
      setCloud(status);
      setCloudError('');
    }
  }, [settingsFetch]);

  useEffect(() => {
    if (!active) return;
    let request: AbortController | undefined;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      if (android) void androidCall('status').then(status => {
        if (controller.signal.aborted) return;
        setNative(status);
        setNativeError('');
      }).catch(err => {
        if (controller.signal.aborted) return;
        setNative(null);
        setNativeError(errorText(err, '读取手机通知状态失败。'));
      });
      void readCloud(controller.signal).catch(() => {
        if (!controller.signal.aborted) setCloudError('服务端通知状态暂不可用，请联网后重试。');
      });
    };
    refresh();
    const syncStatus = android ? window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void androidCall('status').then(status => {
        if (request && !request.signal.aborted) { setNative(status); setNativeError(''); }
      }).catch(() => undefined);
    }, 3000) : undefined;
    window.addEventListener('focus', refresh);
    window.addEventListener('orbit:android-state', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request?.abort();
      if (syncStatus !== undefined) window.clearInterval(syncStatus);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('orbit:android-state', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, android, readCloud]);

  const act = async (name: string, operation: () => Promise<void>) => {
    if (action) return;
    setAction(name);
    setError('');
    try {
      await operation();
    } catch (err) {
      setError(errorText(err, '通知操作失败。'));
    } finally {
      setAction(null);
    }
  };
  const method = (name: string, params: Record<string, unknown> = {}) => act(name, async () => {
    setNative(await androidCall(name, params));
    setNativeError('');
  });
  const refreshRegistration = () => act('refresh', async () => {
    setNative(await syncAndroid());
    setNativeError('');
    await readCloud();
  });
  const sendTest = () => act('sendTest', async () => {
    const status = await syncAndroid();
    setNative(status);
    if (!status.binding || !status.fid) throw new Error('请先完成谷歌推送注册和设备绑定。');
    const deviceId = status.binding.id;
    const createdAt = new Date().toISOString();
    const response = await settingsFetch(`/api/android-push/devices/${encodeURIComponent(deviceId)}/test`, { method: 'POST' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '谷歌推送测试失败。');
    setLastSent({ deviceId, test: { status: result.status, error: result.error, createdAt } });
  });

  const syncReminders = () => act('syncReminders', async () => {
    await syncAndroid();
    setNative(await androidCall('syncReminders'));
    setNativeError('');
  });
  const setEnabled = (enabled: boolean) => act('preferences', async () => {
    const response = await settingsFetch('/api/android-push/preferences', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
    });
    if (!response.ok) throw new Error('手机提醒设置保存失败。');
    await readCloud();
    window.dispatchEvent(new Event('orbit:data-change'));
  });

  const diagnostics = native?.notificationDiagnostics;
  const canTest = Boolean(diagnostics || native?.developerTools);
  const localAllowed = native?.notificationPermission && diagnostics?.localChannelEnabled !== false;
  const fcmAllowed = native?.notificationPermission && diagnostics?.fcmChannelEnabled !== false && diagnostics?.googlePlayAvailable !== false;
  const deviceId = native?.binding && native.binding.accountId === user?.id ? native.binding.id : undefined;
  const serverTest = cloud?.devices.find(device => device.id === deviceId)?.lastTest;
  const actionTest = lastSent?.deviceId === deviceId ? lastSent?.test : undefined;
  const result = describeTest(actionTest && (!serverTest || actionTest.createdAt > serverTest.createdAt) ? actionTest : serverTest);
  const permissionSummary = native ? `系统通知：${allowed(native.notificationPermission)}${canTest ? ` · 精确闹钟：${allowed(native.exactAlarmPermission)}` : ''}` : '正在读取手机状态…';
  const channelSummary = diagnostics ? `本地测试类别：${allowed(diagnostics.localChannelEnabled)} · 谷歌推送类别：${allowed(diagnostics.fcmChannelEnabled)}` : '';
  const googleSummary = diagnostics ? `Google Play 服务：${diagnostics.googlePlayAvailable ? '可用' : '缺失、停用或需更新'}` : '';
  const registrationState = native?.fcmConfigured ? (deviceId && native.fid ? '已注册' : native.fcmState) : '客户端未配置';
  const registrationSummary = native ? `FCM：${registrationState} · 设备：${deviceId ? '已绑定' : '未绑定'}` : '';
  const cloudSummary = cloudError || (cloud ? `服务端 FCM：${cloud.configured ? '已配置' : '未配置'} · 正式推送：${cloud.enabled ? '账号已开启' : '账号未开启'}${cloud.enabled && !cloud.scannerEnabled ? '，服务端扫描未启用' : ''}` : '正在读取服务端状态…');
  const localResult = native?.localResult || '尚未安排本地测试';
  const fcmResult = deviceId && native?.fcmResult ? native.fcmResult : '未记录';

  return {
    android, native, cloud, diagnostics, bound: Boolean(deviceId), canTest, localAllowed, fcmAllowed, nativeError, cloudError, error,
    action, busy: Boolean(action), result, fcmResult, localResult, registrationSummary, googleSummary,
    cloudSummary, permissionSummary, channelSummary, method, refreshRegistration, syncReminders, sendTest, setEnabled,
  };
}
