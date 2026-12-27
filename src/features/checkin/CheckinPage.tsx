import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Brush, Check, ChevronRight, CircleCheck, Pill, Plus, Scale, SquarePen, Utensils } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, InlineNotice, DatePicker, LoadingState, Tabs } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import { CheckinQuickNotes } from './CheckinQuickNotes';
import { CHECKIN_OUTCOME_LABELS, isSimpleCheckin, type CheckinDay, type CheckinEntry, type CheckinProject, type CheckinRecord, type CheckinStatus } from '../../utils/checkin';
import { checkinChanged, checkinRequest, checkinTimeLabel, undoCheckin, updateCheckinRecord, type RecordTarget } from './api';
import { CheckinProjectPicker } from './CheckinProjectPicker';
import { CheckinStatistics } from './CheckinStatistics';
import { ProjectSheet } from './ProjectSheet';
import { RecordSheet } from './RecordSheet';
import './checkin.css';

const tabs = [{ value: 'today', label: '今日' }, { value: 'statistics', label: '统计' }, { value: 'history', label: '历史' }, { value: 'projects', label: '项目' }];
function changeDay(day: string, delta: number) {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}
function statusLabel(item: CheckinEntry) {
  return item.record ? CHECKIN_OUTCOME_LABELS[item.record.outcome] : { open: '可打卡', upcoming: '未开放', missed: '已过期', recorded: '已记录' }[item.state];
}
const projectIcons = { check: CircleCheck, meal: Utensils, measure: Scale, care: Brush, medicine: Pill };
function recordSummary(record: CheckinRecord, unit: string) {
  return [record.numberValue !== null ? [record.numberValue, unit].filter(Boolean).join(' ') : '', record.choices.join('、'), record.note,
    record.photoIds.length ? record.photoIds.length + ' 张图片' : ''].filter(Boolean).join(' · ');
}

