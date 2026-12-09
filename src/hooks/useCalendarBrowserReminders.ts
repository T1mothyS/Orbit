import { useEffect } from 'react';
import { webNotificationPermission } from '../services/browser-notification-permission';
import type { Schedule } from '../components/calendar/schedule-types';

/** Preserve explicit calendar alerts while the calendar is open. Each refresh replaces the previous timers. */
export function useCalendarBrowserReminders(schedules: Schedule[], authHeaders: () => HeadersInit) {
  useEffect(() => {
    if (!schedules.some(item => item.reminders?.length) || !webNotificationPermission()) return;
    const timers = new Set<number>();
    let request: AbortController | undefined;
    const clear = () => {
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
    const refresh = async () => {
      clear();
      request?.abort();
      const controller = new AbortController();
      request = controller;
      if (webNotificationPermission() !== 'granted') return;
      try {
        const response = await fetch('/api/notification-preferences', { headers: authHeaders(), signal: controller.signal });
        if (!response.ok) return;
        const { preference } = await response.json();
        if (controller.signal.aborted || preference?.browserEnabled === false) return;
        for (const item of schedules) {
          const minutes = Number(item.reminders?.[0]);
          if (!Number.isFinite(minutes) || minutes <= 0 || item.is_completed || item.is_unscheduled) continue;
          const delay = Date.parse(item.start_time) - minutes * 60_000 - Date.now();
          if (!(delay > 0 && delay < 86_400_000)) continue;
          const timer = window.setTimeout(() => {
            timers.delete(timer);
            if (webNotificationPermission() !== 'granted') return;
            try {
              new Notification(item.title, {
                body: `${minutes} 分钟后开始${item.location ? ' · ' + item.location : ''}`,
                icon: '/favicon.ico',
                tag: `orbit-calendar:${item.id}:${item.start_time}:${minutes}`,
              });
            } catch { /* Some browser contexts expose the API without supporting this constructor. */ }
          }, delay);
          timers.add(timer);
        }
      } catch { /* A later focus or preference update will retry. */ }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('orbit:data-change', refresh);
    return () => {
      request?.abort();
      clear();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('orbit:data-change', refresh);
    };
  }, [schedules, authHeaders]);
}
