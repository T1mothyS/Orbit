import { InlineDraftScope, useInlineDrafts } from '../../hooks/useInlineDraft';
import { useUnsavedContext } from '../../hooks/useUnsavedContext';
import { useCheckinPlace } from '../../hooks/useWorkspacePlaces';
import { useSnapshotRead } from '../../hooks/useSnapshotRead';
import { usePageRequest } from '../../hooks/usePageRequest';
import { readCheckinDay, readCheckinProjects } from '../../services/checkin-read';
import { sameSlot } from '../../services/checkin-slots';
import { projectRevisionIssue, saveCheckinProject } from '../../services/checkin-project';
import { uncertainWrite } from '../../utils/writeRecovery';
import { shiftedDateKey } from '../../utils/date-key';
import { usePlannedCheckin } from './usePlannedCheckin';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Brush, Check, ChevronRight, CircleCheck, Pill, Plus, Scale, SquarePen, Utensils } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, InlineNotice, DatePicker, LoadingState, Tabs, useActionConfirmation } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import { CheckinQuickNotes } from './CheckinQuickNotes';
import { CHECKIN_OUTCOME_LABELS, checkinRecordSummary, isSimpleCheckin, type CheckinEntry, type CheckinProject, type CheckinStatus } from '../../utils/checkin';
import { checkinChanged, checkinTimeLabel, undoCheckin, type RecordTarget } from './api';
import { CheckinProjectPicker } from './CheckinProjectPicker';
import { CheckinStatistics } from './CheckinStatistics';
import { ProjectReadNotice, ProjectSheet } from './ProjectSheet';
import { RecordSheet } from './RecordSheet';
import './checkin.css';