export function CheckinPage() {
  const { authHeaders } = useAuth();
  const [search, setSearch] = useSearchParams();
  const tab = tabs.some(item => item.value === search.get('view')) ? search.get('view')! : 'today';
  const [date, setDate] = useState('');
  const [day, setDay] = useState<CheckinDay>();
  const [projects, setProjects] = useState<CheckinProject[]>([]);
  const projectRead = useRef<AbortController | null>(null);
  const [loadingDay, setLoadingDay] = useState(true), [dayError, setDayError] = useState('');
  const [loadingProjects, setLoadingProjects] = useState(true), [projectsError, setProjectsError] = useState('');
  const [round, reload] = useState(0);
  const [clockRound, reloadClock] = useState(0);
  const [record, setRecord] = useState<RecordTarget>();
  const [editing, setEditing] = useState<CheckinProject | 'new'>();
  const [adHoc, setAdHoc] = useState(false);
  const [archive, setArchive] = useState<CheckinProject>();
  const [notice, setNotice] = useState<{ text: string; recordId?: string }>();
  const [working, setWorking] = useState(false);
  const locked = useRef(false);
  const showDay = tab === 'today' || tab === 'history';
  const requestedDate = tab === 'history' ? date : '';
  useEffect(() => {
    if (!showDay) return;
    const controller = new AbortController();
    setLoadingDay(true);
    setDayError('');
    void checkinRequest<CheckinDay>(authHeaders, '/day' + (requestedDate ? '?date=' + encodeURIComponent(requestedDate) : ''), { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setDay(value); })
      .catch(cause => { if (!controller.signal.aborted) setDayError((cause as Error).message); })
      .finally(() => { if (!controller.signal.aborted) setLoadingDay(false); });
    return () => controller.abort();
  }, [authHeaders, requestedDate, showDay, round, clockRound]);
  useEffect(() => {
    const controller = new AbortController();
    projectRead.current = controller;
    setProjectsError('');
    void checkinRequest<{ projects: CheckinProject[] }>(authHeaders, '/projects', { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setProjects(value.projects); })
      .catch(cause => { if (!controller.signal.aborted) setProjectsError((cause as Error).message); })
      .finally(() => { if (!controller.signal.aborted) setLoadingProjects(false); });
    return () => controller.abort();
  }, [authHeaders, round]);
  useEffect(() => {
    const update = () => reload(current => current + 1);
    window.addEventListener('orbit:data-change', update);
    return () => window.removeEventListener('orbit:data-change', update);
  }, []);
  useEffect(() => {
    if (!day || tab !== 'today') return;
    const now = Date.now();
    const next = day.instances.flatMap(item => [Date.parse(item.opensAt), Date.parse(item.endsAt)])
      .filter(time => time > now).reduce((earliest, time) => Math.min(earliest, time), now + 60_000);
    const refresh = () => reloadClock(current => current + 1);
    const timer = window.setTimeout(refresh, Math.max(100, next - now + 50));
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [day, tab]);

  useEffect(() => {
    if (!notice?.recordId) return;
    const timeout = window.setTimeout(() => setNotice(undefined), 12_000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  async function perform(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setWorking(true); setNotice(undefined);
    try { await action(); }
    catch (cause) { setNotice({ text: (cause as Error).message }); }
    finally { locked.current = false; setWorking(false); }
  }
  function target(item: CheckinEntry, readOnly = false): RecordTarget {
    return { projectId: item.projectId, config: item.config, day: item.day, today: day!.today, timezone: day!.timezone, instance: item, record: item.record, readOnly };
  }
  function openItem(item: CheckinEntry) {
    if (item.state === 'open' && isSimpleCheckin(item.config)) {
      void perform(async () => {
        const result = await updateCheckinRecord(authHeaders, target(item), { outcome: 'completed', numberValue: null, choices: [], note: '', photoIds: [] });
        setNotice({ text: item.config.name + '已完成', recordId: result.created ? result.record.id : undefined });
        checkinChanged();
      });
    } else setRecord(target(item));
  }
  // Apply the committed revision before the next action can capture a stale row.
  function applyProject(saved: CheckinProject) {
    projectRead.current?.abort();
    setProjects(rows => rows.map(row => row.projectId === saved.projectId ? saved : row));
  }
  function setStatus(project: CheckinProject, status: CheckinStatus) {
    void perform(async () => {
      const saved = await checkinRequest<CheckinProject>(authHeaders, '/projects/' + project.projectId, { method: 'PATCH', body: JSON.stringify({ ...project.config, status, revisionId: project.id }) });
      applyProject(saved);
      if (status === 'active') setNotice({ text: project.config.name + '已恢复' });
      setArchive(undefined);
      checkinChanged();
    });
  }
  const activeProjects = projects.filter(project => project.config.status === 'active');
  const currentProjects = projects.filter(project => project.config.status !== 'archived');
  const archivedProjects = projects.filter(project => project.config.status === 'archived');
  const error = (showDay && dayError) || projectsError;
  const loading = loadingProjects || showDay && loadingDay && !day;
  const dateLabel = day && new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date(day.day + 'T12:00:00Z'));
  const planned = day?.instances ?? [];
  const renderEntry = (item: CheckinEntry) => {
    const now = new Date().toISOString();
    const allowed = item.state === 'open' || !!item.record && now >= item.opensAt && now < item.endsAt;
    const timeId = `checkin-time-${item.instanceId}`;
    const action = item.record ? '编辑' : isSimpleCheckin(item.config) ? '完成' : '记录';
    const ActionIcon = action === '完成' ? Check : SquarePen;
    const summary = item.record ? [
      item.record.outcome !== 'completed' ? statusLabel(item) : '',
      recordSummary(item.record, item.config.unit),
    ].filter(Boolean).join(' · ') || statusLabel(item) : '';
    return <li className="checkin-row" key={item.instanceId}>
      <time id={timeId} className="checkin-time" dateTime={item.startsAt}>{checkinTimeLabel(item.startsAt, day!.day, day!.timezone)}</time>
      <div className="checkin-row-copy">
        <strong>{item.config.name}</strong>
        {summary && <span>{summary}</span>}
      </div>
      {allowed ? <Button disabled={working} variant="quiet" tone="brand" size="small"
        leadingIcon={<ActionIcon size={16} aria-hidden="true" />}
        aria-label={(item.record ? '编辑记录' : action) + '：' + item.config.name} aria-describedby={timeId}
        onClick={() => openItem(item)}>{action}</Button> : item.record ? (
        <IconButton variant="quiet" label={'查看记录：' + item.config.name} aria-describedby={timeId}
          onClick={() => setRecord(target(item, true))}><ChevronRight size={20} aria-hidden="true" /></IconButton>
      ) : <Badge tone="neutral">{statusLabel(item)}</Badge>}
    </li>;
  };
  const mainList = day && <>
    <div className={tab === 'history' ? 'checkin-toolbar checkin-history-toolbar' : 'checkin-toolbar'}>
      {tab === 'history' ? <div className="checkin-date-controls">
        <IconButton variant="quiet" label="前一天" onClick={() => setDate(changeDay(day.day, -1))}><ArrowLeft size={17} /></IconButton>
        <DatePicker label="历史日期" value={day.day} max={day.today} required onChange={setDate} />
        <IconButton variant="quiet" label="后一天" disabled={day.day >= day.today} onClick={() => setDate(changeDay(day.day, 1))}><ArrowRight size={17} /></IconButton>
      </div> : <p>{dateLabel}</p>}
      {tab === 'history' && <Button variant="quiet" tone="brand" size="small" disabled={!activeProjects.length || day.day < day.oldest} aria-label="随手补录" onClick={() => setAdHoc(true)}><span className="checkin-history-prefix">随手</span>补录</Button>}
    </div>
    <section className="checkin-surface" aria-label="计划打卡">
      <header className="checkin-list-heading"><h2>计划打卡</h2><span>{planned.filter(item => item.record?.outcome === 'completed').length} / {planned.length} 完成</span></header>
      {planned.length ? <ul className="checkin-list checkin-plans">{planned.map(renderEntry)}</ul>
        : <EmptyState title="这天没有计划打卡" description={tab === 'today' ? '可以随手记一条，或给项目安排时间。' : '可切换日期查看其他记录。'} />}
    </section>
    {(tab === 'today' || day.adHoc.length > 0) && <CheckinQuickNotes authHeaders={authHeaders} day={day} projects={activeProjects} allowCreate={tab === 'today'}
      onLegacyRecord={({ record, config }) => {
        if (!record.projectId) return;
        setRecord({ projectId: record.projectId, config, day: record.day, today: day.today, timezone: day.timezone, record, readOnly: record.day < day.oldest });
      }} />}
  </>;
  const projectRow = (project: CheckinProject) => {
    const Icon = projectIcons[project.config.icon];
    const { status } = project.config;
    return <li className="checkin-row checkin-project-row" key={project.projectId}>
      <div className="checkin-row-copy"><strong className="checkin-project-name"><Icon size={17} aria-hidden="true" />{project.config.name}</strong>
        <span>{project.config.category || '自定义'} · {project.config.times.join('、')}{status === 'paused' && ' · 已暂停'}</span></div>
      <div className="checkin-actions">
        {status !== 'archived' && <Button size="small" variant="quiet" disabled={working} aria-label={'编辑项目：' + project.config.name} onClick={() => setEditing(project)}>编辑</Button>}
        <Button size="small" variant="quiet" disabled={working}
          onClick={() => setStatus(project, status === 'active' ? 'paused' : 'active')}>{status === 'active' ? '暂停' : '恢复'}</Button>
        {status !== 'archived' && <Button size="small" variant="quiet" disabled={working} onClick={() => setArchive(project)}>归档</Button>}
      </div>
    </li>;
  };
  const projectPanel = <section className="checkin-surface" aria-label="打卡项目">
    <header className="checkin-list-heading"><h2>启用与暂停的项目</h2></header>
    {currentProjects.length ? <ul className="checkin-list">{currentProjects.map(projectRow)}</ul>
      : <EmptyState title="当前没有启用或暂停的项目" description="可以新建项目，或恢复已归档的项目。" />}
    {archivedProjects.length > 0 && <details className="checkin-archives">
      <summary>已归档（{archivedProjects.length}）</summary>
      <ul className="checkin-list">{archivedProjects.map(projectRow)}</ul>
    </details>}
  </section>;
  return <div className="checkin-page"><div className="checkin-inner">
    <header className="checkin-heading"><div><h1>打卡</h1></div>
      <div className="checkin-actions">
        <Button variant="quiet" tone="brand" leadingIcon={<Plus size={17} />} onClick={() => setEditing('new')}>新建项目</Button>
      </div>
    </header>
    {notice && <div className="checkin-feedback" role="status"><span>{notice.text}</span>{notice.recordId && <Button variant="quiet" size="small" disabled={working}
      onClick={() => void perform(async () => { await undoCheckin(authHeaders, notice.recordId!); checkinChanged(); setNotice({text:'已撤销打卡'}); })}>撤销</Button>}</div>}
    {error && <div><InlineNotice tone="danger" title={error} /><Button variant="quiet" onClick={() => reload(value => value + 1)}>重试</Button></div>}
    <Tabs label="打卡分类" value={tab} onValueChange={next => setSearch(next === 'today' ? {} : { view: next })}
      items={tabs.map(item => ({ ...item, content: item.value !== tab ? null : loading ? <LoadingState label="正在读取打卡…" />
        : tab === 'projects' ? projectPanel : tab === 'statistics' ? <CheckinStatistics projects={projects} refresh={round} /> : mainList }))} />
    {record && <RecordSheet target={record} onClose={() => setRecord(undefined)} />}
    {editing && <ProjectSheet onSaved={applyProject} project={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} />}
    {adHoc && day && <CheckinProjectPicker title="随手补录" projects={activeProjects} onClose={() => setAdHoc(false)}
      onCreate={() => { setAdHoc(false); setEditing('new'); }}
      onSelect={project => {
        setAdHoc(false);
        setRecord({ projectId: project.projectId, config: project.config, day: day.day, today: day.today, timezone: day.timezone });
      }} />}
    <ConfirmDialog open={!!archive} title="归档项目？" description="以后不再安排这个项目的打卡，历史记录仍可查看。" confirmLabel="归档"
      busy={working} onOpenChange={open => { if (!open) setArchive(undefined); }} onConfirm={() => { if (archive) setStatus(archive, 'archived'); }}>
      {archive?.config.name}
    </ConfirmDialog>
  </div></div>;
}
