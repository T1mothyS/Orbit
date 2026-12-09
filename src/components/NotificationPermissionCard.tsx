import { useEffect, useState } from 'react';
import { Bell, X } from 'lucide-react';
import { Button, IconButton } from '../ui';
import { androidCall, isAndroid } from '../services/android-bridge';
import { foregroundNotificationPermission } from '../services/browser-notification-permission';

type Notice = 'android' | 'default' | 'denied';

function readDismissed(key: string) {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

export function NotificationPermissionCard({ accountId, open, onOpenSettings }: {
  accountId: string; open: boolean; onOpenSettings: () => void;
}) {
  const android = isAndroid();
  const key = `orbit.notification-permission-dismissed.${android ? 'android' : 'web'}.${accountId}`;
  const [dismissed, setDismissed] = useState(() => readDismissed(key));
  const [notice, setNotice] = useState<Notice>();

  useEffect(() => {
    if (!open || dismissed) return;
    let active = true, revision = 0;
    const refresh = () => {
      const current = ++revision;
      if (!android) {
        const status = foregroundNotificationPermission();
        setNotice(status === 'default' || status === 'denied' ? status : undefined);
        return;
      }
      void androidCall('status').then(status => {
        if (active && current === revision) setNotice(status.notificationPermission === false ? 'android' : undefined);
      }).catch(() => { if (active && current === revision) setNotice(undefined); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('orbit:android-state', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('orbit:android-state', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [android, open, dismissed]);

  if (!open || dismissed || !notice) return null;
  const title = notice === 'android' ? '手机通知未开启' : notice === 'denied' ? '浏览器已阻止通知' : '浏览器通知尚未授权';
  const description = notice === 'android' ? '允许系统通知后，这台手机可以显示 Orbit 提醒。'
    : notice === 'denied' ? '如需接收提醒，请在浏览器的站点设置中允许通知。'
    : '启用后，此浏览器可在 Orbit 页面运行时提示提醒。';

  return <section className="account-notification-notice" aria-labelledby="account-notification-title">
    <Bell size={18} aria-hidden="true" />
    <div className="account-notification-copy">
      <h3 id="account-notification-title">{title}</h3>
      <p>{description}</p>
      <Button variant="quiet" tone="brand" onClick={onOpenSettings}>前往设置</Button>
    </div>
    <IconButton label="关闭通知权限提示" variant="quiet" onClick={() => {
      try { localStorage.setItem(key, '1'); } catch { /* Keep the current session dismissed. */ }
      setDismissed(true);
    }}><X size={18} aria-hidden="true" /></IconButton>
  </section>;
}