const tabs = [{ value: 'today', label: '今日' }, { value: 'statistics', label: '统计' }, { value: 'history', label: '历史' }, { value: 'projects', label: '项目' }];
function statusLabel(item: CheckinEntry) {
  return item.record ? CHECKIN_OUTCOME_LABELS[item.record.outcome] : { open: '可打卡', upcoming: '未开放', missed: '已过期', recorded: '已记录' }[item.state];
}
const projectIcons = { check: CircleCheck, meal: Utensils, measure: Scale, care: Brush, medicine: Pill };
export function CheckinPage() {
  const { authHeaders } = useAuth();
  const quick = usePlannedCheckin();
  const [search, setSearch] = useSearchParams();
  const tab = tabs.some(item => item.value === search.get('view')) ? search.get('view')! : 'today';
  const { date, setDate, changesDate, viewport } = useCheckinPlace(tab, search);
  const confirmation = useActionConfirmation();
  const drafts = useInlineDrafts(confirmation, '离开后，随手记中未保存的文字将丢失。');
  useUnsavedContext(drafts.dirty, () => false, (_path, proceed) => {
    const list = document.activeElement?.closest('.checkin-page [role="tablist"]');
    const selected = list?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (selected) {
      if (confirmation.discard(drafts.dirty, proceed, '切换后，随手记中未保存的文字将丢失。', selected)) proceed();
    } else drafts.leave(proceed);
  }, { queryKey: 'view', changesSelection: changesDate });
  function chooseTab(next: string) {
    // Focus and click can both activate a tab before the router has rendered the first push.
    const current = new URLSearchParams(window.location.search).get('view') || 'today';
    if (next !== current) setSearch(next === 'today' ? {} : { view: next });
  }
  const request = usePageRequest();
  const [record, setRecord] = useState<RecordTarget & { revisionId?: string }>();
  const [editing, setEditing] = useState<CheckinProject | 'new'>();
  const [adHoc, setAdHoc] = useState(false);
  const [archive, setArchive] = useState<CheckinProject>();
  const pendingRevision = useRef<CheckinProject>();
  const [pendingName, setPendingName] = useState('');
  const [notice, setNotice] = useState<{ text: string; recordId?: string }>();
  const [working, setWorking] = useState(false);
  const locked = useRef(false);
  const showDay = tab === 'today' || tab === 'history';
  const requestedDate = tab === 'history' ? date : '';
  const readDay = useCallback(async (signal: AbortSignal) =>
    showDay ? readCheckinDay(request, signal, requestedDate) : undefined, [request, showDay, requestedDate]);
  const readProjects = useCallback(async (signal: AbortSignal) => {
    const rows = await readCheckinProjects(request, signal);
    // Reject a contradictory read before it replaces the last known list.
    const prior = pendingRevision.current;
    if (prior) {
      const current = rows.find(row => row.projectId === prior.projectId);
      if (!current) throw new Error('清单中暂时找不到此项目，请稍后核对。');
      const issue = projectRevisionIssue(current, prior);
      if (issue) throw new Error(issue);
    }
    return rows;
  }, [request]);
  const { data: day, load: loadDay, loading: loadingDay, error: dayError, lastRead: dayRead } = useSnapshotRead(readDay);
  const { data: list, load: loadProjects, loading: loadingProjects, error: projectsError,
    lastRead: projectsRead } = useSnapshotRead(readProjects);
  // A second save can finish before the first list refresh. Preserve its receipt
  // until the next successful list, but never re-enable it after a failed read.
  const [confirmed, setConfirmed] = useState<{
    base: CheckinProject[]; revisionId: string; row: CheckinProject; fresh: boolean;
  }>();
  // The preceding GET may have finished during the save. Only replace its row
  // if that row is still the exact revision submitted with the edit.
  const saved = confirmed && (confirmed.base === list || list?.some(row =>
    row.projectId === confirmed.row.projectId && row.id === confirmed.revisionId)) ? confirmed : undefined;
  useEffect(() => {
    if (loadingProjects) return;
    if (!projectsError) setConfirmed(undefined);
    else setConfirmed(previous => previous?.fresh ? { ...previous, fresh: false } : previous);
  }, [loadingProjects, projectsError, list]);
  const projects = saved && list ? list.map(row => row.projectId === saved.row.projectId ? saved.row : row) : list ?? [];
  const dayBusy = loadingDay || !!dayError || !day;
  const projectsBusy = loadingProjects || !!projectsError || !list;
  const [lastToday, setLastToday] = useState('');
  useEffect(() => { if (day) setLastToday(day.today); }, [day]);
  useEffect(() => {
    const update = () => {
      if (showDay) void loadDay();
      void loadProjects();
    };
    window.addEventListener('orbit:data-change', update);
    return () => window.removeEventListener('orbit:data-change', update);
  }, [loadDay, loadProjects, showDay]);
  useEffect(() => {
    if (!day || tab !== 'today' || loadingDay) return;
    const now = Date.now();
    const next = day.instances.flatMap(item => [Date.parse(item.opensAt), Date.parse(item.endsAt)])
      .filter(time => time > now).reduce((earliest, time) => Math.min(earliest, time), now + 60_000);
    const refresh = () => { if (document.visibilityState === 'visible') void loadDay(); };
    const timer = window.setTimeout(refresh, Math.max(100, next - now + 50));
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [day, loadingDay, loadDay, tab]);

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
        const result = await quick.submit(item, day!.timezone, { outcome: 'completed', numberValue: null, choices: [], note: '', photoIds: [] });
        if (!result) return;
        setNotice({ text: item.config.name + '已完成', recordId: result.id });
        checkinChanged();
      });
    } else setRecord(target(item));
  }
  // Apply the committed revision before the next action can capture a stale row.
  function applyProject(row: CheckinProject, prior: CheckinProject) {
    if (list && row.projectId === prior.projectId) setConfirmed({ base: list, revisionId: prior.id, row, fresh: true });
  }
  function projectPause(project: CheckinProject) {
    if (projectsError) return { message: projectsError, retry: () => void loadProjects() };
    if (projectsBusy && !(saved?.fresh && saved.row === project)) return { message: '正在核对打卡项目…' };
    if (!projects.some(row => row.projectId === project.projectId && row.id === project.id)) {
      return { message: '项目已变更，请保留所填内容，关闭后重新查看。' };
    }
  }
  function recordPause(target: NonNullable<typeof record>) {
    if (target.readOnly) return;
    if (dayError) return { message: dayError, retry: () => void loadDay(), retryLabel: '重试' };
    if (dayBusy || !day) return { message: '正在核对打卡内容…' };
    const changed = { message: '打卡内容已变更，请保留所填内容，关闭后重新查看。' };
    if (target.timezone !== day.timezone) return changed;
    const original = target.instance;
    if (original) {
      const item = day.instances.find(entry => sameSlot(entry, original));
      if (!item || item.state !== original.state || item.record?.id !== target.record?.id
          || item.record?.version !== target.record?.version) return changed;
      return;
    }
    if (target.day !== day.day || target.day < day.oldest) return changed;
    const old = target.record;
    if (old) {
      if (!day.adHoc.some(row => row.record.id === old.id && row.record.version === old.version
          && row.record.projectId === target.projectId)) return changed;
      return;
    }
    if (projectsError) return { message: projectsError, retry: () => void loadProjects(), retryLabel: '重试' };
    if (projectsBusy) return { message: '正在核对打卡项目…' };
    if (!activeProjects.some(row => row.projectId === target.projectId && row.id === target.revisionId)) return changed;
  }
  function setStatus(project: CheckinProject, status: CheckinStatus) {
    void perform(async () => {
      if (pendingRevision.current) return;
      setArchive(undefined);
      try {
        const saved = await saveCheckinProject(request, { ...project.config, status }, project);
        applyProject(saved, project);
        if (status === 'active') setNotice({ text: project.config.name + '已恢复' });
        checkinChanged();
      } catch (cause) {
        if (!uncertainWrite(cause)) throw cause;
        pendingRevision.current = project;
        setPendingName(project.config.name);
      }
    });
  }
  function verifyStatus() {
    const prior = pendingRevision.current;
    if (!prior) return;
    void perform(async () => {
      const rows = await loadProjects();
      const current = rows?.find(row => row.projectId === prior.projectId);
      if (!current) return;
      pendingRevision.current = undefined;
      setPendingName('');
      const state = { active: '启用', paused: '暂停', archived: '已归档' }[current.config.status];
      setNotice({ text: current.config.name + '当前状态为' + state + '。' });
    });
  }
  const activeProjects = projects.filter(project => project.config.status === 'active');
  const currentProjects = projects.filter(project => project.config.status !== 'archived');
  const archivedProjects = projects.filter(project => project.config.status === 'archived');
  const archivePause = archive && projectPause(archive);
  function retryReads() {
    if (showDay && dayError) void loadDay();
    if (projectsError) void loadProjects();
  }
  const error = (showDay && dayError) || projectsError;
  const lastRead = showDay && dayError ? dayRead : projectsRead;
  const missing = showDay ? !day : !list;
  const loading = showDay ? loadingDay && !day : loadingProjects && !list;
  const anchor = requestedDate || day?.day;
  function chooseDate(next: string) {
    if (next !== anchor) drafts.leave(() => setDate(next));
  }
  const limit = day?.today || lastToday;
  const previousDate = anchor && shiftedDateKey(anchor, -1);
  const nextDate = anchor && shiftedDateKey(anchor, 1);
  const dateLabel = day && new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date(day.day + 'T12:00:00Z'));
  const planned = day?.instances ?? [];
  const renderEntry = (item: CheckinEntry) => {
    const now = Date.now();
    const allowed = item.state === 'open' || !!item.record && now >= Date.parse(item.opensAt) && now < Date.parse(item.endsAt);
    const time = checkinTimeLabel(item.startsAt, day!.day, day!.timezone);
    const slot = `${item.config.name} · ${time}`;
    const action = item.record ? '编辑' : isSimpleCheckin(item.config) ? '完成' : '记录';
    const ActionIcon = action === '完成' ? Check : SquarePen;
    const summary = item.record ? [
      item.record.outcome !== 'completed' ? statusLabel(item) : '',
      checkinRecordSummary(item.record, item.config.unit),
    ].filter(Boolean).join(' · ') || statusLabel(item) : '';
    return <li className="checkin-row" key={item.instanceId}>
      <time className="checkin-time" dateTime={item.startsAt}>{time}</time>
      <div className="checkin-row-copy">
        <strong>{item.config.name}</strong>
        {summary && <span>{summary}</span>}
      </div>
      {allowed ? <Button disabled={dayBusy || working || (action === '完成' && quick.blocked(item))} variant="quiet" tone="brand" size="small"
        leadingIcon={<ActionIcon size={16} aria-hidden="true" />}
        aria-label={(item.record ? '编辑记录' : action) + '：' + slot}
        onClick={() => openItem(item)}>{action}</Button> : item.record ? (
        <IconButton variant="quiet" label={'查看记录：' + slot}
          onClick={() => setRecord(target(item, true))}><ChevronRight size={20} aria-hidden="true" /></IconButton>
      ) : <Badge tone="neutral">{statusLabel(item)}</Badge>}
    </li>;
  };
  const toolbar = <>
    <div className={tab === 'history' ? 'checkin-toolbar checkin-history-toolbar' : 'checkin-toolbar'}>
      {tab === 'history' && anchor && limit ? <div className="checkin-date-controls">
        <IconButton variant="quiet" label="前一天" disabled={!previousDate} onClick={() => previousDate && chooseDate(previousDate)}><ArrowLeft size={17} /></IconButton>
        <DatePicker today={limit} label="历史日期" value={anchor} max={limit} required onChange={chooseDate} />
        <IconButton variant="quiet" label="后一天" disabled={!nextDate || anchor >= limit} onClick={() => nextDate && chooseDate(nextDate)}><ArrowRight size={17} /></IconButton>
      </div> : <p>{dateLabel}</p>}
      {tab === 'history' && day && <Button variant="quiet" tone="brand" size="small" disabled={dayBusy || projectsBusy || !activeProjects.length || day.day < day.oldest} aria-label="随手补录" onClick={() => setAdHoc(true)}><span className="checkin-history-prefix">随手</span>补录</Button>}
    </div>
  </>;
  const mainList = day && <>
    <section className="checkin-surface" aria-label="计划打卡">
      <header className="checkin-list-heading"><h2>计划打卡</h2><span>{planned.filter(item => item.record?.outcome === 'completed').length} / {planned.length} 完成</span></header>
      {planned.length ? <ul className="checkin-list checkin-plans">{planned.map(renderEntry)}</ul>
        : <EmptyState title="这天没有计划打卡" description={tab === 'today' ? '可以随手记一条，或给项目安排时间。' : '可切换日期查看其他记录。'} />}
    </section>
    <InlineDraftScope.Provider value={drafts.register}>
      <CheckinQuickNotes key={tab} authHeaders={authHeaders} day={day} projects={activeProjects} allowCreate={tab === 'today'} paused={dayBusy || projectsBusy}
        onLegacyRecord={({ record, config }) => {
          if (!record.projectId) return;
          setRecord({ projectId: record.projectId, config, day: record.day, today: day.today, timezone: day.timezone, record, readOnly: record.day < day.oldest });
        }} />
    </InlineDraftScope.Provider>
  </>;
  const projectRow = (project: CheckinProject) => {
    const Icon = projectIcons[project.config.icon];
    const { status } = project.config;
    const disabled = working || !!pendingName || !!projectsError || (loadingProjects && !(saved?.fresh && saved.row === project));
    return <li className="checkin-row checkin-project-row" key={project.projectId}>
      <div className="checkin-row-copy"><strong className="checkin-project-name"><Icon size={17} aria-hidden="true" />{project.config.name}</strong>
        <span>{project.config.category || '自定义'} · {project.config.times.join('、')}{status === 'paused' && ' · 已暂停'}</span></div>
      <div className="checkin-actions">
        {status !== 'archived' && <Button size="small" variant="quiet" disabled={disabled} aria-label={'编辑项目：' + project.config.name} onClick={() => setEditing(project)}>编辑</Button>}
        <Button size="small" variant="quiet" disabled={disabled}
          onClick={() => setStatus(project, status === 'active' ? 'paused' : 'active')}>{status === 'active' ? '暂停' : '恢复'}</Button>
        {status !== 'archived' && <Button size="small" variant="quiet" disabled={disabled} onClick={() => setArchive(project)}>归档</Button>}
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
  return <div className="checkin-page" ref={viewport}><div className="checkin-inner">
    <header className="checkin-heading"><div><h1>打卡</h1></div>
      <div className="checkin-actions">
        <Button variant="quiet" tone="brand" leadingIcon={<Plus size={17} />} onClick={() => setEditing('new')}>新建项目</Button>
      </div>
    </header>
    {confirmation.dialog}
    {quick.feedback}
    {pendingName && <div className="checkin-feedback" role="status">
      <span>“{pendingName}”的状态还未确认，请核对后再操作。</span>
      <Button variant="quiet" size="small" disabled={working || loadingProjects} onClick={verifyStatus}>核对项目</Button>
    </div>}
    {notice && <div className="checkin-feedback" role="status"><span>{notice.text}</span>{notice.recordId && <Button variant="quiet" size="small" disabled={working}
      onClick={() => void perform(async () => { await undoCheckin(authHeaders, notice.recordId!); checkinChanged(); setNotice({text:'已撤销打卡'}); })}>撤销</Button>}</div>}
    {error && <div>
      <InlineNotice tone="danger" title={error}>
        {lastRead && <>上次读取于 {lastRead.toLocaleTimeString('zh-CN', { hour12: false })}。</>}
      </InlineNotice>
      <Button variant="quiet" onClick={retryReads}>重试</Button>
    </div>}
    <Tabs label="打卡分类" value={tab} onValueChange={chooseTab}
      items={tabs.map(item => ({ ...item, content: item.value !== tab ? null : <>
        {showDay && anchor && toolbar}
        {loading ? <LoadingState label="正在读取打卡…" /> : missing ? null
          : tab === 'projects' ? projectPanel : tab === 'statistics' ? <CheckinStatistics projects={projects} /> : mainList}
      </> }))} />
    {record && <RecordSheet target={record} paused={recordPause(record)}
      deadline={record.instance && !record.readOnly ? Date.parse(record.instance.endsAt) : undefined} onClose={() => setRecord(undefined)} />}
    {editing && <ProjectSheet onVerified={setEditing} onSaved={editing === 'new' ? undefined : row => applyProject(row, editing)}
      project={editing === 'new' ? undefined : editing}
      paused={editing === 'new' ? undefined : projectPause(editing)} onClose={() => setEditing(undefined)} />}
    {adHoc && day && <CheckinProjectPicker title="随手补录" projects={activeProjects} onClose={() => setAdHoc(false)}
      loading={loadingDay || loadingProjects} error={dayError || projectsError} onRetry={retryReads}
      onCreate={() => { setAdHoc(false); setEditing('new'); }}
      onSelect={project => {
        setAdHoc(false);
        setRecord({ projectId: project.projectId, revisionId: project.id, config: project.config, day: day.day, today: day.today, timezone: day.timezone });
      }} />}
    <ConfirmDialog open={!!archive} title="归档项目？" description="以后不再安排这个项目的打卡，历史记录仍可查看。" confirmLabel="归档"
      busy={working} confirmDisabled={!!archivePause} onOpenChange={open => { if (!open) setArchive(undefined); }}
      onConfirm={() => { if (archive && !archivePause) setStatus(archive, 'archived'); }}>
      {archive?.config.name}
      {archivePause && <ProjectReadNotice paused={archivePause} />}
    </ConfirmDialog>
  </div></div>;
}
