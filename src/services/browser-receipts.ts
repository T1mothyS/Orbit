import { webNotificationPermission } from './browser-notification-permission';

interface Popup {
  id: string;
  userId?: string;
  title: string;
  body: string;
  browserRevision?: string;
}

type Observation = { event: 'issued' | 'displayed' | 'viewed' | 'error'; observationId: string };
type Report = { id: string; observation?: Observation; expires: number; active: boolean };
const minute = 60_000;
const url = (id: string) => '/api/notifications/' + encodeURIComponent(id);

export function watchBrowserNotifications(
  owner: string, headers: () => Record<string, string>, current: () => boolean,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const pending = new Map<string, Report>();
  const windows = new Map<string, Notification>();
  const issued = new Map<string, number>();
  const live = () => !signal.aborted && current();
  const permitted = () => live() && webNotificationPermission() === 'granted';
  let busy = false;

  // An acknowledgement can be lost after the constructor returns. Repeat the
  // same observation, never the native call, even if the next GET omits it.
  async function flush(key: string, report: Report) {
    if (!live() || report.active) return;
    if (report.expires <= Date.now()) { pending.delete(key); return; }
    report.active = true;
    try {
      const response = await fetch(url(report.id) + (report.observation ? '/browser' : '/read'), {
        method: 'POST', signal,
        headers: report.observation ? { ...headers(), 'Content-Type': 'application/json' } : headers(),
        body: report.observation && JSON.stringify(report.observation),
      });
      if (response.ok || [400, 401, 403, 404, 409].includes(response.status)) pending.delete(key);
    } catch {
      // A later focus or timer can still confirm this report for the same login.
    } finally { report.active = false; }
  }

  function report(id: string, observation?: Observation) {
    if (!live()) return;
    const key = JSON.stringify([id, observation?.observationId, observation?.event]);
    if (pending.has(key)) return;
    const item = { id, observation, expires: Date.now() + 15 * minute, active: false };
    pending.set(key, item);
    void flush(key, item);
  }

  async function present(item: Popup) {
    if (!permitted() || issued.has(item.id) || (item.userId && item.userId !== owner)) return;
    let observationId: string | undefined;
    if (item.browserRevision !== undefined) {
      const start = Date.now();
      const monotonic = performance.now();
      const grant = await fetch(url(item.id) + '/browser', {
        method: 'POST', signal, headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'received', revision: item.browserRevision }),
      });
      if (!grant.ok) return;
      const data = await grant.json();
      // Charge the whole round trip against the shorter server budget. A clock
      // correction or a suspended tab must not extend the original popup window.
      const elapsed = Math.max(Date.now() - start, performance.now() - monotonic);
      if (!permitted() || !Number.isInteger(data.validForMs) || data.validForMs <= 0 ||
          data.validForMs > minute || elapsed >= data.validForMs ||
          typeof data.observationId !== 'string' || !data.observationId) return;
      observationId = data.observationId;
    }

    const observe = (event: Observation['event']) => {
      if (observationId) report(item.id, { observationId, event });
    };
    let popup: Notification;
    try {
      popup = new Notification(item.title, { body: item.body, tag: item.id });
    } catch {
      observe('error');
      return;
    }
    issued.set(item.id, Date.now() + 15 * minute);
    windows.set(item.id, popup);
    popup.onshow = () => observe('displayed');
    popup.onerror = () => observe('error');
    popup.onclick = () => {
      if (!live()) return;
      observe('viewed');
      window.focus();
    };
    popup.onclose = () => windows.delete(item.id);
    if (observationId) observe('issued');
    else report(item.id); // A previous server only knows the read acknowledgement.
  }

  async function poll() {
    if (!live() || busy) return;
    busy = true;
    try {
      for (const [key, item] of pending) void flush(key, item);
      for (const [id, expires] of issued) {
        if (expires > Date.now()) continue;
        issued.delete(id);
        windows.get(id)?.close?.();
        windows.delete(id);
      }
      if (!permitted()) return;
      const response = await fetch('/api/notifications?popup=1', { headers: headers(), signal, cache: 'no-store' });
      if (!response.ok) return;
      const { popups = [] } = await response.json();
      for (const item of popups) {
        if (!permitted()) break;
        try { await present(item); } catch { /* No delivery without an acknowledged grant. */ }
      }
    } catch {
      // A failed read does not acknowledge any notification.
    } finally { busy = false; }
  }

  function stop() {
    controller.abort();
    window.clearInterval(timer);
    window.removeEventListener('focus', poll);
    window.removeEventListener('storage', sessionChanged);
    for (const popup of windows.values()) popup.close?.();
    windows.clear();
    pending.clear();
    issued.clear();
  }
  function sessionChanged() { if (!current()) stop(); }
  const timer = window.setInterval(poll, minute);
  window.addEventListener('focus', poll);
  window.addEventListener('storage', sessionChanged);
  void poll();
  return stop;
}
