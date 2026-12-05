import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import { Button, FormField, InlineNotice, Input, LoadingState, Textarea, TimePicker } from '../../ui';
import { CHECKIN_NOTE_LIMIT, isSimpleCheckin, type CheckinDay, type CheckinEntry, type CheckinMonth, type CheckinRecord } from '../../utils/checkin';
import { safeChatHref } from '../../utils/chat-markdown';
import { checkinChanged, checkinRequest, localCheckinTime, undoCheckin, updateCheckinRecord, type RecordTarget } from '../checkin/api';
import { RecordSheet } from '../checkin/RecordSheet';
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
  return { busy, error, run };
}

function Card({ title, children, href }: { title: string; children?: ReactNode; href?: string }) {
  return <article className="home-command-card" aria-label={title}>
    <h2>{title}</h2>
    {children}
    {href && <Link className="home-command-link" to={href}>打开完整页面 →</Link>}
  </article>;
}

function NoteCard({ argument }: { argument: string }) {
  const { authHeaders } = useAuth();
  const [draft, setDraft] = useState(argument);
  const [item, setItem] = useState<{ id: string; content: string }>();
  const [deleted, setDeleted] = useState(false);
  const { busy, error, run } = useCardAction();
  const started = useRef(false);
  function save(text: string) {
    return run(async () => {
      const data = await request<{ items: Array<{ id: string; content: string }> }>(authHeaders, '/api/note-items', {
        method: 'POST', body: JSON.stringify({ contents: [text] }),
      });
      if (!data.items[0]) throw new Error('未取得记事保存回执');
      setItem(data.items[0]);
      window.dispatchEvent(new Event('orbit:notes-change'));
    });
  }
  useEffect(() => {
    if (started.current || !argument) return;
    started.current = true;
    void save(argument);
  }, [argument]);
  return <Card title={deleted ? '已撤销记事' : item ? '已加入 AI 记事板' : '速记'}>
    {error && <InlineNotice tone="danger" title={error} />}
    {item ? <><p className="home-note-body">{item.content}</p>
      {!deleted && <div className="home-inline-actions">
        <Link className="home-command-link" to={'/assistant?note=' + encodeURIComponent(item.id)}>打开 AI 记事板</Link>
        <Button variant="quiet" size="small" disabled={busy} onClick={() => void run(async () => {
          await request(authHeaders, '/api/note-items/' + encodeURIComponent(item.id), { method: 'DELETE' });
          setDeleted(true);
          window.dispatchEvent(new Event('orbit:notes-change'));
        })}>撤销记事</Button>
      </div>}
    </> : <form className="home-inline-form" onSubmit={event => { event.preventDefault(); if (draft.trim()) void save(draft.trim()); }}>
      <Textarea aria-label="速记内容" rows={3} value={draft} maxLength={CHECKIN_NOTE_LIMIT} disabled={busy} onChange={event => setDraft(event.target.value)} />
      <Button type="submit" variant="primary" disabled={!draft.trim()} loading={busy}>保存速记</Button>
    </form>}
  </Card>;
}

function ScheduleCard({ day }: { day: string }) {
  const id = useId();
  const { authHeaders } = useAuth();
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(day);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('10:00');
  const [saved, setSaved] = useState('');
  const { busy, error, run } = useCardAction();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    void run(async () => {
      const { schedule } = await request<{ schedule: { title: string } }>(authHeaders, '/api/schedules', {
        method: 'POST', body: JSON.stringify({
          title: title.trim(), type: 'event', calendar_id: 'personal', start_time: date + 'T' + start + ':00',
          end_time: date + 'T' + end + ':00', all_day: false, category: 'other', priority: 'medium', reminders: [],
        }),
      });
      setSaved(schedule.title);
      window.dispatchEvent(new Event('orbit:data-change'));
    });
  }
  return <Card title={saved ? '日程已创建' : '新建日程'}>
    {saved ? <p role="status">{saved}</p> : <form className="home-inline-form" onSubmit={submit}>
      {error && <InlineNotice tone="danger" title={error} />}
      <FormField id={id + '-title'} label="日程标题"><Input id={id + '-title'} aria-label="日程标题" maxLength={200} required value={title} onChange={event => setTitle(event.target.value)} /></FormField>
      <FormField id={id + '-date'} label="日期"><Input id={id + '-date'} aria-label="日程日期" required type="date" value={date} onChange={event => setDate(event.target.value)} /></FormField>
      <div className="home-inline-pair"><TimePicker label="开始时间" value={start} onChange={setStart} /><TimePicker label="结束时间" value={end} onChange={setEnd} /></div>
      <Button type="submit" variant="primary" disabled={!title.trim() || !date} loading={busy}>添加日程</Button>
    </form>}
  </Card>;
}

