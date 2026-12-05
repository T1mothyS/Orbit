import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CalendarDays, CheckCircle2, ChevronDown, ChevronRight, ClipboardCheck, Layers2, RefreshCw, Repeat2 } from 'lucide-react';
import { Button, IconButton } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import type { HomeItem, HomeRecommendation, HomeSnapshot } from '../../utils/home';
import { isSimpleCheckin, type CheckinEntry } from '../../utils/checkin';
import { checkinChanged, undoCheckin, updateCheckinRecord, type RecordTarget } from '../checkin/api';
import type { ChatContextScope } from '../../utils/chat-context';
import { HomeCheckinPicker } from '../checkin/HomeCheckinPicker';
import { HomeComposer } from './HomeComposer';
import type { HomeMenuItem } from './home-commands';
import { RecordSheet } from '../checkin/RecordSheet';
import './home.css';

function AttentionLink({ item, onRecord, working }: { item: HomeItem; onRecord: (item: CheckinEntry) => void; working: boolean }) {
  const kind = item.kind ?? (item.source === 'reminder' ? 'recurring' : 'event');
  const Icon = kind === 'recurring' ? Repeat2 : kind === 'todo' ? CheckCircle2 : kind === 'checkin' ? ClipboardCheck : CalendarDays;
  const content = <>
    <span className="home-item-icon" data-kind={kind}><Icon size={21} aria-hidden="true" /></span>
    <span className="home-item-copy"><strong>{item.title}</strong><span>{item.explanation}</span></span>
    <ChevronRight className="home-item-arrow" size={17} aria-hidden="true" />
  </>;
  const entry = item.checkin;
  return entry ? <Button variant="quiet" className="home-attention-item home-checkin-item" disabled={working}
    aria-label={(isSimpleCheckin(entry.config) ? '完成打卡：' : '记录打卡：') + entry.config.name} onClick={() => onRecord(entry)}>{content}</Button>
    : <Link to={item.href} className="home-attention-item" title={item.title}>{content}</Link>;
}

