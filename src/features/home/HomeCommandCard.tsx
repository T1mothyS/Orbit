import { PendingInlineDraft, useInlineDraft } from '../../hooks/useInlineDraft';
import { usePlannedCheckin } from '../checkin/usePlannedCheckin';
import { Activity, Bell, BookOpen, CalendarDays, ClipboardCheck, FileSearch, Inbox, LayoutGrid, Newspaper, NotebookPen, Search, ShieldCheck, type LucideIcon } from 'lucide-react';
import { createContext, lazy, Suspense, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ScheduleMatches, useScheduleVerification } from '../../components/calendar/ScheduleVerification';
import { usePageRequest } from '../../hooks/usePageRequest';
import { createCalendarSchedule } from '../../services/schedules';
import { uncertainWrite } from '../../utils/writeRecovery';
import { useAuth } from '../../hooks/useAuth';
import { Button, DatePicker, FormField, InlineNotice, Input, LoadingState, SearchField, Textarea, TimePicker } from '../../ui';
import { CHECKIN_NOTE_LIMIT, checkinRecordSummary, isSimpleCheckin, type CheckinDay, type CheckinEntry, type CheckinMonth, type CheckinRecord } from '../../utils/checkin';
import { safeChatHref } from '../../utils/chat-markdown';
import { checkinChanged, checkinRequest, checkinTimeLabel, undoCheckin, type RecordTarget } from '../checkin/api';
import { RecordSheet } from '../checkin/RecordSheet';
import { ActionResultCard, CommandResultCard, NavigationResultCard, ResultNavigationRow, type ResultDestination } from './CommandResultCard';
import type { HomeAction, HomeMenuItem } from './home-commands';

const ReminderPage = lazy(() => import('../../components/ReminderPage').then(module => ({ default: module.ReminderPage })));
type Command = Extract<HomeMenuItem, { kind: 'command' }>;
type Headers = ReturnType<typeof useAuth>['authHeaders'];

