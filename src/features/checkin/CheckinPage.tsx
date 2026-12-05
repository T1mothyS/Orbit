import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Brush, CircleCheck, Pill, Plus, Scale, Utensils } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, InlineNotice, Input, LoadingState, Select, Sheet, Tabs } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import { OrbitSegmentedControl } from '../../components/OrbitSegmentedControl';
import { CHECKIN_OUTCOME_LABELS, isSimpleCheckin, type CheckinDay, type CheckinEntry, type CheckinProject, type CheckinRecord, type CheckinStatus } from '../../utils/checkin';
import { checkinChanged, checkinRequest, localCheckinTime, undoCheckin, updateCheckinRecord, type RecordTarget } from './api';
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
  return item.record ? CHECKIN_OUTCOME_LABELS[item.record.outcome] : { open: '可打卡', upcoming: '稍后', missed: '可补录', recorded: '已记录' }[item.state];
}
function timeLabel(instant: string, anchor: string, timezone: string) {
  const [day, clock] = localCheckinTime(instant, timezone).split('T');
  return (day < anchor ? '昨日 ' : day > anchor ? '次日 ' : '') + clock;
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
  const [view, setView] = useState<'timeline' | 'list'>('timeline');
  const [date, setDate] = useState('');
  const [day, setDay] = useState<CheckinDay>();
  const [projects, setProjects] = useState<CheckinProject[]>([]);
  const [busy, setBusy] = useState(true), [error, setError] = useState('');
  const [round, reload] = useState(0);
  const [record, setRecord] = useState<RecordTarget>();
  const [editing, setEditing] = useState<CheckinProject | 'new'>();
  const [adHoc, setAdHoc] = useState(false);
  const [selectedProject, setSelectedProject] = useState('');
  const [archive, setArchive] = useState<CheckinProject>();
  const [notice, setNotice] = useState<{ text: string; recordId?: string }>();
  const [working, setWorking] = useState(false);
  const locked = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    void Promise.all([
      checkinRequest<CheckinDay>(authHeaders, '/day' + (tab === 'history' && date ? '?date=' + encodeURIComponent(date) : ''), { signal: controller.signal }),
      checkinRequest<{ projects: CheckinProject[] }>(authHeaders, '/projects', { signal: controller.signal }),
    ]).then(([value, list]) => { if (!controller.signal.aborted) { setDay(value); setProjects(list.projects); } })
      .catch(cause => { if (!controller.signal.aborted) setError((cause as Error).message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [authHeaders, date, tab, round]);
  useEffect(() => {
    const update = () => reload(current => current + 1);
    window.addEventListener('orbit:data-change', update);
    return () => window.removeEventListener('orbit:data-change', update);
  }, []);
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
  function setStatus(project: CheckinProject, status: CheckinStatus) {
    void perform(async () => {
      await checkinRequest(authHeaders, '/projects/' + project.projectId, { method: 'PATCH', body: JSON.stringify({ ...project.config, status, revisionId: project.id }) });
      setArchive(undefined);
      checkinChanged();
    });
  }
  const activeProjects = projects.filter(project => project.config.status === 'active');
  const dateLabel = day && new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date(day.day + 'T12:00:00Z'));
  const planned = day?.instances ?? [];
  const timeline = view === 'timeline' && tab === 'today';
  const renderEntry = (item: CheckinEntry) => {
    const oldest = day!.oldest;
    const allowed = item.state !== 'upcoming' && (item.state === 'open' || item.day >= oldest);
    return <li className="checkin-row" key={item.instanceId}>
      {timeline && <time className="checkin-time" dateTime={item.startsAt}>{timeLabel(item.startsAt, day!.day, day!.timezone)}</time>}
      <div className="checkin-row-copy">
        <strong>{item.config.name}</strong>
        <span>{item.record ? [item.record.outcome !== 'completed' ? statusLabel(item) : '', recordSummary(item.record, item.config.unit)].filter(Boolean).join(' · ') || statusLabel(item)
          : (!timeline ? timeLabel(item.startsAt, day!.day, day!.timezone) + ' – ' : '至 ') + timeLabel(item.endsAt, day!.day, day!.timezone)}</span>
      </div>
      {allowed ? <Button disabled={working} variant={item.state === 'open' ? 'secondary' : 'quiet'} size="small"
        aria-label={(item.record ? '编辑记录：' : item.state === 'missed' ? '补录：' : '记录：') + item.config.name} onClick={() => openItem(item)}>
        {item.record ? '编辑' : item.state === 'missed' ? '补录' : isSimpleCheckin(item.config) ? '完成' : '记录'}
      </Button> : item.record ? <Button size="small" variant="quiet" aria-label={'查看记录：' + item.config.name} onClick={() => setRecord(target(item, true))}>查看</Button> : <Badge tone="neutral">{item.state === 'missed' ? '未记录' : statusLabel(item)}</Badge>}
    </li>;
  };
  const mainList = day && <>
    <div className="checkin-toolbar">
      {tab === 'history' ? <div className="checkin-date-controls">
        <IconButton variant="quiet" label="前一天" onClick={() => setDate(changeDay(day.day, -1))}><ArrowLeft size={17} /></IconButton>
        <Input type="date" aria-label="历史日期" value={day.day} max={day.today} onChange={event => { if (event.target.value) setDate(event.target.value); }} />
        <IconButton variant="quiet" label="后一天" disabled={day.day >= day.today} onClick={() => setDate(changeDay(day.day, 1))}><ArrowRight size={17} /></IconButton>
      </div> : <p>{dateLabel}</p>}
      {tab === 'today' ? <OrbitSegmentedControl label="打卡视图" value={view} options={[{value:'timeline',label:'时间线'},{value:'list',label:'清单'}]} onChange={setView} />
        : <Button size="small" disabled={!activeProjects.length || day.day < day.oldest} onClick={() => setAdHoc(true)}>随手补录</Button>}
    </div>
    <section className="checkin-surface" aria-label="计划打卡">
      <header className="checkin-list-heading"><h2>计划打卡</h2><span>{planned.filter(item => item.record?.outcome === 'completed').length} / {planned.length} 完成</span></header>
      {planned.length ? <ul className={timeline ? 'checkin-timeline' : 'checkin-list'}>{(timeline || tab === 'history' ? planned
        : [...planned].sort((a, b) => Number(!!a.record) - Number(!!b.record) || Number(a.state !== 'open') - Number(b.state !== 'open'))).map(renderEntry)}</ul>
        : <EmptyState title="这天没有计划打卡" description={tab === 'today' ? '可以随手记一条，或给项目安排时间。' : '可切换日期查看其他记录。'} />}
    </section>
    {!!day.adHoc.length && <section className="checkin-surface" aria-label="随手记录"><header className="checkin-list-heading"><h2>随手记录</h2></header>
      <ul className="checkin-list">{day.adHoc.map(item => <li className="checkin-row" key={item.record.id}>
        <div className="checkin-row-copy"><strong>{item.config.name}</strong><span>{timeLabel(item.record.actualAt, day.day, day.timezone)} · {recordSummary(item.record, item.config.unit) || CHECKIN_OUTCOME_LABELS[item.record.outcome]}</span></div>
        <Button size="small" variant="quiet" onClick={() => setRecord({ projectId: item.record.projectId, config: item.config, day: item.record.day, today: day.today, timezone: day.timezone, record: item.record, readOnly: item.record.day < day.oldest })}>{item.record.day < day.oldest ? '查看' : '编辑'}</Button>
      </li>)}</ul>
    </section>}
  </>;
  const projectPanel = <section className="checkin-surface" aria-label="打卡项目">
    <header className="checkin-list-heading"><h2>项目</h2><Button size="small" onClick={() => setEditing('new')} leadingIcon={<Plus size={16} />}>新建项目</Button></header>
    {projects.length ? <ul className="checkin-list">{projects.map(project => { const Icon = projectIcons[project.config.icon]; return <li className="checkin-row checkin-project-row" key={project.projectId}>
      <div className="checkin-row-copy"><strong className="checkin-project-name"><Icon size={17} aria-hidden="true" />{project.config.name}</strong><span>{project.config.category || '自定义'} · {project.config.times.join('、')}</span></div>
      {project.config.status === 'archived' ? <Badge>已归档</Badge> : <div className="checkin-actions">
        <Button size="small" variant="quiet" aria-label={'编辑项目：' + project.config.name} onClick={() => setEditing(project)}>编辑</Button>
        <Button size="small" variant="quiet" disabled={working} onClick={() => setStatus(project, project.config.status === 'active' ? 'paused' : 'active')}>{project.config.status === 'active' ? '暂停' : '恢复'}</Button>
        <Button size="small" variant="quiet" disabled={working} onClick={() => setArchive(project)}>归档</Button>
      </div>}
    </li>; })}</ul> : <EmptyState title="还没有打卡项目" description="从模板开始，或者安排一项自己的习惯。" />}
  </section>;
  return <div className="checkin-page"><div className="checkin-inner">
    <header className="checkin-heading"><div><h1>打卡</h1><p>把想坚持的事，留个记录。</p></div>
      <Button variant="primary" leadingIcon={<Plus size={17} />} onClick={() => {
        if (!activeProjects.length) setEditing('new');
        else { setSelectedProject(activeProjects[0]?.projectId ?? ''); setAdHoc(true); }
      }}>{activeProjects.length ? '随手记录' : '新建项目'}</Button>
    </header>
    {notice && <div className="checkin-feedback" role="status"><span>{notice.text}</span>{notice.recordId && <Button variant="quiet" size="small" disabled={working}
      onClick={() => void perform(async () => { await undoCheckin(authHeaders, notice.recordId!); checkinChanged(); setNotice({text:'已撤销打卡'}); })}>撤销</Button>}</div>}
    {error && <div><InlineNotice tone="danger" title={error} /><Button variant="quiet" onClick={() => reload(value => value + 1)}>重试</Button></div>}
    <Tabs label="打卡分类" value={tab} onValueChange={next => setSearch(next === 'today' ? {} : { view: next })}
      items={tabs.map(item => ({ ...item, content: item.value !== tab ? null : busy && !day ? <LoadingState label="正在读取打卡…" />
        : tab === 'projects' ? projectPanel : tab === 'statistics' ? <section className="checkin-surface"><EmptyState title="月度统计" description="独立看板将在下一里程碑开放。" /></section> : mainList }))} />
    {record && <RecordSheet target={record} onClose={() => setRecord(undefined)} />}
    {editing && <ProjectSheet project={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} />}
    {adHoc && <Sheet open title={tab === 'history' ? '随手补录' : '随手记录'} onOpenChange={open => { if (!open) setAdHoc(false); }}
      footer={<Button variant="primary" disabled={!day || !activeProjects.some(project => project.projectId === selectedProject)} onClick={() => {
        const project = activeProjects.find(item => item.projectId === selectedProject);
        if (!day || !project) return;
        setAdHoc(false);
        setRecord({ projectId: project.projectId, config: project.config, day: tab === 'history' ? day.day : day.today, today: day.today, timezone: day.timezone });
      }}>继续</Button>}>
      <Select label="选择打卡项目" placeholder="选择打卡项目" value={selectedProject || null} options={activeProjects.map(project => ({ value: project.projectId, label: project.config.name }))}
        onValueChange={value => setSelectedProject(value ?? '')} />
      {!activeProjects.length && <p className="oui-help">先在「项目」启用一个打卡项目。</p>}
    </Sheet>}
    <ConfirmDialog open={!!archive} title="归档项目？" description="以后不再安排这个项目的打卡，历史记录仍可查看。" confirmLabel="归档"
      busy={working} onOpenChange={open => { if (!open) setArchive(undefined); }} onConfirm={() => { if (archive) setStatus(archive, 'archived'); }}>
      {archive?.config.name}
    </ConfirmDialog>
  </div></div>;
}
