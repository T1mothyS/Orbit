import { useSnapshotRead } from '../../hooks/useSnapshotRead';
import { sameOpenSlot } from '../../services/checkin-slots';
import { shiftedDateKey } from '../../utils/date-key';
import { dateInZone, zonedDayStart } from '../../utils/schedule-time';
import { readCheckinDay, readCheckinMonth } from '../../services/checkin-read';
import { readActivityMonth } from '../../services/activity-reports';
import { readReportPage } from '../reports/report-data';
import { useSearch } from '../../hooks/useSearch';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { readQuickNoteMatches, saveQuickNote } from '../../services/quick-note';
import { PendingInlineDraft, useInlineDraft } from '../../hooks/useInlineDraft';
import { usePlannedCheckin } from '../checkin/usePlannedCheckin';
import { Activity, Bell, BookOpen, CalendarDays, ClipboardCheck, FileSearch, Inbox, LayoutGrid, Newspaper, NotebookPen, Search, ShieldCheck, type LucideIcon } from 'lucide-react';
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ScheduleMatches, useScheduleVerification } from '../../components/calendar/ScheduleVerification';
import { usePageRequest } from '../../hooks/usePageRequest';
import { createCalendarSchedule } from '../../services/schedules';
import { uncertainWrite } from '../../utils/writeRecovery';
import { useAuth } from '../../hooks/useAuth';
import { Button, DatePicker, FormField, InlineNotice, Input, LoadingState, ReadFailure, SearchField, Textarea, TimePicker } from '../../ui';
import { CHECKIN_NOTE_LIMIT, checkinRecordSummary, isOpenCheckinForHome, isSimpleCheckin, type CheckinEntry, type CheckinRecord } from '../../utils/checkin';
import { safeChatHref } from '../../utils/chat-markdown';
import { checkinChanged, checkinTimeLabel, undoCheckin, type RecordTarget } from '../checkin/api';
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
  const fetcher = usePageRequest();
  const [matches, setMatches] = useState<(string | null)[]>();
  const [verified, setVerified] = useState(false);
  const { busy, error, run } = useCardAction();
  useInlineDraft(!item && !verified && (busy || !!attempt || !!draft.trim()));
  const started = useRef(false);

  async function check(text: string, message = '') {
    let found: (string | null)[];
    try { found = await readQuickNoteMatches(fetcher, text); }
    catch {
      setMatches([]);
      throw new Error('暂时无法核对记事，已保留正文。请先核对再保存。');
    }
    if (!found.length) {
      setMatches(undefined);
      throw new Error(message + '记事板中未找到相同正文，请核对后再重试。');
    }
    setMatches(found);
  }

  const checkAgain = () => run(() => check(attempt));
  useReconnectRead(matches?.length === 0 && !busy, checkAgain);
  function save(text: string) {
    setAttempt(text);
    return run(async () => {
      try { setItem(await saveQuickNote(fetcher, text)); }
      catch (cause) {
        if (!uncertainWrite(cause)) throw cause;
        return check(text, cause instanceof Error ? cause.message + ' ' : '');
      }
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
    // Only submit from the live effect after React's development replay.
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      started.current = true;
      void save(argument);
    });
    return () => { active = false; };
  }, [argument]);
  if (!attempt) return <CommandResultCard title="速记" icon={NotebookPen}>
    <form className="home-inline-form" onSubmit={event => { event.preventDefault(); if (draft.trim()) void save(draft.trim()); }}>
      <Textarea aria-label="速记内容" rows={3} value={draft} maxLength={CHECKIN_NOTE_LIMIT} disabled={busy} onChange={event => setDraft(event.target.value)} />
      <Button type="submit" variant="primary" disabled={!draft.trim()} loading={busy}>保存速记</Button>
    </form>
  </CommandResultCard>;
  if (verified) return <ActionResultCard state="success" title="已核对记事" body={attempt} />;
  if (matches) return <ActionResultCard state={busy ? 'loading' : 'error'}
    title={busy ? '正在核对记事…' : '记事保存待确认'} body={attempt}
    error={busy ? undefined : error || `记事板中有 ${matches.length} 条相同正文，请确认是否已保存。`}>
    {!busy && (matches.length ? <div className="home-inline-form">
      {matches.map((time, index) => <p key={index}>{time ? <time dateTime={time}>
        创建于 {new Date(time).toLocaleString('zh-CN', { hour12: false })}</time> : '创建时间未知'}</p>)}
      <Button variant="quiet" onClick={() => { setMatches(undefined); setAttempt(''); }}>都不是本次新增</Button>
      <Button variant="quiet" onClick={() => setVerified(true)}>已确认保存</Button>
    </div> : <Button variant="quiet" onClick={() => void checkAgain()}>核对记事</Button>)}
  </ActionResultCard>;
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