async function request<T>(headers: Headers, path: string, init?: RequestInit): Promise<T> {
  const deadline = AbortSignal.timeout(20_000);
  const response = await fetch(path, {
    ...init, headers: { ...headers(), ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作暂未完成，请重试');
  return data as T;
}

function useCardAction() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError((cause as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  return { busy, error, setError, run };
}

const scheduleDestination = { title: '日程', icon: CalendarDays, href: '/schedule' };
const reminderDestination = { title: '周期提醒', icon: Bell, href: '/reminders' };
const checkinDestination = { title: '打卡', icon: ClipboardCheck, href: '/checkin' };

function NoteCard({ argument }: { argument: string }) {
  const { authHeaders } = useAuth();
  const [draft, setDraft] = useState(argument);
  const [attempt, setAttempt] = useState(argument);
  const [item, setItem] = useState<{ id: string; content: string }>();
  const [deleted, setDeleted] = useState(false);
  const { busy, error, run } = useCardAction();
  useInlineDraft(!item && (busy || !!attempt || !!draft.trim()));
  const started = useRef(false);
  function save(text: string) {
    setAttempt(text);
    return run(async () => {
      const data = await request<{ items: Array<{ id: string; content: string }> }>(authHeaders, '/api/note-items', {
        method: 'POST', body: JSON.stringify({ contents: [text] }),
      });
      const saved = data.items?.[0];
      if (!saved?.id || typeof saved.content !== 'string') throw new Error('未取得记事保存回执');
      setItem(saved);
      window.dispatchEvent(new Event('orbit:notes-change'));
    });
  }
  function undo() {
    if (!item) return;
    void run(async () => {
      await request(authHeaders, '/api/note-items/' + encodeURIComponent(item.id), { method: 'DELETE' });
      setDeleted(true);
      window.dispatchEvent(new Event('orbit:notes-change'));
    });
  }
  useEffect(() => {
    if (started.current || !argument) return;
    started.current = true;
    void save(argument);
  }, [argument]);
  if (!attempt) return <CommandResultCard title="速记" icon={NotebookPen}>
    <form className="home-inline-form" onSubmit={event => { event.preventDefault(); if (draft.trim()) void save(draft.trim()); }}>
      <Textarea aria-label="速记内容" rows={3} value={draft} maxLength={CHECKIN_NOTE_LIMIT} disabled={busy} onChange={event => setDraft(event.target.value)} />
      <Button type="submit" variant="primary" disabled={!draft.trim()} loading={busy}>保存速记</Button>
    </form>
  </CommandResultCard>;
  const destination = item && !deleted ? { title: 'AI 记事板', icon: NotebookPen, href: '/assistant?note=' + encodeURIComponent(item.id) } : undefined;
  const body = item?.content ?? attempt;
  if (error) return <ActionResultCard state="error" title={item ? '撤销记事失败' : '记事保存失败'} body={body} error={error}
    destination={destination} retry={item ? undo : () => void save(attempt)}>
    {!item && <Button className="home-result-edit" variant="quiet" size="small" onClick={() => setAttempt('')}>编辑正文</Button>}
  </ActionResultCard>;
  const loading = busy || !item;
  return <ActionResultCard state={deleted ? 'undone' : loading ? 'loading' : 'success'}
    title={deleted ? '已撤销记事' : loading ? item ? '正在撤销…' : '正在保存…' : '已加入 AI 记事板'}
    body={body} destination={loading ? undefined : destination}
    undo={!deleted && !loading ? { label: '撤销记事', onPress: undo } : undefined} />;
}

// Command results retain the element created on submission. Only the
// marker follows the live clock, including a late timezone refresh.
export const HomeToday = createContext<string | undefined>(undefined);

function ScheduleCard({ day }: { day: string }) {
  const today = useContext(HomeToday) ?? day;
  const id = useId();
  const request = usePageRequest();
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(day);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('10:00');
  const [saved, setSaved] = useState<{ name: string; verified: boolean }>();
  const { busy, error, setError, run } = useCardAction();
  const { pending, matches, hold, check, resume } = useScheduleVerification(request, setError);
  useInlineDraft(!saved && (busy || !!pending || !!title.trim() || date !== day || start !== '09:00' || end !== '10:00'));
  const message = useRef<HTMLDivElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const resumeDraft = useRef(false);
  useLayoutEffect(() => {
    if (busy) return;
    if (error) message.current?.focus();
    else if (resumeDraft.current) {
      resumeDraft.current = false;
      titleField.current?.focus();
    }
  }, [busy, error, pending]);

  function complete(name: string, verified: boolean) {
    setSaved({ name, verified });
    window.dispatchEvent(new Event('orbit:data-change'));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || pending || busy) return;
    const draft = {
      title: title.trim(), type: 'event' as const, all_day: false,
      start_time: date + 'T' + start + ':00', end_time: date + 'T' + end + ':00',
    };
    void run(async () => {
      try { complete((await createCalendarSchedule(request, draft)).title, false); }
      catch (cause) {
        if (!uncertainWrite(cause)) throw cause;
        hold(draft);
      }
    });
  }

  if (saved) return <ActionResultCard state="success" title={saved.verified ? '日程已核对' : '日程已创建'} body={saved.name} destination={scheduleDestination} />;
  return <CommandResultCard title="新建日程" icon={CalendarDays}>
    <form className="home-inline-form" onSubmit={submit} onKeyDown={event => {
      // Returning focus from the comparison must not submit on a held Enter.
      if (event.key === 'Enter' && event.repeat) event.preventDefault();
    }}>
      <fieldset className="orbit-form-fields home-inline-form" disabled={busy || !!pending}>
        <FormField id={id + '-title'} label="日程标题"><Input ref={titleField} id={id + '-title'} aria-label="日程标题" maxLength={200} required value={title} onChange={event => setTitle(event.target.value)} /></FormField>
        <FormField id={id + '-date'} label="日期"><DatePicker id={id + '-date'} label="日程日期" required today={today} value={date} onChange={setDate} onDraftChange={setDate} /></FormField>
        <div className="home-inline-pair"><TimePicker label="开始时间" value={start} onChange={setStart} /><TimePicker label="结束时间" value={end} onChange={setEnd} /></div>
      </fieldset>
      {error && <div tabIndex={-1} ref={message}><InlineNotice tone="danger" title={error} /></div>}
      <ScheduleMatches matches={matches} onResume={() => { resumeDraft.current = true; resume(); }}
        onVerified={() => complete(title.trim(), true)} confirmLabel="确认已保存" />
      {pending ? <Button type="button" variant="primary" onClick={() => void run(check)} loading={busy}>核对日程</Button>
        : <Button type="submit" variant="primary" disabled={!title.trim() || !date} loading={busy}
          onClick={event => { if (event.detail > 1) event.preventDefault(); }}>添加日程</Button>}
    </form>
  </CommandResultCard>;
}

function ReminderCard({ argument }: { argument: string }) {
  const [saved, setSaved] = useState('');
  if (saved) return <ActionResultCard state="success" title="周期提醒已创建" body={saved} destination={reminderDestination} />;
  return <CommandResultCard title="新建周期提醒" icon={Bell}>
    <Suspense fallback={<>
      <PendingInlineDraft dirty={!!argument} />
      <LoadingState label="正在打开表单…" />
    </>}>
      <ReminderPage inline={{ presentation: 'card', initialName: argument.slice(0, 80), onClose: () => undefined, onSaved: setSaved }} />
    </Suspense>
  </CommandResultCard>;
}

function useCardData<T>(url: string | undefined, refresh: number) {
  const { authHeaders } = useAuth();
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError('');
    if (url) void request<T>(authHeaders, url, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setData(value);
    }).catch(cause => { if (!controller.signal.aborted) setError((cause as Error).message); });
    return () => controller.abort();
  }, [authHeaders, refresh, url]);
  return { data, error, loading: !!url && !data && !error };
}

