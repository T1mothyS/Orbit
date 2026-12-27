import { hiddenCards, hiddenKey, latestReport, projectKey, type CardItem } from './home-cards';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, CalendarDays, CheckCircle2, ChevronDown, ChevronRight, ClipboardCheck, Layers2, Ellipsis, Newspaper, RefreshCw, Repeat2 } from 'lucide-react';
import { Button, IconButton, Sheet, SurfaceButton, useActionConfirmation } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import { computeHomeGreeting, formatHomeDate, type HomeRecommendation, type HomeSnapshot } from '../../utils/home';
import { formatCheckinHomeSubtitle, isOpenCheckinForHome, isSimpleCheckin, type CheckinEntry } from '../../utils/checkin';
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

const homeSnapshots = new Map<string, HomeSnapshot>();
const homeTimezoneKey = (userId: string) => 'orbit:home-timezone:' + userId;

function initialHomeTimezone(userId: string | undefined) {
  if (userId) {
    const stored = homeSnapshots.get(userId)?.timezone;
    if (stored) return stored;
    try {
      const timezone = window.sessionStorage.getItem(homeTimezoneKey(userId));
      if (timezone) return new Intl.DateTimeFormat('zh-CN', { timeZone: timezone }).resolvedOptions().timeZone;
    } catch { /* Storage can be unavailable or contain an invalid timezone. */ }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
}

function AttentionLink({ item, onRecord, onOpen, working, onExpand }: {
  item: CardItem; onRecord: (item: CheckinEntry) => void; onOpen: (item: CardItem) => void; working: boolean;
  onExpand?: () => void;
}) {
  const kind = item.kind ?? (item.source === 'reminder' ? 'recurring' : 'event');
  const Icon = kind === 'report' ? Newspaper : kind === 'recurring' ? Repeat2 : kind === 'todo' ? CheckCircle2 : kind === 'checkin' ? ClipboardCheck : CalendarDays;
  const content = <>
    <span className="home-item-icon" data-kind={kind}><Icon size={21} aria-hidden="true" /></span>
    <span className="home-item-copy"><strong>{item.title}</strong><span>{item.explanation}</span></span>
    <ChevronRight className="home-item-arrow" size={17} aria-hidden="true" />
  </>;
  if (onExpand) return <SurfaceButton className="home-attention-item" aria-label="展开全部提醒"
    aria-controls="home-focus-cards" onClick={onExpand}>{content}</SurfaceButton>;
  const entry = item.checkin;
  const localTarget = /[?&](schedule|task)=/.test(item.href);
  return entry ? <SurfaceButton className="home-attention-item home-checkin-card" disabled={working}
    aria-label={(isSimpleCheckin(entry.config) ? '完成打卡：' : '记录打卡：') + entry.config.name} onClick={() => onRecord(entry)}>{content}</SurfaceButton>
    : localTarget ? <SurfaceButton className="home-attention-item home-checkin-card" title={item.title} onClick={() => onOpen(item)}>{content}</SurfaceButton>
      : <Link to={item.href} className="home-attention-item" draggable={false} title={item.title}>{content}</Link>;
}

const cardMotionMs = 300;
const disclosureMotionMs = 220;
const wheelIdleMs = 180;
const deckStride = 105;
type DeckDirection = 'next' | 'prev';
interface DeckGesture {
  id: number;
  x: number;
  y: number;
  sampleY: number;
  sampleAt: number;
  lastAt: number;
  speed: number;
  dragging: boolean;
}

// These are the resting poses of the three visible layers and the hidden queue behind them.
const deckSlots = [
  { y: 0, z: 0, scale: 1, opacity: 1 },
  { y: 10, z: -24, scale: .96, opacity: .94 },
  { y: 20, z: -48, scale: .92, opacity: .86 },
  { y: 10, z: -90, scale: .84, opacity: .52 },
];

function deckPose(from: number, to: number, progress: number, arc: boolean) {
  const a = deckSlots[from], b = deckSlots[to];
  const mix = (start: number, end: number) => start + (end - start) * progress;
  const crest = Math.sin(Math.PI * progress);
  const behind = Math.max(0, 2 * progress - 1);
  const y = mix(a.y, b.y) - (arc ? 56 * crest : 0);
  return {
    transform: `translate3d(0, ${y}px, ${mix(a.z, b.z)}px) rotateX(${arc ? 16 * crest : 0}deg) scale(${mix(a.scale, b.scale)})`,
    opacity: arc ? 1 + (b.opacity - 1) * behind ** 2 : mix(a.opacity, b.opacity),
    zIndex: arc ? (progress < .5 ? 5 : 1) : 4 - from,
    filter: crest > 0 && progress < 1 && (arc ? behind > 0 : Math.min(from, to) > 0)
      ? `blur(${crest * (arc ? behind * 1.8 : .6)}px)` : undefined,
  };
}

// Invert the time axis of cubic-bezier(.22, 1, .36, 1), shared with the sheet's return motion.
function deckEase(time: number) {
  let low = 0, high = 1;
  for (let index = 0; index < 9; index++) {
    const t = (low + high) / 2;
    const inverse = 1 - t;
    const x = 3 * inverse * inverse * t * .22 + 3 * inverse * t * t * .36 + t * t * t;
    if (x < time) low = t; else high = t;
  }
  return 1 - (1 - (low + high) / 2) ** 3;
}

function AttentionCards({ items, onOptions, onRecord, onOpen, working, children }: {
  items: CardItem[]; onOptions: (item: CardItem) => void; onRecord: (item: CheckinEntry) => void; onOpen: (item: CardItem) => void; working: boolean; children?: ReactNode;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [disclosing, setDisclosing] = useState(false);
  const [drag, setDrag] = useState<{ direction: DeckDirection; progress: number; motion: 'dragging' | 'leaving' | 'returning' }>();
  const selected = Math.max(items.findIndex(item => item.id === selectedId), 0);
  const itemAt = (offset: number) => items[(selected + offset + items.length) % items.length];
  const visible = Math.min(items.length, 3);
  const lastLayer = Math.min(items.length - 1, 3);
  const cards = Array.from({ length: visible }, (_, depth) => ({ item: itemAt(depth), depth }));
  if (drag && items.length > 3) {
    const incoming = drag.direction === 'next' ? itemAt(3) : itemAt(-1);
    cards.push({ item: incoming, depth: 3 });
  }
  const stack = useRef<HTMLDivElement>(null);
  const expandedContent = useRef<HTMLDivElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const focusOnToggle = useRef(false);
  const wheelBurst = useRef({ at: -Infinity, delta: 0, fired: false });
  const frame = useRef<number>();
  const disclosureTimer = useRef<number>();
  const gesture = useRef<DeckGesture>();
  const suppressClick = useRef(false);

  function settle(direction: DeckDirection, progress: number, commit: boolean) {
    const nextId = commit ? itemAt(direction === 'next' ? 1 : -1)?.id : undefined;
    const finish = () => {
      frame.current = undefined;
      if (nextId) setSelectedId(nextId);
      setDrag(undefined);
    };
    if ((!commit && !progress) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const motion = commit ? 'leaving' : 'returning';
    const began = performance.now();
    const duration = commit ? cardMotionMs : disclosureMotionMs;
    setDrag({ direction, progress, motion });
    const step = (now: number) => {
      const time = (now - began) / duration;
      if (time >= 1) { finish(); return; }
      setDrag({ direction, progress: progress + ((commit ? 1 : 0) - progress) * deckEase(Math.max(0, time)), motion });
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  }

  function rotate(direction: DeckDirection) {
    if (expanded || items.length < 2 || gesture.current || frame.current !== undefined) return;
    settle(direction, 0, true);
  }

  function pose(depth: number) {
    if (!drag) return deckPose(depth, depth, 0, false);
    const { direction, progress } = drag;
    if (direction === 'next') {
      return depth === 0 ? deckPose(0, lastLayer, progress, true) : deckPose(depth, depth - 1, progress, false);
    }
    return depth === lastLayer ? deckPose(0, lastLayer, 1 - progress, true) : deckPose(depth, depth + 1, progress, false);
  }

  const hold = useRef<number>();
  function showOptions() {
    window.clearTimeout(hold.current);
    gesture.current = undefined;
    suppressClick.current = true;
    onOptions(itemAt(0));
  }

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) {
      window.clearTimeout(hold.current);
      return;
    }
    suppressClick.current = false;
    const top = event.target instanceof Element && event.target.closest<HTMLElement>('.home-deck-card[data-depth="0"] > :is(a, button)');
    if (!top || expanded || frame.current !== undefined) return;
    setSelectedId(itemAt(0).id);
    const { clientX: x, clientY: y, pointerId: id, timeStamp: at } = event;
    // Capturing on the action itself preserves ordinary link/button clicks inside the dead zone.
    top.setPointerCapture(id);
    hold.current = window.setTimeout(() => { if (top.isConnected) showOptions(); }, 550);
    gesture.current = { id, x, y, sampleY: y, sampleAt: at, lastAt: at, speed: 0, dragging: false };
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    const y = event.clientY - start.y;
    const x = event.clientX - start.x;
    if (!start.dragging) {
      if (Math.hypot(x, y) < 8) return;
      window.clearTimeout(hold.current);
      if (items.length < 2 || Math.abs(x) >= Math.abs(y)) {
        gesture.current = undefined;
        suppressClick.current = true;
        return;
      }
    }
    start.dragging = true;
    suppressClick.current = true;
    const elapsed = event.timeStamp - start.sampleAt;
    if (elapsed > 0) start.speed = (event.clientY - start.sampleY) / elapsed;
    if (elapsed >= 32) {
      start.sampleY = event.clientY;
      start.sampleAt = event.timeStamp;
    }
    start.lastAt = event.timeStamp;
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDrag({ direction: y < 0 ? 'next' : 'prev', progress: Math.min(1, Math.abs(y) / deckStride), motion: 'dragging' });
    }
  }

  function endPointer(event: ReactPointerEvent<HTMLDivElement>, cancelled = false) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    gesture.current = undefined;
    window.clearTimeout(hold.current);
    if (!start.dragging) return;
    const y = event.clientY - start.y;
    const fast = Math.abs(y) >= 12 && event.timeStamp - start.lastAt <= 90
      && start.speed * Math.sign(y) >= .55;
    const direction = drag?.direction || (y < 0 ? 'next' : 'prev');
    settle(direction, drag?.progress ?? 0, !cancelled && (Math.abs(y) >= 40 || fast));
  }

  useEffect(() => () => {
    window.clearTimeout(hold.current);
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    window.clearTimeout(disclosureTimer.current);
  }, []);
  useLayoutEffect(() => {
    const element = stack.current;
    if (!element || expanded || items.length < 2) return;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      const now = performance.now();
      const burst = wheelBurst.current;
      if (now - burst.at > wheelIdleMs) { burst.delta = 0; burst.fired = false; }
      burst.at = now;
      burst.delta += event.deltaY;
      if (!burst.fired && Math.abs(burst.delta) >= (event.deltaMode === 0 ? 18 : 1)) {
        burst.fired = true;
        rotate(burst.delta > 0 ? 'next' : 'prev');
      }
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
        {(!expanded || disclosing) && <div ref={stack} className="home-card-deck" data-count={visible}
          data-motion={drag?.motion} data-direction={drag?.direction} aria-hidden={expanded || undefined}
          onContextMenu={event => {
            event.preventDefault();
            if (!drag && event.target instanceof Element && event.target.closest('[data-depth="0"]')) showOptions();
          }}
          onPointerDown={pointerDown} onPointerMove={pointerMove}
          onPointerUp={event => endPointer(event)} onPointerCancel={event => endPointer(event, true)}
          onLostPointerCapture={event => endPointer(event, true)}
          onClickCapture={event => {
            if (suppressClick.current && event.detail !== 0) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}>
          {cards.map(({ item, depth }) => <div key={item.id} className="home-deck-card" data-depth={depth}
            style={pose(depth)} ref={element => { if (element) element.inert = depth >= visible; }}>
            <AttentionLink item={item} onRecord={onRecord} onOpen={onOpen} onExpand={depth ? toggle : undefined} working={working} />
          </div>)}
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
    <div className="home-attention-actions">{items.length > 1 && <>
      <Button variant="quiet" size="small" disabled={expanded} className="home-card-number"
        aria-label={`切换到下一条提醒，当前第 ${selected + 1} 条，共 ${items.length} 条`}
        onClick={() => rotate('next')} leadingIcon={<Layers2 size={15} aria-hidden="true" />}>
        {selected + 1} / {items.length}
      </Button>
      <IconButton ref={expandButton} label={expanded ? '收起提醒' : '展开全部提醒'} variant="quiet"
        aria-controls="home-focus-cards" aria-expanded={expanded} onClick={toggle}><ChevronDown size={18} aria-hidden="true" /></IconButton>
    </>}{children}
      {!expanded && <IconButton label="当前卡片更多操作" variant="quiet" onClick={showOptions}><Ellipsis size={18} /></IconButton>}
    </div>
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
  const userId = user?.id;
  const [daily, setDaily] = useState<CardItem>();
  const [dailyError, setDailyError] = useState(false);
  const [options, setOptions] = useState<CardItem>();
  const [skipped, setSkipped] = useState<string[]>([]);
  const [hidden, setHidden] = useState(() => userId ? hiddenCards(userId) : []);
  const [storageError, setStorageError] = useState(false);
  function saveHidden(next: string[]) {
    if (!userId) return;
    setHidden(next);
    try {
      localStorage.setItem(hiddenKey(userId), JSON.stringify(next));
      setStorageError(false);
    } catch { setStorageError(true); }
  }
  const [snapshot, setSnapshot] = useState(() => userId ? homeSnapshots.get(userId) : undefined);
  const [initialTimezone] = useState(() => initialHomeTimezone(userId));
  const [now, setNow] = useState(() => new Date());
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
    if (!snapshot || !isOpenCheckinForHome(item, Date.now())) return;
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
      if (userId) void latestReport(userId, authHeaders(), controller.signal).then(item => {
        if (controller.signal.aborted) return;
        setDaily(item);
        setDailyError(false);
      }).catch(() => {
        if (!controller.signal.aborted) { setDaily(undefined); setDailyError(true); }
      });
      setBusy(true);
      setError(false);
      try {
        const response = await fetch('/api/home', { headers: authHeaders(), signal: controller.signal });
        if (!response.ok) throw new Error('首页读取失败');
        const rules: HomeSnapshot = await response.json();
        if (controller.signal.aborted) return;
        if (userId) {
          homeSnapshots.set(userId, rules);
          try { window.sessionStorage.setItem(homeTimezoneKey(userId), rules.timezone); }
          catch { /* The same account's snapshot still supplies the in-memory timezone. */ }
        }
        setSnapshot(rules);
        setRecommendation(undefined);
        if (!rules.aiAvailable || (rules.aiManualOnly && !refresh)) return;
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
    const updateClock = () => { if (document.visibilityState === 'visible') setNow(new Date()); };
    const onVisibilityChange = () => { updateClock(); update(); };
    load.current();
    window.addEventListener('orbit:data-change', update);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const interval = window.setInterval(update, 5 * 60_000);
    const clock = window.setInterval(updateClock, 60_000);
    return () => {
      active?.abort();
      window.removeEventListener('orbit:data-change', update);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(interval);
      window.clearInterval(clock);
    };
  }, [authHeaders, userId]);
  const timezone = snapshot?.timezone ?? initialTimezone;
  const candidates: CardItem[] = (recommendation?.items ?? snapshot?.items ?? []).flatMap(item => {
    if (!item.checkin) return item.kind === 'checkin' || item.source === 'checkin' ? [] : [item];
    return isOpenCheckinForHome(item.checkin, now.getTime())
      ? [{ ...item, explanation: formatCheckinHomeSubtitle(item.checkin, timezone) }] : [];
  });
  if (daily) candidates.push(daily);
  const items = candidates.filter(item => !skipped.includes(item.id) && !hidden.includes(projectKey(item)));
  const [salutation, rest] = computeHomeGreeting(now, timezone).split('，', 2);
  const date = formatHomeDate(now, timezone);

  const engaged = !!(conversationId || creating || sendError || results.length);
  function openSchedule(id: string, edit = false) {
    scheduleTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setScheduleEditor({ id, edit });
  }
  function openAttention(item: CardItem) {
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
    if (prepared || !command && !unknown && text) {
      const prompt = prepared?.text ?? text;
      const title = text || (command?.id === 'today' ? '今日梳理' : '每日回顾');
      return send(prompt, prepared?.scopes ?? scopes, line, title);
    }
    if (!command && !unknown && !scopes.length) return false;
    const day = snapshot?.date ?? localCheckinTime(new Date(), timezone).split('T')[0];
    const result: OrbitActionResult = {
      id: crypto.randomUUID(), at: new Date().toISOString(), command: line,
      content: !unknown && !command && scopes.length ? <p className="home-session-status">请在引用后输入想问的问题。</p>
        : <HomeCommandCard command={command} argument={text} day={day} onOpenAdmin={onOpenAdmin} />,
    };
    setResults(current => [...current, result]);
    return true;
  }
  const attention = <div className="home-inner">
        <header className="home-greeting">
          <time dateTime={localCheckinTime(now, timezone).split('T')[0]} aria-hidden={items.length === 0 || undefined}>{date}</time>
          <h1>{salutation}！</h1>
          <p>{rest || '今天想先做什么？'}</p>
        </header>
        <div className="home-attention-slot">{items.length > 0 && <section className="home-attention" data-stacked={items.length > 1 || undefined} aria-label="值得关注">
          <AttentionCards items={items} onOptions={setOptions} onRecord={recordCheckin} onOpen={openAttention} working={working}>
            {snapshot?.aiAvailable && <IconButton label={snapshot.aiManualOnly ? '用 ChatGPT 刷新首页推荐' : '刷新首页推荐'} variant="quiet" disabled={busy}
              onClick={() => load.current(true)}><RefreshCw size={16} aria-hidden="true" /></IconButton>}
          </AttentionCards>
          {recommendation?.status === 'error' && <p role="status">AI 推荐暂不可用，已显示按时间和优先级选出的事项。</p>}
          {recommendation?.status === 'cooldown' && <p role="status">稍后可再次刷新推荐。</p>}
        </section>}
          {(hidden.length > 0 || skipped.length > 0) && <div className="home-attention-actions">
            {skipped.length > 0 && <Button size="small" variant="quiet" onClick={() => setSkipped([])}>恢复本次跳过</Button>}
            {hidden.length > 0 && <Button size="small" variant="quiet" onClick={() => saveHidden([])}>恢复全部隐藏项目（{hidden.length}）</Button>}
          </div>}
          {storageError && <p role="status">浏览器无法保存，设置仅本次有效。</p>}
          {dailyError && <div className="home-error" role="status">暂时无法更新日报。<Button size="small" variant="quiet" onClick={() => load.current()}>重试</Button></div>}
        </div>
        <Sheet open={!!options} title="卡片选项" description={options?.title}
          onOpenChange={open => { if (!open) setOptions(undefined); }}>
          {options && <div className="home-card-options">
            <Button variant="secondary" onClick={() => {
              setSkipped(current => [...current, options.id]);
              setOptions(undefined);
            }}>本次跳过</Button>
            <span>重新进入首页后可再次显示。</span>
            <Button variant="secondary" onClick={() => {
              saveHidden([...new Set([...hidden, projectKey(options)])]);
              setOptions(undefined);
            }}>{options.source === 'report' ? '不再显示日报' : '不再显示此项目'}</Button>
            <span>仅影响本机首页，可随时恢复。原有提醒和记录不变。</span>
          </div>}
        </Sheet>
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
