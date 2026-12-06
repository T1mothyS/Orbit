import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, CalendarDays, CheckCircle2, ChevronDown, ChevronRight, ClipboardCheck, Layers2, RefreshCw, Repeat2 } from 'lucide-react';
import { Button, IconButton, SurfaceButton, useActionConfirmation } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import type { HomeItem, HomeRecommendation, HomeSnapshot } from '../../utils/home';
import { isSimpleCheckin, type CheckinEntry } from '../../utils/checkin';
import { checkinChanged, localCheckinTime, undoCheckin, updateCheckinRecord, type RecordTarget } from '../checkin/api';
import type { ChatContextScope } from '../../utils/chat-context';
import type { EmbeddedOrbitSubmission } from '../../components/AiSchedulePanel';
import { OrbitScheduleEditor } from '../../components/OrbitScheduleEditor';
import { OrbitCommandActions, type OrbitActionResult, type OrbitCommandAction } from './OrbitCommandActions';
import { commandMessage, parseHomeCommandLine } from './home-commands';
import { HomeComposer } from './HomeComposer';
import { HomeCommandCard } from './HomeCommandCard';
import { RecordSheet } from '../checkin/RecordSheet';
import './home.css';

const AiSchedulePanel = lazy(() => import('../../components/AiSchedulePanel').then(module => ({ default: module.AiSchedulePanel })));

function AttentionLink({ item, onRecord, onOpen, working }: { item: HomeItem; onRecord: (item: CheckinEntry) => void; onOpen: (item: HomeItem) => void; working: boolean }) {
  const kind = item.kind ?? (item.source === 'reminder' ? 'recurring' : 'event');
  const Icon = kind === 'recurring' ? Repeat2 : kind === 'todo' ? CheckCircle2 : kind === 'checkin' ? ClipboardCheck : CalendarDays;
  const content = <>
    <span className="home-item-icon" data-kind={kind}><Icon size={21} aria-hidden="true" /></span>
    <span className="home-item-copy"><strong>{item.title}</strong><span>{item.explanation}</span></span>
    <ChevronRight className="home-item-arrow" size={17} aria-hidden="true" />
  </>;
  const entry = item.checkin;
  const localTarget = /[?&](schedule|task)=/.test(item.href);
  return entry ? <SurfaceButton type="button" className="home-attention-item home-checkin-card" disabled={working}
    aria-label={(isSimpleCheckin(entry.config) ? '完成打卡：' : '记录打卡：') + entry.config.name} onClick={() => onRecord(entry)}>{content}</SurfaceButton>
    : localTarget ? <SurfaceButton type="button" className="home-attention-item home-checkin-card" title={item.title} onClick={() => onOpen(item)}>{content}</SurfaceButton>
      : <Link to={item.href} className="home-attention-item" title={item.title}>{content}</Link>;
}

const cardMotionMs = 240;
const disclosureMotionMs = 220;

