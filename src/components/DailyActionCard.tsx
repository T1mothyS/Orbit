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
import { changeDailyCompletion, readDailyCompletion, type DailyChange } from '../services/daily-action-completion';
import { uncertainWrite } from '../utils/writeRecovery';
import { useAuth } from '../hooks/useAuth';
import type { DailyActionItem, DailyActionMeta, DailyActionSnapshot } from '../utils/daily-action';

function clock(value: string | undefined, timezone: string | null) {
  if (!value || typeof value !== 'string' || (!timezone && hasScheduleOffset(value))) return '';
  return scheduleFields(value, timezone ?? undefined)?.time || '';
}

type CardChange = DailyChange & { key: string; title: string; checkFailed?: boolean };

// A historic card and the latest list can use different row IDs for the same cycle.
function completionKey({ sourceType, sourceId, instanceId }: DailyActionItem) {
  return JSON.stringify([sourceType, sourceId, instanceId]);
}

function reconcile(previous: Record<string, boolean>, rows?: DailyActionItem[]) {
  // A new projection may include an external undo without ever echoing the intermediate write.
  const refreshed = new Set(rows?.filter(item => item.current).map(completionKey));
  return Object.fromEntries(Object.entries(previous).filter(([key]) => !refreshed.has(key)));
}

export function DailyActionCard({ action, legacyText, pushedAt, onOpen, onRefresh }: {
  action: DailyActionMeta; legacyText?: string; pushedAt?: string; onOpen?: (id: string, edit?: boolean) => void; onRefresh?: () => void;
}) {
  const { user } = useAuth();
  const owner = user?.id || '';
  const [pending, setPending] = useState<CardChange[]>([]);
  const navigate = useNavigate();
  const fetcher = usePageRequest();
  const [readError, setReadError] = useState('');
  const snapshot = useMemo(() => dailyHistoryItems(action.items), [action.items]);
  const [latest, setLatest] = useState<DailyActionSnapshot | null>(null);
  const [completedOverrides, setCompletedOverrides] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setCompletedOverrides(previous => reconcile(previous, snapshot));
  }, [snapshot]);
  useEffect(() => {
    setCompletedOverrides(previous => reconcile(previous, latest?.items));
  }, [latest?.items]);
  const [mode, setMode] = useState<'snapshot' | 'latest'>('snapshot');
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState('');
  const request = useRef<AbortController | null>(null), updating = useRef(false);
  const requestedMode = useRef<'snapshot' | 'latest'>('snapshot');
  useEffect(() => () => request.current?.abort(), []);
  const zone = latest && mode === 'latest' ? latest.timezone : action.timezone || 'Asia/Shanghai';
  const timezone = isDisplayTimezone(zone) ? zone : null;
  const items = (mode === 'latest' ? latest?.items || [] : snapshot || []).map(item => {
    const completed = completedOverrides[completionKey(item)];
    return completed === undefined || !item.current ? item : { ...item, current: { ...item.current, completed } };
  });
  const shownDate = mode === 'latest' && latest ? latest.date : typeof action.date === 'string' ? action.date : '';
  const weather = dailyWeather(action.weather);
  const stale = mode === 'latest' && (loading || !!readError);
  const listLabel = mode === 'snapshot' ? '推送时快照' : loading ? '正在刷新' : readError ? '上次清单' : '今日最新';
  function emptyMessage() {
    if (mode === 'latest') {
      if (stale) return '上次读取时没有待处理事项。';
      if (pending.length || error) return '当前清单没有待处理事项。';
      return '今天的事项都处理好了';
    }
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

  function displayCompletion(id: string, completed: boolean) {
    setCompletedOverrides(previous => ({ ...previous, [id]: completed }));
  }

  async function checkCompletion(target: CardChange, message?: string) {
    try {
      const completed = await readDailyCompletion(owner, fetcher, target);
      displayCompletion(target.key, completed);
      const feedback = !message || message === '保存结果待核对' ? '已核对当前状态，未看到刚才的更新。' : message;
      setError(completed === target.completed ? '' : feedback);
      setPending(rows => rows.filter(row => row.key !== target.key));
    } catch {
      setPending(rows => rows.some(row => row.key === target.key)
        ? rows.map(row => row.key === target.key ? { ...row, checkFailed: true } : row)
        : [...rows, target]);
    }
  }

  async function update(target: CardChange, checkOnly: boolean) {
    if (!owner || updating.current) return;
    updating.current = true;
    setBusy(target.key);
    setError('');
    try {
      if (checkOnly) return await checkCompletion(target);
      await changeDailyCompletion(owner, fetcher, target);
      displayCompletion(target.key, target.completed);
    } catch (cause) {
      if (uncertainWrite(cause)) await checkCompletion(target, requestError(cause, '更新结果待确认', true));
      else setError(requestError(cause, '事项更新失败', true));
    } finally {
      updating.current = false;
      setBusy(null);
      onRefresh?.();
    }
  }

  function canComplete(item: DailyActionItem) {
    if (!owner || loading || stale || busy || !item.current?.available || !item.current.editable) return false;
    if (pending.some(row => row.key === completionKey(item))) return false;
    return item.sourceType === 'reminder' ? !!item.instanceId && !item.current.completed
      : item.current.scheduleId === item.sourceId;
  }

  function complete(item: DailyActionItem) {
    if (request.current || !item.current || !canComplete(item)) return;
    const { title, sourceType, sourceId, instanceId } = item;
    void update({ key: completionKey(item), title, sourceType, sourceId, instanceId, completed: !item.current.completed }, false);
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
        <IconButton label={`${item.current?.completed ? (type === 'reminder' ? '已完成周期事务' : `恢复${label}`) : `完成${label}`}：${item.title}`} variant="quiet" className="orbit-daily-complete" aria-pressed={!!item.current?.completed}
          loading={busy === completionKey(item)} disabled={!canComplete(item)} onClick={event => { if (event.detail <= 1) complete(item); }}>
          <span className="orbit-daily-completion-ring">{item.current?.completed ? <CircleCheck size={20} aria-hidden="true" /> : <Circle size={20} aria-hidden="true" />}</span></IconButton>
        <Button variant="quiet" className="orbit-daily-item" disabled={loading || stale || !item.current?.available} onClick={() => open(item)}><strong>{item.title}</strong>{item.dueDate && type === 'reminder' && <small>{item.dueDate} 到期</small>}{!item.current?.available ? <small>原事项已移除或不可用</small> : item.current.completed && <small>当前已完成</small>}</Button>
      </li>)}</ul></section>;
    })}
      {items.length === 0 && <p className="orbit-card-empty">{emptyMessage()}</p>}
      {mode === 'snapshot' && action.legacy && legacyText && <details className="orbit-daily-original"><summary>原提醒文本</summary><ChatMarkdown text={legacyText} /></details>}
      {!timezone && <InlineNotice tone="warning" title="无法识别记录的时区，部分时间无法显示。" />}
      {readError && <p className="orbit-inline-error" role="alert">{readError}</p>}
      {mode === 'latest' && readError && <Button variant="quiet" onClick={() => void loadLatest()}>重新读取今日事项</Button>}
      {error && <p className="orbit-inline-error" role="alert">{error}</p>}
      {pending.map(target => <div key={target.key}>
        <p className="orbit-inline-error" role="alert">「{target.title}」{target.checkFailed
          ? '仍未能核对完成状态，请稍后再试。' : '完成状态尚未确认，请先核对。'}</p>
        <Button variant="quiet" loading={busy === target.key} disabled={!!busy}
          onClick={event => { if (event.detail <= 1) void update(target, true); }}
          aria-label={'核对完成状态：' + target.title}>核对完成状态</Button>
      </div>)}
    </div><footer className="orbit-daily-footer"><span>{mode === 'snapshot' ? `推送于 ${clock(action.capturedAt || pushedAt, timezone) || '当日'}` : `${stale ? '上次更新于' : '更新于'} ${clock(latest?.capturedAt, timezone)}`}</span>
      <Button variant="link" loading={loading && mode === 'snapshot'} onClick={switchView}>
      {mode === 'latest' ? <><ArrowLeft size={16} aria-hidden="true" />返回今日快照</> : <>查看今日最新<ArrowRight size={16} aria-hidden="true" /></>}
    </Button></footer>
  </section>;
}
