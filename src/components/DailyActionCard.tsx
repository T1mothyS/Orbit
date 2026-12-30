import { hasScheduleOffset, scheduleFields } from '../utils/schedule-time';
import { isDisplayTimezone } from '../utils/display-timezone';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Circle, CircleCheck, Cloud, CloudLightning, CloudRain, CloudSnow, CloudSun } from 'lucide-react';
import { Button, IconButton, InlineNotice } from '../ui';
import { ChatMarkdown } from './ChatMarkdown';
import { usePageRequest } from '../hooks/usePageRequest';
import { useReconnectRead } from '../hooks/useReconnectRead';
import { requestError } from '../utils/request-error';
import { dailyHistoryItems, dailyWeather, readDailyActions } from '../services/daily-action-client';
import { useAuth } from '../hooks/useAuth';
import type { DailyActionItem, DailyActionMeta, DailyActionSnapshot } from '../utils/daily-action';

function clock(value: string | undefined, timezone: string | null) {
  if (!value || typeof value !== 'string' || (!timezone && hasScheduleOffset(value))) return '';
  return scheduleFields(value, timezone ?? undefined)?.time || '';
}

export function DailyActionCard({ action, legacyText, pushedAt, onOpen, onRefresh }: {
  action: DailyActionMeta; legacyText?: string; pushedAt?: string; onOpen?: (id: string, edit?: boolean) => void; onRefresh?: () => void;
}) {
  const { authHeaders } = useAuth();
  const navigate = useNavigate();
  const fetcher = usePageRequest();
  const [readError, setReadError] = useState('');
  const snapshot = useMemo(() => dailyHistoryItems(action.items), [action.items]);
  const [latest, setLatest] = useState<DailyActionSnapshot | null>(null);
  const [completedOverrides, setCompletedOverrides] = useState<Record<string, boolean>>({});
  useEffect(() => {
    // A later server projection can already include an external undo. It need
    // not echo our intermediate write before becoming authoritative.
    setCompletedOverrides(previous => Object.fromEntries(Object.entries(previous).filter(([id]) =>
      !snapshot?.some(item => item.id === id && item.current))));
  }, [snapshot]);
  useEffect(() => {
    setCompletedOverrides(previous => Object.fromEntries(Object.entries(previous).filter(([id, completed]) =>
      !(latest?.items || []).some(item => item.id === id && item.current?.completed === completed))));
  }, [latest?.items]);
  const [mode, setMode] = useState<'snapshot' | 'latest'>('snapshot');
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState('');
  const request = useRef<AbortController | null>(null), updating = useRef(false);
  const requestedMode = useRef<'snapshot' | 'latest'>('snapshot');
  useEffect(() => () => request.current?.abort(), []);
  const zone = latest && mode === 'latest' ? latest.timezone : action.timezone || 'Asia/Shanghai';
  const timezone = isDisplayTimezone(zone) ? zone : null;
  const items = (mode === 'latest' ? latest?.items || [] : snapshot || []).map(item => completedOverrides[item.id] === undefined || !item.current ? item : { ...item, current: { ...item.current, completed: completedOverrides[item.id] } });
  const shownDate = mode === 'latest' && latest ? latest.date : typeof action.date === 'string' ? action.date : '';
  const weather = dailyWeather(action.weather);
  const stale = mode === 'latest' && (loading || !!readError);
  const listLabel = mode === 'snapshot' ? '推送时快照' : loading ? '正在刷新' : readError ? '上次清单' : '今日最新';
  function emptyMessage() {
    if (mode === 'latest') return stale ? '上次读取时没有待处理事项。' : '今天的事项都处理好了';
    if (action.legacy) return '这条早期提醒未保存完整快照，可查看今日最新事项。';
    return snapshot ? '推送时没有待处理事项' : '无法显示原清单，可查看今日最新事项。';
  }
  const loadLatest = useCallback(async () => {
    if (requestedMode.current !== 'latest') return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setReadError('');
    try {
      const data = await readDailyActions(fetcher, controller.signal);
      if (controller.signal.aborted) return;
      setLatest(data);
      setMode('latest');
    } catch (cause) {
      if (!controller.signal.aborted) setReadError(requestError(cause, '今日事项读取失败'));
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [fetcher]);
  // A failed first request leaves the reader on the original snapshot.
  // Reconnect may update a visible list, never switch views on its own.
  useReconnectRead(mode === 'latest' && !!readError && !loading, loadLatest);
  useEffect(() => {
    if (mode !== 'latest') return;
    const refresh = () => { void loadLatest(); };
    window.addEventListener('orbit:data-change', refresh);
    return () => window.removeEventListener('orbit:data-change', refresh);
  }, [mode, loadLatest]);

  function switchView() {
    if (mode === 'snapshot') {
      requestedMode.current = 'latest';
      void loadLatest();
    } else {
      requestedMode.current = 'snapshot';
      request.current?.abort();
      request.current = null;
      setLoading(false);
      setMode('snapshot');
      setReadError('');
    }
  }

  async function complete(item: DailyActionItem) {
    const scheduleId = item.current?.scheduleId;
    const recurring = item.sourceType === 'reminder';
    if (stale || request.current || updating.current || !item.current?.available || (recurring ? !item.current.editable || item.current.completed || !item.instanceId : !scheduleId)) return;
    const completed = !item.current.completed;
    updating.current = true; setBusy(item.id); setError('');
    try {
      const response = await fetch(recurring ? `/api/cycle-reminders/${encodeURIComponent(item.sourceId)}/complete` : `/api/schedules/${encodeURIComponent(scheduleId!)}/toggle`, {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(recurring ? { cycleId: item.instanceId } : { completed }), signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '事项更新失败');
      setCompletedOverrides(previous => ({ ...previous, [item.id]: completed }));
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (cause) { setError(cause instanceof Error ? cause.message : '事项更新失败'); }
    finally { onRefresh?.(); updating.current = false; setBusy(null); }
  }
  function open(item: DailyActionItem) {
    if (stale || request.current || !item.current?.available) return;
    if (item.current.editable && item.current.scheduleId && onOpen) onOpen(item.current.scheduleId, true);
    else if (item.current.href) navigate(item.current.href);
  }
  const WeatherIcon = weather.state !== 'available' ? Cloud : weather.code >= 95 ? CloudLightning
    : [71, 73, 75, 77, 85, 86].includes(weather.code) ? CloudSnow : weather.code >= 51 ? CloudRain : CloudSun;
  return <section className="orbit-daily-action" aria-label="今日行动提醒" aria-busy={loading}>
    <header className="orbit-daily-paper"><div className="orbit-daily-date"><time dateTime={shownDate}>{shownDate}</time><span>{listLabel}</span></div><h2>今日行动提醒</h2>
      {mode === 'snapshot' && action.legacy ? <p>早期提醒记录</p> : mode === 'snapshot' && !snapshot ? <p>快照不完整</p> : <p><strong>{items.filter(item => !item.completed).length}</strong> 项待处理</p>}
      {mode === 'snapshot' && <div className="orbit-daily-weather"><WeatherIcon size={23} aria-hidden="true" />{weather.state === 'available' ? <><span>{[weather.place, weather.description].filter(Boolean).join(' · ')}</span><div>{weather.low != null && weather.high != null && <strong>{Math.round(weather.low)}–{Math.round(weather.high)}°C</strong>}{weather.rain != null && <small>降雨 {Math.round(weather.rain)}%</small>}{weather.cached && <small>缓存预报</small>}</div></> : <span>{weather.state === 'unavailable' ? [weather.place, '天气暂不可用'].filter(Boolean).join(' · ') : '尚未设置天气地点'}</span>}</div>}
    </header>
    <div className="orbit-daily-body">{(['todo', 'event', 'reminder'] as const).map(type => {
      const group = items.filter(item => item.type === type); if (!group.length) return null;
      const label = { todo: '待办', event: '日程', reminder: '周期事务' }[type];
      return <section className="orbit-daily-list" aria-label={label} key={type}><div className="orbit-daily-list-heading"><h3>{label} <span>{group.length}</span></h3></div><ul>{group.map(item => <li className="orbit-daily-task" key={item.id}>
        <time dateTime={item.startTime}>{item.allDay ? '全天' : clock(item.startTime, timezone)}</time>
        <IconButton label={`${item.current?.completed ? (type === 'reminder' ? '已完成周期事务' : `恢复${label}`) : `完成${label}`}：${item.title}`} variant="quiet" className="orbit-daily-complete" aria-pressed={!!item.current?.completed} loading={busy === item.id} disabled={loading || stale || !!busy || !item.current?.available || (type === 'reminder' ? !item.current.editable || item.current.completed || !item.instanceId : !item.current.scheduleId)} onClick={() => void complete(item)}><span className="orbit-daily-completion-ring">{item.current?.completed ? <CircleCheck size={20} aria-hidden="true" /> : <Circle size={20} aria-hidden="true" />}</span></IconButton>
        <Button variant="quiet" className="orbit-daily-item" disabled={loading || stale || !item.current?.available} onClick={() => open(item)}><strong>{item.title}</strong>{item.dueDate && type === 'reminder' && <small>{item.dueDate} 到期</small>}{!item.current?.available ? <small>原事项已移除或不可用</small> : item.current.completed && <small>当前已完成</small>}</Button>
      </li>)}</ul></section>;
    })}
      {items.length === 0 && <p className="orbit-card-empty">{emptyMessage()}</p>}
      {mode === 'snapshot' && action.legacy && legacyText && <details className="orbit-daily-original"><summary>原提醒文本</summary><ChatMarkdown text={legacyText} /></details>}
      {!timezone && <InlineNotice tone="warning" title="无法识别记录的时区，部分时间无法显示。" />}
      {readError && <p className="orbit-inline-error" role="alert">{readError}</p>}
      {mode === 'latest' && readError && <Button variant="quiet" onClick={() => void loadLatest()}>重新读取今日事项</Button>}
      {error && <p className="orbit-inline-error" role="alert">{error}</p>}
    </div><footer className="orbit-daily-footer"><span>{mode === 'snapshot' ? `推送于 ${clock(action.capturedAt || pushedAt, timezone) || '当日'}` : `${stale ? '上次更新于' : '更新于'} ${clock(latest?.capturedAt, timezone)}`}</span>
      <Button variant="link" loading={loading && mode === 'snapshot'} onClick={switchView}>
      {mode === 'latest' ? <><ArrowLeft size={16} aria-hidden="true" />返回今日快照</> : <>查看今日最新<ArrowRight size={16} aria-hidden="true" /></>}
    </Button></footer>
  </section>;
}