function CheckinCard({ argument }: { argument: string }) {
  const { authHeaders } = useAuth();
  const request = usePageRequest();
  const [editing, setEditing] = useState<RecordTarget>();
  const [last, setLast] = useState<{ record: CheckinRecord; name: string; undone?: boolean }>();
  const quick = usePlannedCheckin();
  const read = useCallback((signal: AbortSignal) => readCheckinDay(request, signal, ''), [request]);
  const { data, error: readError, loading, load, isCurrent, lastRead } = useSnapshotRead(read);
  const { busy, error, run } = useCardAction();
  useEffect(() => {
    const update = () => { void load(); };
    window.addEventListener('orbit:data-change', update);
    return () => window.removeEventListener('orbit:data-change', update);
  }, [load]);
  useEffect(() => {
    if (!data || loading || readError) return;
    // Each result stays mounted in the transcript. Refresh at the next
    // check-in boundary instead of polling all previous commands.
    const now = Date.now();
    // Even an empty day can gain a slot at the next local day boundary.
    const tomorrow = shiftedDateKey(dateInZone(new Date(now), data.timezone), 1);
    const midnight = tomorrow ? zonedDayStart(tomorrow, data.timezone).getTime() : Infinity;
    const next = data.instances.flatMap(item => [Date.parse(item.opensAt), Date.parse(item.endsAt)])
      .filter(time => time > now).reduce((first, time) => Math.min(first, time), midnight);
    const resume = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = Number.isFinite(next) ? window.setTimeout(resume, next - now + 50) : undefined;
    document.addEventListener('visibilitychange', resume);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', resume); };
  }, [data, loading, readError, load]);
  function open(item: CheckinEntry) {
    if (!data || !isCurrent()) return;
    if (!isOpenCheckinForHome(item, Date.now())) { void load(); return; }
    const target = { projectId: item.projectId, config: item.config, day: item.day, today: data.today, timezone: data.timezone, instance: item };
    if (!isSimpleCheckin(item.config)) { setEditing(target); return; }
    void run(async () => {
      const saved = await quick.submit(item, data.timezone, { outcome: 'completed', numberValue: null, choices: [], note: '', photoIds: [] });
      if (!saved) return;
      setLast({ record: saved, name: item.config.name });
      checkinChanged();
    });
  }
  const now = Date.now();
  const items = data?.instances.filter(item => isOpenCheckinForHome(item, now) && item.config.name.toLowerCase().includes(argument.toLowerCase())) ?? [];
  const original = editing?.instance;
  const paused = loading || readError
    ? { message: '请等打卡内容刷新成功后再保存，已保留所填内容。' }
    : original && (data?.timezone !== editing.timezone || !data.instances.some(item => sameOpenSlot(item, original)))
      ? { message: '打卡时段已变更，请保留所填内容，关闭后重新查看。' } : undefined;
  const list = <>
    {quick.feedback}
    {error && <InlineNotice tone="danger" title={error} />}
    {readError && <ReadFailure message={readError + (lastRead ? ` 上次读取于 ${lastRead.toLocaleString('zh-CN', { hour12: false })}。` : '')}
      onRetry={() => void load()} />}
    {loading && <LoadingState label="正在读取打卡…" />}
    {editing ? <RecordSheet inline target={editing} onClose={() => setEditing(undefined)}
      paused={paused} deadline={original && Date.parse(original.endsAt)}
      onSaved={record => setLast({ record, name: editing.config.name })} />
      : items.length ? <ul className="home-command-list">{items.map(item => <li key={item.instanceId}>
        <span>{item.config.name} · {checkinTimeLabel(item.startsAt, data!.today, data!.timezone)}</span>
        <Button variant="quiet" size="small" disabled={busy || loading || !!readError || quick.blocked(item)} onClick={() => open(item)}>{isSimpleCheckin(item.config) ? '完成' : '记录'}</Button>
      </li>)}</ul> : data && !loading && !readError && <p>{argument ? '没有匹配的可打卡项目。' : '当前没有待填写的打卡。'}</p>}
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
  const [query, setQuery] = useState(argument.trim());
  const { data, error, loading, retry } = useSearch(query, 'home');
  function submit(event: FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    if (!next || loading) return;
    if (query === next) void retry();
    else setQuery(next);
  }
  return <CommandResultCard title="全站搜索" icon={Search}>
    <form className="home-inline-actions home-search-input" onSubmit={submit}>
      <SearchField label="搜索关键词" value={draft} maxLength={200} onValueChange={value => { setDraft(value); if (value.trim() !== query) setQuery(''); }}
        placeholder="搜索日程、记事、日报…" focusIndicator="border" />
      <Button type="submit" disabled={!draft.trim()} loading={loading}>搜索</Button>
    </form>
    {error && <ReadFailure message={error} onRetry={() => void retry()} />}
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
  return <CommandResultCard title={command.label} icon={destination.icon} destination={destination}>
    {command.id === 'report' ? <ReportOverview /> : <MonthOverview />}
  </CommandResultCard>;
}

function ReportOverview() {
  const request = usePageRequest();
  const read = useCallback((signal: AbortSignal) => readReportPage(request, 1, 0, signal), [request]);
  const { data, error, loading, load } = useSnapshotRead(read);
  if (error) return <ReadFailure message={error} onRetry={() => void load()} />;
  if (loading || !data) return <LoadingState label="正在读取概览…" />;
  const [report] = data.reports;
  if (!report) return <p>暂无已发布日报。</p>;
  return <p>{[report.date, report.headline, report.excerpt?.slice(0, 160)].filter(Boolean).join(' · ')}</p>;
}

function MonthOverview() {
  const request = usePageRequest();
  const month = useSnapshotRead(useCallback((signal: AbortSignal) => readCheckinMonth(request, signal, '', ''), [request]));
  const current = useSnapshotRead(useCallback((signal: AbortSignal) => readActivityMonth(request, signal), [request]));
  const totals = month.data, activity = current.data?.activity;
  return <>
    {(month.loading || current.loading) && <LoadingState label="正在读取概览…" />}
    {month.error && <ReadFailure message={'打卡统计：' + month.error} onRetry={() => void month.load()} />}
    {totals && <p>{totals.month} · 计划完成 {totals.completed}/{totals.planned} · 随手记 {totals.adHoc} 条 · 全勤 {totals.perfectDays} 天</p>}
    {current.error && <ReadFailure message={'本月事项：' + current.error} onRetry={() => void current.load()} />}
    {activity && <p>本月事项新增 {activity.created} 条 · 完成 {activity.actualCompleted} 条 · AI 记事新增 {activity.notesAdded} 条</p>}
  </>;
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
