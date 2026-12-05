import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUp, CalendarDays, CheckCircle2, ChevronDown, ChevronRight, Layers2, Plus, RefreshCw, Repeat2 } from 'lucide-react';
import { Button, IconButton, IconLink, Input } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import type { HomeItem, HomeRecommendation, HomeSnapshot } from '../../utils/home';
import './home.css';

function AttentionLink({ item }: { item: HomeItem }) {
  const kind = item.kind ?? (item.source === 'reminder' ? 'recurring' : 'event');
  const Icon = kind === 'recurring' ? Repeat2 : kind === 'todo' ? CheckCircle2 : CalendarDays;
  return <Link to={item.href} className="home-attention-item" title={item.title}>
    <span className="home-item-icon" data-kind={kind}><Icon size={21} aria-hidden="true" /></span>
    <span className="home-item-copy"><strong>{item.title}</strong><span>{item.explanation}</span></span>
    <ChevronRight className="home-item-arrow" size={17} aria-hidden="true" />
  </Link>;
}

export function HomePage() {
  const navigate = useNavigate(), { authHeaders } = useAuth();
  const [draft, setDraft] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [snapshot, setSnapshot] = useState<HomeSnapshot>();
  const [recommendation, setRecommendation] = useState<HomeRecommendation>();
  const [error, setError] = useState(false), [busy, setBusy] = useState(false);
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
            {expanded ? <ul>{items.map(item => <li key={item.id}><AttentionLink item={item} /></li>)}</ul>
              : <AttentionLink item={primary} />}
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
        {error && <div className="home-error" role="status">暂时无法更新首页。<Button variant="quiet" size="small" onClick={() => load.current()}>重试</Button></div>}
      </div>
    </div>
    <form className="home-composer" aria-label="询问 Orbit" onSubmit={event => {
      event.preventDefault();
      if (draft.trim()) navigate('/assistant', { state: { homeDraft: draft.trim() } });
    }}>
      <IconLink to="/today" label="打开今日明细" title="今日明细"><Plus size={22} aria-hidden="true" /></IconLink>
      <Input focusIndicator="container" aria-label="询问 Orbit" placeholder="询问 Orbit…" maxLength={500} value={draft} onChange={event => setDraft(event.target.value)} />
      <IconButton type="submit" variant="primary" label="带到主对话草稿" disabled={!draft.trim()}><ArrowUp size={20} aria-hidden="true" /></IconButton>
    </form>
  </section>;
}