function AttentionCards({ items, onRecord, onOpen, working, children }: {
  items: HomeItem[]; onRecord: (item: CheckinEntry) => void; onOpen: (item: HomeItem) => void; working: boolean; children?: ReactNode;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [disclosing, setDisclosing] = useState(false);
  const [motion, setMotion] = useState<{ previous: HomeItem; direction: 'next' | 'prev' }>();
  const selected = Math.max(items.findIndex(item => item.id === selectedId), 0);
  const primary = items[selected];
  const stack = useRef<HTMLDivElement>(null);
  const expandedContent = useRef<HTMLDivElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const focusOnToggle = useRef(false);
  const lastSwitch = useRef(-Infinity);
  const motionTimer = useRef<number>();
  const disclosureTimer = useRef<number>();
  const touch = useRef<{ x: number; y: number }>();

  function rotate(direction: 'next' | 'prev') {
    if (expanded || items.length < 2 || performance.now() - lastSwitch.current < cardMotionMs) return;
    lastSwitch.current = performance.now();
    const step = direction === 'next' ? 1 : items.length - 1;
    setSelectedId(items[(selected + step) % items.length].id);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMotion(undefined);
      return;
    }
    setMotion({ previous: primary, direction });
    window.clearTimeout(motionTimer.current);
    motionTimer.current = window.setTimeout(() => setMotion(undefined), cardMotionMs);
  }

  useEffect(() => () => {
    window.clearTimeout(motionTimer.current);
    window.clearTimeout(disclosureTimer.current);
  }, []);
  useLayoutEffect(() => {
    const element = stack.current;
    if (!element || expanded || items.length < 2) return;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      rotate(event.deltaY > 0 ? 'next' : 'prev');
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  });
  useLayoutEffect(() => {
    if (stack.current) stack.current.inert = expanded;
    if (expandedContent.current) expandedContent.current.inert = !expanded;
    if (focusOnToggle.current) {
      (expanded ? collapseButton : expandButton).current?.focus({ preventScroll: true });
      focusOnToggle.current = false;
    }
  }, [expanded]);

  function toggle() {
    focusOnToggle.current = true;
    window.clearTimeout(disclosureTimer.current);
    const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setDisclosing(animate);
    setExpanded(value => !value);
    if (animate) disclosureTimer.current = window.setTimeout(() => setDisclosing(false), disclosureMotionMs);
  }

  return <>
    <div className="home-cards" data-expanded={expanded || undefined}>
      <div className="home-cards-folded home-card-disclosure"><div className="home-card-clip">
        {(!expanded || disclosing) && <div className="home-card-stack" ref={stack} data-depth={Math.min(items.length, 3)} aria-hidden={expanded || undefined}>
          {items.length > 2 && <SurfaceButton type="button" className="home-card-edge home-card-edge-back" aria-label="展开全部提醒" aria-controls="home-focus-cards" onClick={toggle} />}
          {items.length > 1 && <SurfaceButton type="button" className="home-card-edge" aria-label="展开全部提醒" aria-controls="home-focus-cards" onClick={toggle} />}
          <div className="home-card-stage" data-direction={motion?.direction}
            onTouchStart={event => { const first = event.touches[0]; touch.current = event.touches.length === 1 ? { x: first.clientX, y: first.clientY } : undefined; }}
            onTouchCancel={() => { touch.current = undefined; }}
            onTouchEnd={event => {
              const start = touch.current;
              touch.current = undefined;
              if (!start) return;
              const end = event.changedTouches[0], dy = start.y - end.clientY;
              if (Math.abs(dy) > 28 && Math.abs(dy) > Math.abs(start.x - end.clientX)) {
                if (event.cancelable) event.preventDefault();
                rotate(dy > 0 ? 'next' : 'prev');
              }
            }}>
            {motion && <div key={motion.previous.id} className="home-card-layer home-card-leaving" aria-hidden="true" ref={node => { if (node) node.inert = true; }}>
              <AttentionLink item={motion.previous} onRecord={onRecord} onOpen={onOpen} working={working} />
            </div>}
            <div key={primary.id} className={'home-card-layer' + (motion ? ' home-card-entering' : '')}>
              <AttentionLink item={primary} onRecord={onRecord} onOpen={onOpen} working={working} />
            </div>
          </div>
        </div>}
      </div></div>
      <div className="home-cards-unfolded home-card-disclosure" ref={expandedContent} aria-hidden={!expanded}>
        <div className="home-card-clip">
          <div id="home-focus-cards">
            {(expanded || disclosing) && <div className="home-cards-expanded">
              <header><strong>值得关注 · {items.length} 项</strong>
                <Button variant="quiet" size="small" ref={collapseButton} aria-controls="home-focus-cards" onClick={toggle}>收起</Button>
              </header>
              <ul>{items.map(item => <li key={item.id}><AttentionLink item={item} onRecord={onRecord} onOpen={onOpen} working={working} /></li>)}</ul>
            </div>}
          </div>
        </div>
      </div>
    </div>
    {(items.length > 1 || children) && <div className="home-attention-actions">{items.length > 1 && <>
      <Button variant="quiet" size="small" disabled={expanded} className="home-card-number"
        aria-label={`切换到下一条提醒，当前第 ${selected + 1} 条，共 ${items.length} 条`}
        onClick={() => rotate('next')} leadingIcon={<Layers2 size={15} aria-hidden="true" />}>
        {selected + 1} / {items.length}
      </Button>
      <IconButton ref={expandButton} label={expanded ? '收起提醒' : '展开全部提醒'} variant="quiet"
        aria-controls="home-focus-cards" aria-expanded={expanded} onClick={toggle}><ChevronDown size={18} aria-hidden="true" /></IconButton>
    </>}{children}</div>}
  </>;
}