function ReminderCard({ argument }: { argument: string }) {
  const [saved, setSaved] = useState('');
  return <Card title={saved ? '周期提醒已创建' : '新建周期提醒'}>
    {saved ? <p role="status">{saved}</p> : <Suspense fallback={<LoadingState label="正在打开表单…" />}>
      <ReminderPage inline={{ presentation: 'card', initialName: argument.slice(0, 80), onClose: () => undefined, onSaved: setSaved }} />
    </Suspense>}
  </Card>;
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
  const [last, setLast] = useState<CheckinRecord>();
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
      const saved = await updateCheckinRecord(authHeaders, target, { outcome: 'completed', numberValue: null, choices: [], note: '', photoIds: [] });
      if (saved.created) setLast(saved.record);
      checkinChanged();
    });
  }
  const items = data?.instances.filter(item => item.state === 'open' && item.config.name.toLowerCase().includes(argument.toLowerCase())) ?? [];
  return <Card title="今日可打卡" href="/checkin">
    {(error || readError) && <InlineNotice tone="danger" title={error || readError} />}
    {readError && <Button variant="quiet" size="small" onClick={() => reload(value => value + 1)}>重试</Button>}
    {loading && <LoadingState label="正在读取打卡…" />}
    {last && <div role="status" className="home-inline-actions">已记录打卡
      <Button size="small" variant="quiet" disabled={busy} onClick={() => void run(async () => {
        await undoCheckin(authHeaders, last.id);
        setLast(undefined);
        checkinChanged();
      })}>撤销打卡</Button>
    </div>}
    {editing ? <RecordSheet inline target={editing} onClose={() => setEditing(undefined)} onSaved={setLast} />
      : items.length ? <ul className="home-command-list">{items.map(item => <li key={item.instanceId}>
        <span>{item.config.name} · {localCheckinTime(item.startsAt, data!.timezone).split('T')[1]}</span>
        <Button variant="quiet" size="small" disabled={busy} onClick={() => open(item)}>{isSimpleCheckin(item.config) ? '完成' : '记录'}</Button>
      </li>)}</ul> : data && <p>{argument ? '没有匹配的可打卡项目。' : '当前没有待填写的打卡。'}</p>}
  </Card>;
}

function SearchCard({ argument }: { argument: string }) {
  const [draft, setDraft] = useState(argument);
  const [query, setQuery] = useState(argument);
  const [refresh, reload] = useState(0);
  const url = query && '/api/search?' + new URLSearchParams({ q: query, scope: 'all', limit: '8' });
  const { data, error, loading } = useCardData<{ results: Array<{ id: string; type: string; title: string; snippet?: string; target: { path: string } }> }>(url || undefined, refresh);
  return <Card title="全站搜索">
    <form className="home-inline-actions home-search-input" onSubmit={event => { event.preventDefault(); setQuery(draft.trim()); reload(value => value + 1); }}>
      <Input aria-label="搜索关键词" value={draft} maxLength={200} onChange={event => setDraft(event.target.value)} placeholder="搜索日程、记事、日报…" />
      <Button type="submit" disabled={!draft.trim()} loading={loading}>搜索</Button>
    </form>
    {error && <InlineNotice tone="danger" title={error} />}
    {data && (!data.results.length ? <p>没有找到匹配内容。</p> : <ul className="home-command-list">{data.results.map(result => {
      const href = safeChatHref(result.target.path);
      return <li key={result.type + ':' + result.id}><div>{href?.startsWith('/') ? <a href={href}>{result.title}</a> : result.title}
        {result.snippet && <p>{result.snippet}</p>}</div></li>;
    })}</ul>)}
  </Card>;
}

const descriptions: Partial<Record<HomeAction, string>> = {
  research: '查看已保存的研究观点、证据与待核对事项。',
  import: '查看待导入的资料，预览后确认写入。',
  help: '查看日程、对话和通知等功能的使用方法。',
  tools: '打开 Orbit 中的独立工具。',
  experience: '整理个人经历，并预览可保存的记录。',
};

function OverviewCard({ command, onOpenAdmin }: { command: Command; onOpenAdmin?: () => void }) {
  const [refresh, reload] = useState(0);
  const { id, label, href } = command;
  const url = id === 'report' ? '/api/daily-reports?limit=1&offset=0&view=received' : id === 'stats' ? '/api/checkin/month' : undefined;
  const { data, error, loading } = useCardData<CheckinMonth & { reports?: Array<{ reportDate?: string; date?: string; title?: string; headline?: string; excerpt?: string; summary?: string }> }>(url, refresh);
  const activity = useCardData<{ activity: { actualCompleted: number; created: number; notesAdded: number } }>(
    id === 'stats' ? '/api/orbit/statistics?period=month' : undefined, refresh);
  const report = data?.reports?.[0];
  return <Card title={label} href={href}>
    {(loading || activity.loading) && <LoadingState label="正在读取概览…" />}
    {(error || activity.error) && <><InlineNotice tone="danger" title={error || activity.error} /><Button variant="quiet" size="small" onClick={() => reload(value => value + 1)}>重试</Button></>}
    {id === 'report' && data && <p>{report ? [report.reportDate || report.date, report.headline || report.title, (report.excerpt || report.summary)?.slice(0, 160)].filter(Boolean).join(' · ') : '暂无已发布日报。'}</p>}
    {id === 'stats' && data && <p>{data.month} · 计划完成 {data.completed}/{data.planned} · 随手记 {data.adHoc} 条 · 全勤 {data.perfectDays} 天</p>}
    {activity.data && <p>本月事项新增 {activity.data.activity.created} 条 · 完成 {activity.data.activity.actualCompleted} 条 · AI 记事新增 {activity.data.activity.notesAdded} 条</p>}
    {descriptions[id] && <p>{descriptions[id]}</p>}
    {id === 'admin' && onOpenAdmin && <Button onClick={onOpenAdmin}>打开管理面板</Button>}
  </Card>;
}

export function HomeCommandCard({ command, argument, day, onOpenAdmin }: { command?: Command; argument: string; day: string; onOpenAdmin?: () => void }) {
  switch (command?.id) {
    case 'note': return <NoteCard argument={argument} />;
    case 'schedule': return <ScheduleCard day={day} />;
    case 'reminder': return <ReminderCard argument={argument} />;
    case 'checkin': return <CheckinCard argument={argument} />;
    case 'search': return <SearchCard argument={argument} />;
    default: return command ? <OverviewCard command={command} onOpenAdmin={onOpenAdmin} />
      : <Card title="找不到这条指令"><p>输入 / 或点击加号查看可用指令。</p></Card>;
  }
}