export function HomePage({ onOpenAdmin }: { onOpenAdmin?: () => void }) {
  const navigate = useNavigate(), { authHeaders, user } = useAuth();
  const [selectCheckin, setSelectCheckin] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [snapshot, setSnapshot] = useState<HomeSnapshot>();
  const [recommendation, setRecommendation] = useState<HomeRecommendation>();
  const [error, setError] = useState(false), [busy, setBusy] = useState(false);
  const [record, setRecord] = useState<RecordTarget>();
  const [checkinFeedback, setCheckinFeedback] = useState<{ text: string; id?: string }>();
  const [working, setWorking] = useState(false);
  const checkinLock = useRef(false);
  useEffect(() => {
    if (!checkinFeedback) return;
    const timeout = window.setTimeout(() => setCheckinFeedback(undefined), 12_000);
    return () => window.clearTimeout(timeout);
  }, [checkinFeedback]);
  async function runCheckin(action: () => Promise<void>) {
    if (checkinLock.current) return;
    checkinLock.current = true;
    setWorking(true);
    try { await action(); }
    catch (cause) { setCheckinFeedback({ text: (cause as Error).message }); }
    finally { checkinLock.current = false; setWorking(false); }
  }
  function recordCheckin(item: CheckinEntry) {
    if (!snapshot) return;
    const target: RecordTarget = { projectId: item.projectId, config: item.config, day: item.day, today: snapshot.date, timezone: snapshot.timezone, instance: item };
    if (!isSimpleCheckin(item.config)) { setRecord(target); return; }
    void runCheckin(async () => {
      const result = await updateCheckinRecord(authHeaders, target, { outcome: 'completed', numberValue: null, choices: [], note: '', photoIds: [] });
      setCheckinFeedback({ text: item.config.name + '已完成', id: result.created ? result.record.id : undefined });
      checkinChanged();
    });
  }
  const load = useRef<(refresh?: boolean) => void>(() => {});
  useEffect(() => {
    let active: AbortController | undefined;
    async function read(refresh = false) {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      setBusy(true);
      setError(false);
      try {
        const response = await fetch('/api/home', { headers: authHeaders(), signal: controller.signal });
        if (!response.ok) throw new Error('首页读取失败');
        const rules: HomeSnapshot = await response.json();
        if (controller.signal.aborted) return;
        setSnapshot(rules);
        setRecommendation(undefined);
        if (!rules.aiAvailable) return;
        try {
          const result = await fetch('/api/home/recommendations', {
            method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh }), signal: controller.signal,
          });
          if (!result.ok) throw new Error('首页推荐暂不可用');
          const ranked: HomeRecommendation = await result.json();
          if (!controller.signal.aborted) setRecommendation(ranked);
        } catch {
          if (!controller.signal.aborted) setRecommendation({ status: 'error', items: rules.items });
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    load.current = refresh => { void read(refresh); };
    const update = () => { if (document.visibilityState === 'visible') load.current(); };
    load.current();
    window.addEventListener('orbit:data-change', update);
    document.addEventListener('visibilitychange', update);
    const interval = window.setInterval(update, 5 * 60_000);
    return () => {
      active?.abort();
      window.removeEventListener('orbit:data-change', update);
      document.removeEventListener('visibilitychange', update);
      window.clearInterval(interval);
    };
  }, [authHeaders]);
  const items = recommendation?.items ?? snapshot?.items ?? [];
  const selected = Math.max(items.findIndex(item => item.id === selectedId), 0);
  const primary = items[selected];
  const [salutation, rest] = (snapshot?.greeting ?? '你好').split('，', 2);
  const date = snapshot && new Intl.DateTimeFormat('zh-CN', {
    timeZone: snapshot.timezone, month: 'long', day: 'numeric', weekday: 'long',
  }).format(new Date(snapshot.generatedAt));

  function handoff(text: string, scopes: ChatContextScope[], note = false) {
    navigate('/assistant', { state: { homeDraft: text.trim(), homeContextScopes: scopes, homeNote: note } });
  }
  function runCommand(item: Extract<HomeMenuItem, { kind: 'command' }>, text: string, scopes: ChatContextScope[], origin: HTMLElement | null) {
    switch (item.id) {
      case 'note': handoff(text, scopes, true); return;
      case 'checkin': setSelectCheckin(true); return;
      case 'search': window.dispatchEvent(new CustomEvent('orbit:open-search', { detail: origin })); return;
      case 'admin': if (user?.role === 'admin') onOpenAdmin?.(); return;
      case 'schedule': navigate('/schedule', { state: { homeCreate: 'schedule' } }); return;
      case 'reminder': navigate('/reminders', { state: { homeCreate: 'reminder' } }); return;
      case 'today':
        handoff(['请查看今天的日程和待办，梳理最值得关注的安排及下一步。', text].filter(value => value.trim()).join('\n\n'),
          [...new Set<ChatContextScope>(['schedule', 'reminder', ...scopes])]);
        return;
      case 'review':
        handoff(['请查看今天的日程和打卡记录，回顾今天的进展和接下来值得关注的事。', text].filter(value => value.trim()).join('\n\n'),
          [...new Set<ChatContextScope>(['schedule', 'checkin', ...scopes])]);
        return;
      default: if (item.href) navigate(item.href);
    }
  }

  return <section className="home-overview">
    <div className="home-main-scroll">
      <div className="home-inner">
        <header className="home-greeting">
          {primary && date && snapshot && <time dateTime={snapshot.date}>{date}</time>}
          <h1>{salutation}！</h1>
          <p>{rest || '今天想先做什么？'}</p>
        </header>
        {primary && <section className="home-attention" aria-label="值得关注">
          <div className="home-cards" id="home-focus-cards" data-depth={expanded ? undefined : items.length}>
            {expanded ? <ul>{items.map(item => <li key={item.id}><AttentionLink item={item} onRecord={recordCheckin} working={working} /></li>)}</ul>
              : <AttentionLink item={primary} onRecord={recordCheckin} working={working} />}
          </div>
          {(items.length > 1 || snapshot?.aiAvailable) && <div className="home-attention-actions">
            {items.length > 1 && <>
              <Button variant="quiet" size="small" disabled={expanded} className="home-card-number"
                aria-label={`切换到下一条提醒，当前第 ${selected + 1} 条，共 ${items.length} 条`}
                onClick={() => setSelectedId(items[(selected + 1) % items.length].id)} leadingIcon={<Layers2 size={15} aria-hidden="true" />}>
                {selected + 1} / {items.length}
              </Button>
              <IconButton label={expanded ? '收起提醒' : '展开全部提醒'} variant="quiet" aria-controls="home-focus-cards"
                aria-expanded={expanded} onClick={() => setExpanded(value => !value)}><ChevronDown size={18} aria-hidden="true" /></IconButton>
            </>}
            {snapshot?.aiAvailable && <IconButton label="刷新首页推荐" variant="quiet" disabled={busy}
              onClick={() => load.current(true)}><RefreshCw size={16} aria-hidden="true" /></IconButton>}
          </div>}
          {recommendation?.status === 'error' && <p role="status">AI 推荐暂不可用，已显示按时间和优先级选出的事项。</p>}
          {recommendation?.status === 'cooldown' && <p role="status">稍后可再次刷新推荐。</p>}
        </section>}
        {checkinFeedback && <div className="home-checkin-feedback" role="status"><span>{checkinFeedback.text}</span>{checkinFeedback.id && <Button size="small"
          variant="quiet" disabled={working} onClick={() => void runCheckin(async () => {
            await undoCheckin(authHeaders, checkinFeedback.id!);
            setCheckinFeedback({ text: '已撤销打卡' });
            checkinChanged();
          })}>撤销</Button>}</div>}
        {error && <div className="home-error" role="status">暂时无法更新首页。<Button variant="quiet" size="small" onClick={() => load.current()}>重试</Button></div>}
      </div>
    </div>
    <HomeComposer admin={user?.role === 'admin'} onSend={handoff} onCommand={runCommand} />
    {selectCheckin && <HomeCheckinPicker onClose={() => setSelectCheckin(false)} onSelect={target => {
      setSelectCheckin(false);
      setRecord(target);
    }} />}
    {record && <RecordSheet target={record} onClose={() => setRecord(undefined)} />}
  </section>;
}
