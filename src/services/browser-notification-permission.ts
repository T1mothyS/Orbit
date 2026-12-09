import { isAndroid } from './android-bridge';

export function webNotificationPermission(): NotificationPermission | undefined {
  if (isAndroid() || !window.isSecureContext || typeof window.Notification !== 'function') return;
  return window.Notification.permission;
}

/** Orbit uses non-persistent notifications, which most mobile browsers cannot display. */
export function foregroundNotificationPermission(): NotificationPermission | undefined {
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return;
  const permission = webNotificationPermission();
  return typeof window.Notification?.requestPermission === 'function' ? permission : undefined;
}
