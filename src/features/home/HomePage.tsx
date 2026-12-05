import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CalendarDays, CheckCircle2, ChevronDown, ChevronRight, ClipboardCheck, Layers2, RefreshCw, Repeat2 } from 'lucide-react';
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

export function HomePage({ onOpenAdmin }: { onOpenAdmin?: () => void }) {
  const navigate = useNavigate(), { authHeaders, user } = useAuth();
  const confirmation = useActionConfirmation();
  const [conversationId, setConversationId] = useState('');
  const [submission, setSubmission] = useState<EmbeddedOrbitSubmission>();
  const [creating, setCreating] = useState(false);
  const [sendError, setSendError] = useState('');
  const [overviewOpen, setOverviewOpen] = useState(false);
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
    setOverviewOpen(false);
  }
  function reset() {
    creation.current?.abort();
    creation.current = undefined;
    pending.current?.finish(false);
    setConversationId('');
    setSendError('');
    setCreating(false);
    setOverviewOpen(false);
    setResults([]);
    setComposerGeneration(current => current + 1);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.home-composer input')?.focus({ preventScroll: true }));
  }
  async function send(text: string, scopes: ChatContextScope[], line: string) {
    if (creation.current || pending.current) return false;
    setOverviewOpen(false);
    setSendError('');
    if (!conversationId) {
      const controller = new AbortController();
      creation.current = controller;
      setCreating(true);
      try {
        const response = await fetch('/api/orbit/conversations', {
          method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '首页 · ' + [...text].slice(0, 50).join('') }),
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
      return send(prompt, prepared?.scopes ?? scopes, line);
    }
    if (!command && !unknown && !scopes.length) return false;
    const at = Date.now();
    const day = snapshot?.date ?? localCheckinTime(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone).split('T')[0];
    setResults(current => [...current,
      { id: crypto.randomUUID(), at: new Date(at).toISOString(), command: line },
      { id: crypto.randomUUID(), at: new Date(at + 1).toISOString(),
        content: !command && scopes.length ? <p className="home-session-status">请在引用后输入想问的问题。</p> : <HomeCommandCard command={command} argument={text} day={day} onOpenAdmin={onOpenAdmin} /> },
    ]);
    setOverviewOpen(false);
    return true;
  }
  const attention = <div className="home-inner" id="home-overview-details">
        <header className="home-greeting">
          {primary && date && snapshot && <time dateTime={snapshot.date}>{date}</time>}
          <h1>{salutation}！</h1>
          <p>{rest || '今天想先做什么？'}</p>
        </header>
        {primary && <section className="home-attention" aria-label="值得关注">
          <div className="home-cards" id="home-focus-cards" data-depth={expanded ? undefined : items.length}>
            {expanded ? <ul>{items.map(item => <li key={item.id}><AttentionLink item={item} onRecord={recordCheckin} onOpen={openAttention} working={working} /></li>)}</ul>
              : <AttentionLink item={primary} onRecord={recordCheckin} onOpen={openAttention} working={working} />}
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
      </div>;

  return <section className="home-overview" data-engaged={engaged || undefined}>
    {confirmation.dialog}
    {engaged ? <>
      <div className="home-session-bar">
        <Button variant="quiet" size="small" aria-expanded={overviewOpen} aria-controls="home-overview-details"
          leadingIcon={<ChevronDown size={15} aria-hidden="true" />} onClick={() => setOverviewOpen(open => !open)}>{salutation} · {primary ? '值得关注' : '首页概览'}</Button>
        <Button variant="quiet" size="small" onClick={reset}>回到清爽首页</Button>
        {conversationId && <Button variant="quiet" size="small" onClick={() => navigate('/assistant?conversation=' + encodeURIComponent(conversationId))}>转入对话继续深聊</Button>}
      </div>
      {overviewOpen && <div className="home-session-overview">{attention}</div>}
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
