import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Bot, ChevronRight, RefreshCw } from 'lucide-react';
import { Button, IconButton, Input } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import type { HomeRecommendation, HomeSnapshot } from '../../utils/home';
import './home.css';

export function HomeNavigation({ today }: { today: boolean }) {
  return <nav className="home-switch" aria-label="首页视图">
    <Link to="/" aria-current={!today ? 'page' : undefined}>概览</Link>
    <Link to="/today" aria-current={today ? 'page' : undefined}>今日</Link>
  </nav>;
}

export function HomePage() {
  const navigate = useNavigate(), { authHeaders } = useAuth();
  const [draft, setDraft] = useState('');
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
  const date = snapshot && new Intl.DateTimeFormat('zh-CN', {
    timeZone: snapshot.timezone, month: 'long', day: 'numeric', weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(snapshot.generatedAt));

  return <section className="home-overview">
    <div className="home-inner">
      <header className="home-greeting">
        <h1>{snapshot?.greeting ?? '你好'}</h1>
        {date && <time dateTime={snapshot.generatedAt}>{date}</time>}
      </header>
      <form className="home-composer" aria-label="问 Orbit" onSubmit={event => {
        event.preventDefault();
        if (draft.trim()) navigate('/assistant', { state: { homeDraft: draft.trim() } });
      }}>
        <span className="home-composer-icon"><Bot aria-hidden="true" size={20} /></span>
        <Input aria-label="问 Orbit" placeholder="现在想和 Orbit 聊什么？" maxLength={500} value={draft} onChange={event => setDraft(event.target.value)} />
        <IconButton type="submit" variant="primary" label="带到主对话草稿" disabled={!draft.trim()}><ArrowRight size={18} /></IconButton>
      </form>
      {!!items.length && <section className="home-attention" aria-labelledby="home-attention-heading">
        <div className="home-attention-header">
          <h2 id="home-attention-heading">值得关注</h2>
          {snapshot?.aiAvailable && <IconButton label="刷新首页推荐" variant="quiet" disabled={busy}
            onClick={() => load.current(true)}><RefreshCw size={17} /></IconButton>}
        </div>
        <ul>{items.map(item => <li key={item.id}>
          <Link to={item.href} className="home-attention-item">
            <span><strong>{item.title}</strong><span>{item.explanation}</span></span><ChevronRight size={18} aria-hidden="true" />
          </Link>
        </li>)}</ul>
        {recommendation?.status === 'error' && <p role="status">AI 推荐暂不可用，已显示按时间和优先级选出的事项。</p>}
        {recommendation?.status === 'cooldown' && <p role="status">稍后可再次刷新推荐。</p>}
      </section>}
      {error && <div className="home-error" role="status">暂时无法更新首页。<Button variant="quiet" size="small" onClick={() => load.current()}>重试</Button></div>}
    </div>
  </section>;
}