export function HomePage({ onOpenAdmin }: { onOpenAdmin?: () => void }) {
  const navigate = useNavigate(), { authHeaders, user } = useAuth();
  const confirmation = useActionConfirmation();
  const [conversationId, setConversationId] = useState('');
  const [submission, setSubmission] = useState<EmbeddedOrbitSubmission>();
  const [creating, setCreating] = useState(false);
  const [sendError, setSendError] = useState('');
  const [composerGeneration, setComposerGeneration] = useState(0);
  const [action, setAction] = useState<OrbitCommandAction>();
  const [results, setResults] = useState<OrbitActionResult[]>([]);
  const [scheduleEditor, setScheduleEditor] = useState<{ id: string; edit: boolean }>();
  const scheduleTrigger = useRef<HTMLElement | null>(null);
  const creation = useRef<AbortController>();
  const pending = useRef<EmbeddedOrbitSubmission>();
  useEffect(() => () => {
    creation.current?.abort();
    pending.current?.finish(false);
  }, []);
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
  const [salutation, rest] = (snapshot?.greeting ?? '你好').split('，', 2);
  const date = snapshot && new Intl.DateTimeFormat('zh-CN', {
    timeZone: snapshot.timezone, month: 'long', day: 'numeric', weekday: 'long',
  }).format(new Date(snapshot.generatedAt));

  const engaged = !!(conversationId || creating || sendError || results.length);
  function openSchedule(id: string, edit = false) {
    scheduleTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setScheduleEditor({ id, edit });
  }
  function openAttention(item: HomeItem) {
    const url = new URL(item.href, window.location.origin);
    const schedule = url.searchParams.get('schedule'), task = url.searchParams.get('task');
    if (schedule) openSchedule(schedule);
    else if (task) setAction({ kind: 'reminder', taskId: task });
    else navigate(item.href);
  }
  function addResult(title: string, detail: string) {
    const id = crypto.randomUUID();
    setResults(current => [...current, { id, title, detail, at: new Date().toISOString() }]);
  }
  function reset() {
    creation.current?.abort();
    creation.current = undefined;
    pending.current?.finish(false);
    setConversationId('');
    setSendError('');
    setCreating(false);
    setResults([]);
    setComposerGeneration(current => current + 1);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.home-composer input')?.focus({ preventScroll: true }));
  }
  async function send(text: string, scopes: ChatContextScope[], line: string, title: string) {
    if (creation.current || pending.current) return false;
    setSendError('');
    if (!conversationId) {
      const controller = new AbortController();
      creation.current = controller;
      setCreating(true);
      try {
        const response = await fetch('/api/orbit/conversations', {
          method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: [...title].slice(0, 50).join('') }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        });
        const data = await response.json();
        if (!response.ok || typeof data.conversation?.id !== 'string') throw new Error(data.error || '无法打开首页对话');
        if (controller.signal.aborted) return false;
        setConversationId(data.conversation.id);
      } catch (cause) {
        if (!controller.signal.aborted) setSendError((cause as Error).message);
        return false;
      } finally {
        if (creation.current === controller) { creation.current = undefined; setCreating(false); }
      }
    }
    return new Promise<boolean>(resolve => {
      const request: EmbeddedOrbitSubmission = { text, scopes, line, finish(accepted) {
        if (pending.current === request) {
          pending.current = undefined;
          setSubmission(undefined);
        }
        resolve(accepted);
      } };
      pending.current = request;
      setSubmission(request);
    });
  }
  async function runLine(line: string) {
    const { command, unknown, text, scopes } = parseHomeCommandLine(line, user?.role === 'admin');
    const prepared = command && commandMessage(command.id, text, scopes);
    if (prepared || command?.id === 'schedule' && text || !command && !unknown && text) {
      const prompt = prepared?.text ?? (command?.id === 'schedule' ? '请根据以下内容起草待确认的日程：' + text : text);
      const title = text || (command?.id === 'today' ? '今日梳理' : '每日回顾');
      return send(prompt, prepared?.scopes ?? scopes, line, title);
    }
    if (!command && !unknown && !scopes.length) return false;
    const at = Date.now();
    const day = snapshot?.date ?? localCheckinTime(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone).split('T')[0];
    setResults(current => [...current,
      { id: crypto.randomUUID(), at: new Date(at).toISOString(), command: line },
      { id: crypto.randomUUID(), at: new Date(at + 1).toISOString(),
        content: !command && scopes.length ? <p className="home-session-status">请在引用后输入想问的问题。</p> : <HomeCommandCard command={command} argument={text} day={day} onOpenAdmin={onOpenAdmin} /> },
    ]);
    return true;
  }
  const attention = <div className="home-inner">
        <header className="home-greeting">
          {items.length > 0 && date && snapshot && <time dateTime={snapshot.date}>{date}</time>}
          <h1>{salutation}！</h1>
          <p>{rest || '今天想先做什么？'}</p>
        </header>
        {items.length > 0 && <section className="home-attention" aria-label="值得关注">
          <AttentionCards items={items} onRecord={recordCheckin} onOpen={openAttention} working={working}>
            {snapshot?.aiAvailable && <IconButton label="刷新首页推荐" variant="quiet" disabled={busy}
              onClick={() => load.current(true)}><RefreshCw size={16} aria-hidden="true" /></IconButton>}
          </AttentionCards>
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
      </div>;

  return <section className="home-overview" data-engaged={engaged || undefined}>
    {confirmation.dialog}
    {engaged ? <>
      <div className="home-session-bar">
        <Button variant="quiet" size="small" leadingIcon={<ArrowLeft size={16} aria-hidden="true" />} onClick={reset}>首页</Button>
      </div>
      {creating && <p className="home-session-status" role="status">正在打开对话…</p>}
      {sendError && <p className="home-session-status" role="alert">{sendError}</p>}
      <Suspense fallback={<p className="home-session-status" role="status">正在打开对话…</p>}>
        <AiSchedulePanel embedded={{ conversationId, submission, results }}
          confirmation={confirmation} onOpenSchedule={openSchedule} />
      </Suspense>
    </> : <div className="home-main-scroll">{attention}</div>}
    <HomeComposer key={composerGeneration} admin={user?.role === 'admin'} onSend={runLine} />
    {action && <OrbitCommandActions action={action} onClose={() => setAction(undefined)} onSaved={addResult} />}
    {record && <RecordSheet target={record} onClose={() => setRecord(undefined)} onSaved={() => addResult('打卡已记录', record.config.name)} />}
    {scheduleEditor && <OrbitScheduleEditor key={scheduleEditor.id} id={scheduleEditor.id} startEditing={scheduleEditor.edit}
      returnFocus={scheduleTrigger} onClose={() => setScheduleEditor(undefined)}
      onSaved={() => load.current()} />}

  </section>;
}