function CheckinCard({ argument }: { argument: string }) {
  const { authHeaders } = useAuth();
  const [refresh, reload] = useState(0);
  const [editing, setEditing] = useState<RecordTarget>();
  const [last, setLast] = useState<{ record: CheckinRecord; name: string; undone?: boolean }>();
  const quick = usePlannedCheckin();
  const { data, error: readError, loading } = useCardData<CheckinDay>('/api/checkin/day', refresh);
  const { busy, error, run } = useCardAction();
  useEffect(() => {
    const update = () => reload(value => value + 1);
    window.addEventListener('orbit:data-change', update);
    return () => window.removeEventListener('orbit:data-change', update);
  }, []);
  function open(item: CheckinEntry) {
    if (!data) return;
    const target = { projectId: item.projectId, config: item.config, day: item.day, today: data.today, timezone: data.timezone, instance: item };
    if (!isSimpleCheckin(item.config)) { setEditing(target); return; }
    void run(async () => {
      const saved = await quick.submit(item, data.timezone, { outcome: 'completed', numberValue: null, choices: [], note: '', photoIds: [] });
      if (!saved) return;
      setLast({ record: saved, name: item.config.name });
      checkinChanged();
    });
  }
  const items = data?.instances.filter(item => item.state === 'open' && item.config.name.toLowerCase().includes(argument.toLowerCase())) ?? [];
  const list = <>
    {quick.feedback}
    {(error || readError) && <InlineNotice tone="danger" title={error || readError} />}
    {readError && <Button variant="quiet" size="small" onClick={() => reload(value => value + 1)}>重试</Button>}
    {loading && <LoadingState label="正在读取打卡…" />}
    {editing ? <RecordSheet inline target={editing} onClose={() => setEditing(undefined)}
      onSaved={record => setLast({ record, name: editing.config.name })} />
      : items.length ? <ul className="home-command-list">{items.map(item => <li key={item.instanceId}>
        <span>{item.config.name} · {checkinTimeLabel(item.startsAt, data!.today, data!.timezone)}</span>
        <Button variant="quiet" size="small" disabled={busy || quick.blocked(item)} onClick={() => open(item)}>{isSimpleCheckin(item.config) ? '完成' : '记录'}</Button>
      </li>)}</ul> : data && <p>{argument ? '没有匹配的可打卡项目。' : '当前没有待填写的打卡。'}</p>}
  </>;
  if (last) {
    const { record, name, undone } = last;
    const details = [name, checkinRecordSummary(record)].filter(Boolean).join(' · ');
    return <ActionResultCard label="今日可打卡" state={undone ? 'undone' : 'success'} title={undone ? '已撤销打卡' : '已记录打卡'}
      body={details} destination={checkinDestination} undo={!busy && !undone ? { label: '撤销打卡', onPress: () => void run(async () => {
        await undoCheckin(authHeaders, record.id);
        setLast({ ...last, undone: true });
        checkinChanged();
      }) } : undefined}>
      <div className="home-result-continuation">{list}</div>
    </ActionResultCard>;
  }
  return <CommandResultCard title="今日可打卡" icon={ClipboardCheck} destination={checkinDestination}>{list}</CommandResultCard>;
}

