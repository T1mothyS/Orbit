import type { AndroidStatus } from '../../../services/android-bridge';

export function reminderHealth(native: AndroidStatus, now: number, enabled: boolean | undefined, bound: boolean) {
  const checks: string[] = [];
  const diagnostics = native.notificationDiagnostics;
  const sync = native.reminderSync;
  if (enabled === false) checks.push('此账号的 Android 手机提醒已关闭。');
  if (enabled === undefined) checks.push('暂时无法确认账号提醒开关，请联网后核实。');
  if (!native.notificationPermission) checks.push('请开启系统通知，否则提醒无法显示。');
  if (!native.exactAlarmPermission) checks.push('请允许「闹钟和提醒」。当前使用系统时间窗口，可能延迟。');
  if (diagnostics?.urgentChannelEnabled === false) checks.push('请开启「强提醒」通知类别。');
  else if (diagnostics?.urgentChannelEnabled !== true) checks.push('当前客户端无法检查强提醒类别，请在系统设置中核实。');
  else if (diagnostics.urgentAudible === false) checks.push('强提醒类别可能静音，请检查铃声和通知重要程度。');
  if (diagnostics?.fcmChannelEnabled === false) checks.push('普通提醒使用「推送通知」类别，请开启该类别。');
  if (!sync) checks.push('当前客户端未提供本地同步状态。');
  else if (!bound || !sync.accessExpiresAt || sync.accessExpiresAt <= now) checks.push('本机同步授权无效，请联网后重新同步。');
  else if (!sync.lastSyncAt || sync.result.includes('失败') || now - sync.lastSyncAt > 24 * 60 * 60_000) {
    checks.push('本地提醒未同步、同步失败或已超过一天，请立即同步。');
  }
  const boot = diagnostics?.bootReceived;
  return {
    checks,
    boot: boot === true ? '本次开机已收到系统启动广播。'
      : boot === false ? '本次开机尚未记录启动广播，首次安装或更新后也可能如此。'
        : '当前客户端无法核实本次开机广播。',
  };
}
