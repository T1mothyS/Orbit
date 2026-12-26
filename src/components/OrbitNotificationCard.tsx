import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, MessageCircle } from 'lucide-react';
import { IconButton, IconLink, Tooltip } from '../ui';
import { ReminderActionButtons } from './ReminderActionButtons';
import { watchCardDisplay } from '../services/in-app-visibility';
import type { ReportCard } from '../services/in-app-receipts';
import type { InAppReceipt } from '../utils/in-app-observation';
import { useAuth } from '../hooks/useAuth';
import type { ActivityReportCardData } from '../utils/activity-report-card';
import type { DailyActionMeta } from '../utils/daily-action';
import type { NavigationAction } from '../utils/navigation-actions';

export interface NotificationMeta {
  origin: string;
  weeklyReport?: ActivityReportCardData;
  dailyAction?: DailyActionMeta;
  notification?: { title: string; body: string; triggerAt: string };
  sourceLabel?: string;
  eventId?: string;
  notificationId?: string;
  enhanced?: boolean;
  state?: string;
  canContinue?: boolean;
  readAt?: string | null;
  inAppReceipt?: InAppReceipt | null;
  inAppReadOnlyMessageId?: string | null;
  href?: string | null;
  actionable?: boolean;
  handledAction?: string;
  handledAt?: string;
  nextReminderAt?: string;
  settingRefs?: Array<{ id: string; label: string }>;
  actions?: NavigationAction[];
}

export function OrbitNotificationCard({ meta, report, title, onRefresh, compact = false }: {
  meta: NotificationMeta;
  report: ReportCard;
  title: string;
  onRefresh?: () => void;
  compact?: boolean;
}) {
  const { authHeaders, token } = useAuth();
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { notificationId, inAppReceipt, inAppReadOnlyMessageId: archive, readAt, origin } = meta;
  const { messageId, received, displayed, viewed } = inAppReceipt ?? {};
  const unavailable = inAppReceipt === null && !archive;

  useEffect(() => {
    const card = ref.current?.closest('article.orbit-message');
    if (origin === 'notification' && messageId && notificationId && !received && card?.id === 'orbit-message-' + messageId) {
      report(notificationId, messageId, 'received');
    }
  }, [origin, messageId, notificationId, received, report]);

  useEffect(() => {
    const card = ref.current?.closest('article.orbit-message');
    if (origin !== 'notification' || !card || !notificationId || !token || unavailable) return;
    const boundId = messageId ?? archive;
    if (boundId && card.id !== 'orbit-message-' + boundId) return;
    const active = () => document.visibilityState === 'visible' && authHeaders().Authorization === `Bearer ${token}`;
    const onAction = (event: Event) => {
      if (!event.isTrusted || !active() || !messageId || !(event.target instanceof Element)) return;
      if (!event.target.closest('button:enabled, a[href]')) return;
      card.removeEventListener('click', onAction, true);
      report(notificationId, messageId, 'viewed');
    };
    if (messageId && !viewed) card.addEventListener('click', onAction, true);
    const shown = messageId ? displayed : !!readAt;
    const stop = shown ? undefined : watchCardDisplay(card, active, () => {
      if (messageId) return report(notificationId, messageId, 'displayed');
      // A bound historical card can clear its unread count. Old servers
      // without card metadata retain their existing empty-body contract.
      void fetch(`/api/notifications/${encodeURIComponent(notificationId)}/read`, {
        method: 'POST', keepalive: true,
        headers: archive ? { ...authHeaders(), 'Content-Type': 'application/json' } : authHeaders(),
        body: archive ? JSON.stringify({ inAppReadOnlyMessageId: archive }) : undefined,
      }).catch(() => undefined);
    });
    return () => {
      stop?.();
      card.removeEventListener('click', onAction, true);
    };
  }, [notificationId, origin, messageId, archive, unavailable, displayed, viewed, readAt, token, authHeaders, report]);

  const act = async (action: string) => {
    if (!meta.notificationId) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/orbit/notifications/${encodeURIComponent(meta.notificationId)}/${action}`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '通知操作失败');
      window.dispatchEvent(new Event('orbit:data-change'));
      onRefresh?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : '通知操作失败');
      onRefresh?.();
    } finally {
      setBusy(false);
    }
  };

  if (meta.origin !== 'notification') return null;

  const validId = typeof meta.notificationId === 'string' && meta.notificationId.length > 0;
  const canOpen = validId && meta.state !== 'discarded' && !!meta.href;
  const canContinue = validId && meta.state !== 'discarded' && meta.canContinue !== false;
  const canAct = !!meta.actionable && meta.state === 'sent';
  const hasStateNote = meta.state === 'handled' || meta.state === 'discarded' || !!meta.nextReminderAt;
  const hasControls = canOpen || canContinue || canAct;

  if (compact && !hasControls && !hasStateNote && !error) {
    return <div ref={ref} className="orbit-notification-actions orbit-notification-actions--silent" aria-hidden="true" />;
  }

  return <footer ref={ref} className={`orbit-notification-actions orbit-notice-footer${compact ? ' orbit-notice-footer--compact' : ''}`}>
    <div className="orbit-notice-footer-meta">
      {!meta.dailyAction && !meta.weeklyReport && <small>
        来源：{meta.sourceLabel || 'Orbit'}
        {meta.notification?.triggerAt && <>{' · 提醒时间 '}<time dateTime={meta.notification.triggerAt}>{new Date(meta.notification.triggerAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></>}
      </small>}
      {hasStateNote && <span className="orbit-notification-state">
        {meta.state === 'handled' ? '事项已处理' : meta.state === 'discarded' ? '事项已变化或不可用' : ''}
        {meta.nextReminderAt && `${meta.state === 'handled' || meta.state === 'discarded' ? ' · ' : ''}再提醒 ${new Date(meta.nextReminderAt).toLocaleString()}`}
      </span>}
    </div>
    {hasControls && <div className="orbit-notice-controls">
      {canOpen && <Tooltip content="查看原对象">
        <IconLink to={meta.href!} label="查看原对象"><ArrowUpRight size={15} strokeWidth={1.8} aria-hidden="true" /></IconLink>
      </Tooltip>}
      {canContinue && <Tooltip content="就此继续聊">
        <IconButton label="就此继续聊" variant="quiet" size="small" onClick={() => window.dispatchEvent(new CustomEvent('orbit:continue-notification', { detail: { notificationId: meta.notificationId, title } }))}>
          <MessageCircle size={15} strokeWidth={1.8} aria-hidden="true" />
        </IconButton>
      </Tooltip>}
      {canAct && <ReminderActionButtons busy={busy} onAction={action => void act(action)} />}
    </div>}
    {error && <p className="orbit-notice-error" role="alert">{error}</p>}
  </footer>;
}