function SearchCard({ argument }: { argument: string }) {
  const [draft, setDraft] = useState(argument);
  const [query, setQuery] = useState(argument);
  const [refresh, reload] = useState(0);
  const url = query && '/api/search?' + new URLSearchParams({ q: query, scope: 'all', limit: '8' });
  const { data, error, loading } = useCardData<{ results: Array<{ id: string; type: string; title: string; snippet?: string; target: { path: string } }> }>(url || undefined, refresh);
  return <CommandResultCard title="全站搜索" icon={Search}>
    <form className="home-inline-actions home-search-input" onSubmit={event => { event.preventDefault(); setQuery(draft.trim()); reload(value => value + 1); }}>
      <SearchField label="搜索关键词" value={draft} maxLength={200} onValueChange={value => { setDraft(value); if (!value) setQuery(''); }}
        placeholder="搜索日程、记事、日报…" focusIndicator="border" />
      <Button type="submit" disabled={!draft.trim()} loading={loading}>搜索</Button>
    </form>
    {error && <InlineNotice tone="danger" title={error} />}
    {data && (!data.results.length ? <p>没有找到匹配内容。</p> : <ul className="home-command-list">{data.results.map(result => {
      const href = safeChatHref(result.target.path);
      return <li key={result.type + ':' + result.id}>{href?.startsWith('/')
        ? <ResultNavigationRow href={href} title={result.title} description={result.snippet} />
        : <div className="home-result-label"><strong>{result.title}</strong>{result.snippet && <span>{result.snippet}</span>}</div>}</li>;
    })}</ul>)}
  </CommandResultCard>;
}

const navigation: Partial<Record<HomeAction, { icon: LucideIcon; description: string }>> = {
  research: { icon: FileSearch, description: '查看已保存的研究观点与证据' },
  import: { icon: Inbox, description: '预览邮件资料并确认导入' },
  help: { icon: BookOpen, description: '查阅日程、对话和通知的使用方法' },
  tools: { icon: LayoutGrid, description: '浏览和使用 Orbit 独立工具' },
  experience: { icon: NotebookPen, description: '整理个人经历并预览记录' },
};

function OverviewCard({ command, destination }: { command: Command; destination: ResultDestination }) {
  const [refresh, reload] = useState(0);
  const { id, label } = command;
  const url = id === 'report' ? '/api/daily-reports?limit=1&offset=0&view=received' : id === 'stats' ? '/api/checkin/month' : undefined;
  const { data, error, loading } = useCardData<CheckinMonth & { reports?: Array<{ reportDate?: string; date?: string; title?: string; headline?: string; excerpt?: string; summary?: string }> }>(url, refresh);
  const activity = useCardData<{ activity: { actualCompleted: number; created: number; notesAdded: number } }>(
    id === 'stats' ? '/api/orbit/statistics?period=month' : undefined, refresh);
  const report = data?.reports?.[0];
  return <CommandResultCard title={label} icon={destination.icon} destination={destination}>
    {(loading || activity.loading) && <LoadingState label="正在读取概览…" />}
    {(error || activity.error) && <><InlineNotice tone="danger" title={error || activity.error} /><Button variant="quiet" size="small" onClick={() => reload(value => value + 1)}>重试</Button></>}
    {id === 'report' && data && <p>{report ? [report.reportDate || report.date, report.headline || report.title, (report.excerpt || report.summary)?.slice(0, 160)].filter(Boolean).join(' · ') : '暂无已发布日报。'}</p>}
    {id === 'stats' && data && <p>{data.month} · 计划完成 {data.completed}/{data.planned} · 随手记 {data.adHoc} 条 · 全勤 {data.perfectDays} 天</p>}
    {activity.data && <p>本月事项新增 {activity.data.activity.created} 条 · 完成 {activity.data.activity.actualCompleted} 条 · AI 记事新增 {activity.data.activity.notesAdded} 条</p>}
  </CommandResultCard>;
}

export function HomeCommandCard({ command, argument, day, onOpenAdmin }: { command?: Command; argument: string; day: string; onOpenAdmin?: () => void }) {
  const { user } = useAuth();
  switch (command?.id) {
    case 'note': return <NoteCard argument={argument} />;
    case 'schedule': return <ScheduleCard day={day} />;
    case 'reminder': return <ReminderCard argument={argument} />;
    case 'checkin': return <CheckinCard argument={argument} />;
    case 'search': return <SearchCard argument={argument} />;
    case 'report': return <OverviewCard command={command} destination={{ title: '查看情报日报', icon: Newspaper, href: command.href! }} />;
    case 'stats': return <OverviewCard command={command} destination={{ title: '查看活动报告', icon: Activity, href: command.href! }} />;
    case 'admin': if (user?.role === 'admin' && onOpenAdmin) return <NavigationResultCard title="管理面板"
      icon={ShieldCheck} description="系统配置与运行管理" onPress={onOpenAdmin} />;
      break;
    default: {
      const destination = command && navigation[command.id];
      if (command?.href && destination) return <NavigationResultCard {...destination} title={command.label} href={command.href} />;
    }
  }
  return <CommandResultCard title="找不到这条指令"><p>输入 / 或点击加号查看可用指令。</p></CommandResultCard>;
}
