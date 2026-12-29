import { ChevronLeft,ChevronRight,RotateCcw,CalendarRange,CheckCheck,ListPlus,Archive,BookOpen,ChartNoAxesCombined,Activity,BrainCircuit,Info,NotebookPen,ArrowUpRight } from 'lucide-react';
import { ReturnToToday } from './ReturnToToday';
import { PageFrame } from '../layouts/PageFrame';
import { useActivityReading } from '../hooks/useActivityReading';
import type { Detail, Report, Statistics } from '../services/activity-reports';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, IconButton, ReadFailure, Tooltip, Popover, Sheet, DateTimePicker } from '../ui';
import { reportMinute, reportRangeIssue, reportTimestamp, reportWallTime, resolveReportMinute } from '../utils/report-range';
import { useAuth } from '../hooks/useAuth';
import { AiCostTotals } from './AiCostTotals';
import { featureLabels, formatTokens } from '../utils/ai-pricing';
import { readReportUsage } from '../services/usage-summary';
import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { safeOrbitLink } from '../utils/orbit-links';
import '../styles/orbit-statistics.css';
const names:Record<string,string>={created:'新增事项',completed:'实际完成',backlog:'当前无日期待办',overdue:'逾期事项',aging:'长期未处理',rescheduled:'改期操作',notes:'新增记事',optimized:'成功优化',ai:'AI 确认执行',tools:'有效工具协助',assisted:'提醒卡片完成',reads:'知识阅读',citations:'实际引用',knowledge:'新增知识',intervals:'创建至完成间隔'};
function compactRange({ start, end }: Statistics['window']) {
  if (start === end) return start;
  if (start.slice(0, 7) === end.slice(0, 7)) return start.replace(/-/g, '.') + '–' + end.slice(8);
  if (start.slice(0, 4) === end.slice(0, 4)) return start.replace(/-/g, '.') + '–' + end.slice(5).replace('-', '.');
  const shortDate = (value: string) => value.replace(/-0?/g, '.');
  return <>{shortDate(start)}–<wbr />{shortDate(end)}</>;
}

function StatisticsInfo({ label, children }: { label: string; children: ReactNode }) {
  return <Popover title={label} className="activity-info-popover" trigger={<IconButton variant="quiet" label={label}><Info size={17}/></IconButton>}><div className="activity-stat-explanation">{children}</div></Popover>;
}
function detailDate(value: string, timeZone?: string) {
  if (!value || !value.includes('T')) return value;
  // A floating schedule time is a wall-clock value, not an instant in the device timezone.
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return value.replace('T',' ').slice(0,16);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || !timeZone) return value;
  try {
    return new Intl.DateTimeFormat('zh-CN', { timeZone, month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' }).format(date);
  } catch {
    return value;
  }
}
function ActivityHeatmap({ values }: { values: number[][] }) {
  const descriptionId = useId();
  const days = ['一','二','三','四','五','六','日'];
  const details = useRef<HTMLDetailsElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const periods = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(true);
  useLayoutEffect(() => {
    const element = details.current;
    if (!element) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      if (!width) return;
      const narrow = width <= 610;
      if (!narrow && periods.current?.contains(document.activeElement)) region.current?.focus({ preventScroll: true });
      setCompact(narrow);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [segment, setSegment] = useState(0);
  const start = compact ? segment : 24;
  const full = start === 24;
  const hours = Array.from({ length: full ? 24 : 6 }, (_, hour) => full ? hour : start + hour);
  const shade = (count: number) => Math.min(4, Math.ceil(count / 2));
  return <>
    <div className="activity-heatmap" role="img" aria-label="星期与小时活动热图" aria-describedby={descriptionId}>
      <div className="activity-heat-labels" aria-hidden="true"><span />{[0,6,12,18].map(hour => <span key={hour}>{full ? hour + ":00" : String(hour).padStart(2,"0")}</span>)}</div>
      {values.map((row, day) => <div className="activity-heat-row" key={day} aria-hidden="true"><span>{days[day]}</span>{row.map((count, hour) => <span className="activity-heat-cell" key={hour} title={`周${days[day]} ${hour}:00：${count} 次活动`} data-intensity={shade(count)} />)}</div>)}
    </div>
    <div id={descriptionId} className="heat-key">{['0','1–2','3–4','5–6','7+ 次'].map((name,i) =>
      <span key={name}><i data-intensity={i} />{name}</span>)}</div>
    <details ref={details} className="activity-heat-details"><summary>查看详细数据</summary>
      {compact && <div ref={periods} className="heat-periods" role="group" aria-label="小时范围">
        {[0,6,12,18,24].map(n => <Button key={n} variant="quiet" size="small" aria-pressed={n===start}
          onClick={() => setSegment(n)}>{n===24?'全天':String(n).padStart(2,'0')+'–'+String(n+5).padStart(2,'0')}</Button>)}
      </div>}
      <div ref={region} className="orbit-stat-table" data-segmented={!full} role="region" aria-label="每小时活动详细数据" tabIndex={0}>
        <table><caption>星期与小时活动次数（次）</caption><thead><tr><th scope="col">星期</th>{hours.map(hour => <th scope="col" key={hour}>{full ? hour + ":00" : String(hour).padStart(2,"0")}</th>)}</tr></thead>
          <tbody>{values.map((row, day) => <tr key={day}><th scope="row">周{days[day]}</th>{hours.map(hour => <td key={hour}>{row[hour] ?? 0}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </details>
  </>;
}
function Objects({rows,timeZone,emptyText="没有符合此口径的记录。"}:{rows:Detail[];timeZone?:string;emptyText?:string}) {const [limit,setLimit]=useState(20);useEffect(()=>setLimit(20),[rows]);return <>{rows.length?<ul className="activity-objects">{rows.slice(0,limit).map((d,i)=>{const href=d.href&&safeOrbitLink(d.href,window.location.origin);return <li key={`${d.id}:${i}`}>{href?<Link to={href}>{d.title}</Link>:<span>{d.title} · 对象已移除或无法定位</span>}<time>{detailDate(d.date,timeZone)}</time></li>;})}</ul>:<p className="orbit-stat-muted">{emptyText}</p>}{rows.length>limit&&<Button onClick={()=>setLimit(v=>v+20)}>再显示 20 条（共 {rows.length} 条）</Button>}</>;}

function AiUsageStatistics({ month }: { month?: string }) {
  const request = usePageRequest();
  const heading = useRef<HTMLHeadingElement>(null);
  const read = useCallback((signal: AbortSignal) => readReportUsage(request, month, signal), [request, month]);
  const { data: usage, error, load } = useSnapshotRead(read);
  return <section className="activity-module module-ai activity-ai-cost" aria-labelledby="activity-ai-cost-title">
    <div className="activity-section-heading"><h2 id="activity-ai-cost-title" tabIndex={-1} ref={heading}><BrainCircuit size={19}/>AI 用量与预估成本</h2></div>
    <p className="orbit-stat-muted">统计月份 {usage?.month || month || '当前月'}</p>
    {error ? <ReadFailure message={error} retryLabel="重试读取" onRetry={() => { heading.current?.focus(); void load(); }}/>
      : usage && !usage.summary.requests ? <p>本月暂无 AI 调用。</p> : usage ? <>
        <dl className="activity-ai-counts"><div><dt>总调用</dt><dd>{usage.summary.requests} 次</dd></div>
          <div><dt>Token{usage.summary.missingTokenRequests > 0 && '（完整回执）'}</dt><dd>{formatTokens(usage.summary.totalTokens)}</dd></div></dl>
        <AiCostTotals totals={usage.summary} rate={usage.exchangeRate}/>
        <p className="orbit-stat-muted">折合参考按 1 USD = {usage.exchangeRate} CNY 展示。</p>
        <dl className="activity-ai-features">{usage.features.map(row =>
          <div key={row.feature}><dt>{Object.hasOwn(featureLabels, row.feature) ? featureLabels[row.feature] : row.feature}</dt>
            <dd>{row.requests} 次</dd></div>)}</dl>
      </> : <p role="status">正在读取 AI 用量…</p>}
    <Link to="/settings/ai#ai-usage-pricing">配置模型单价 <ArrowUpRight size={14}/></Link>
  </section>;
}
export function UsageStatisticsView() {
  const { authHeaders } = useAuth();
  const [params, setParams] = useSearchParams();
  const heading = useRef<HTMLHeadingElement>(null);
  const reportId = params.get('report');
  const period = ['week', 'month', 'year', 'custom'].includes(params.get('period') || '') ? params.get('period')! : 'week';
  const date = params.get('date') || '', from = params.get('from') || '', to = params.get('to') || '';
  const [detailTab, setDetailTab] = useState('completed');
  const [selectedMetric, setSelectedMetric] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState(''), [draftTo, setDraftTo] = useState('');
  const [original, setOriginal] = useState({ from: '', to: '' });
  const liveRange = !reportId && period === 'custom';
  const currentFrom = liveRange ? reportTimestamp(from) : '';
  const currentTo = liveRange ? reportTimestamp(to) : '';
  const { data, report, freshness, check, create, load, update, isCurrent, lastRead, loading, error } = useActivityReading(
    reportId, reportId ? '' : period, reportId ? '' : date,
    currentFrom, currentTo,
  );
  const last = lastRead ? '上次读取于 ' + lastRead.toLocaleString('zh-CN', { hour12: false }) + '。' : '';
  const changed = freshness?.changed;
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState('');
  const [preview, setPreview] = useState<Report>();
  const confirmSend = !!preview && report === preview;
  const checking = !!report && (!freshness || freshness.pending);
  const blocked = !!busy || loading || !!error || checking || !!freshness?.error;
  useEffect(() => {
    setSelectedMetric(null);
    setActionError('');
    setPreview(undefined);
  }, [lastRead]);

  function retryRead() {
    heading.current?.focus();
    setActionError('');
    void load();
  }

  function reset(updates: Record<string, string>) {
    const next = new URLSearchParams(params);
    next.delete('report');
    for (const [key, value] of Object.entries(updates)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!reportId && updates.period === period && updates.date === date && updates.from === currentFrom && updates.to === currentTo) {
      void load();
    }
    setParams(next);
  }

  const turn = useRef<{ button: HTMLButtonElement; date: string; period: string }>();
  useEffect(() => {
    const target = turn.current;
    if (!target) return;
    if (target.period !== period || target.date !== date || reportId || error) {
      turn.current = undefined;
    } else if (data && !loading) {
      // Disabling the native button during a read can move focus to the
      // document. Leave it alone when the user has chosen a destination.
      turn.current = undefined;
      if (document.activeElement === document.body) target.button.focus({ preventScroll: true });
    }
  }, [data, loading, error, period, date, reportId]);

  function shift(n: number, button: HTMLButtonElement) {
    if (!data || period === 'custom') return;
    const d = new Date(`${data.window.start}T12:00:00Z`);
    if (period === 'week') d.setUTCDate(d.getUTCDate() + 7 * n);
    else if (period === 'month') d.setUTCMonth(d.getUTCMonth() + n);
    else d.setUTCFullYear(d.getUTCFullYear() + n);
    const nextDate = d.toISOString().slice(0, 10);
    turn.current = document.activeElement === button ? { button, date: nextDate, period } : undefined;
    reset({ period, date: nextDate, from: '', to: '' });
  }

  async function request(path: string, method = 'GET', body?: unknown) {
    const response = await fetch(path, { method,
      headers: { ...authHeaders(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || '操作失败');
    return value;
  }

  async function action(kind: 'save' | 'insights' | 'preview' | 'deliver') {
    if (!data || blocked || !isCurrent() || (kind === 'deliver' && !confirmSend)) return;
    setBusy(kind);
    setActionError('');
    try {
      let current = report;
      if (!current || (changed && kind !== 'deliver')) {
        current = await create(data);
      }
      if (!isCurrent()) return;
      if (kind === 'preview') {
        const selected = current;
        if (update(() => ({ report: selected, data: selected.snapshot }))) setPreview(selected);
        return;
      }
      const path = '/api/orbit/activity-reports/' + encodeURIComponent(current.id);
      if (kind === 'insights') await request(path + '/insights', 'POST');
      if (kind === 'deliver') {
        await request(path + '/deliver', 'POST', { confirm: true });
        setPreview(undefined);
      }
      if (!isCurrent()) return;
      if (current.id === reportId) { await load(); return; }
      const next = new URLSearchParams(params);
      next.set('report', current.id);
      setParams(next);
    } catch (cause) {
      if (isCurrent()) setActionError(cause instanceof Error ? cause.message : '操作失败');
    } finally { setBusy(''); }
  }

  const a=data?.activity;
  const metric=(key:string,value:number|string|null,label=names[key])=><Button key={key} variant="quiet" className={`orbit-stat-metric activity-metric-button metric-${key}`} aria-label={`${label}，${value===null?'未记录':value}，查看明细`} onClick={()=>setSelectedMetric(key)}><span>{key==='completed'?<CheckCheck size={17}/>:key==='created'?<ListPlus size={17}/>:key==='backlog'?<Archive size={17}/>:key==='notes'?<NotebookPen size={17}/>:key==='knowledge'?<BookOpen size={17}/>:null}{label}<ChevronRight size={15}/></span><strong>{value===null?'未记录':value}</strong></Button>;
  const daily=data?Array.from({length:Math.round((Date.parse(data.window.end+'T12:00Z')-Date.parse(data.window.start+'T12:00Z'))/86400000)+1},(_,i)=>{const d=new Date(data.window.start+'T12:00Z');d.setUTCDate(d.getUTCDate()+i);const date=d.toISOString().slice(0,10);return a!.daily.find(v=>v.date===date)||{date,created:0,completed:0,notes:0,rescheduled:0};}):[];
  const [series, setSeries] = useState<'both'|'completed'|'created'>('both');
  const maximum=Math.max(1,...daily.flatMap(d=>[d.created,d.completed]));const points=(field:'created'|'completed')=>daily.map((d,i)=>`${30+i*900/Math.max(1,daily.length-1)},${190-d[field]*160/maximum}`).join(' ');
  function openRange(open: boolean) {
    if (open) {
      const selection = liveRange ? { from: currentFrom, to: currentTo } :
        { from: data?.window.startAt || '', to: data?.window.endAt || '' };
      setOriginal(selection);
      setDraftFrom(reportMinute(selection.from));
      setDraftTo(reportMinute(selection.to));
    }
    setCustomOpen(open);
  }
  const start = customOpen ? resolveReportMinute(draftFrom, original.from) : '';
  const end = customOpen ? resolveReportMinute(draftTo, original.to) : '';
  const unsupportedYear = (draft: string, timestamp: string) =>
    draft.startsWith('0000-') || (!draft && !!timestamp && !reportMinute(timestamp));
  const rangeIssue = customOpen && (unsupportedYear(draftFrom, original.from) || unsupportedYear(draftTo, original.to))
    ? '日期选择器支持 0001 至 9999 年，请重新选择日期。'
    : reportRangeIssue(start, end);
  function applyRange() {
    if (rangeIssue) return;
    reset({ period: 'custom', date: '', from: start, to: end });
    setCustomOpen(false);
  }
  const metricUntracked = selectedMetric==='rescheduled' ? a?.rescheduled===null : selectedMetric==='optimized' ? a?.notesOptimized===null : selectedMetric==='ai' ? a?.aiConfirmed===null : (selectedMetric==='reads'||selectedMetric==='citations') ? !data?.historyTracked : false;
  const periodName=period==='month'?'月':period==='year'?'年':'周';
  return <PageFrame className="orbit-statistics-page"><div className="orbit-statistics"><ReturnToToday heading={heading} title="个人活动报告" actions={<StatisticsInfo label="个人活动统计口径"><p>实际完成按有效完成时间统计；安排完成率按本期安排计算。周期事项与日历投影只计一次，无日期待办纳入新增、有效完成和积压。</p><p>未记录的历史不会补为零。默认事项与日报筛选可在设置中调整。</p></StatisticsInfo>} />
    <div className="activity-overview-card"><div className="orbit-stat-controls"><div className="activity-period-controls"><div className="activity-periods" role="group" aria-label="报告周期">{[['week','周'],['month','月'],['year','年']].map(([id,label])=><Button key={id} variant={period===id&&!reportId?'primary':'quiet'} aria-pressed={period===id&&!reportId} onClick={()=>{reset({period:id,date:'',from:'',to:''});}}>{label}</Button>)}
    <Popover title="自定义时间范围" align="start" className="activity-range-popover" open={customOpen} onOpenChange={openRange} trigger={<Button variant={period==='custom'&&!reportId?'primary':'quiet'} aria-pressed={period==='custom'&&!reportId} leadingIcon={<CalendarRange size={16}/>}>自定义</Button>}>
      <div className="activity-custom-range"><label>开始（设备时区）<DateTimePicker label="范围开始" value={draftFrom} onChange={setDraftFrom}/></label><label>结束，不包含<DateTimePicker label="范围结束" value={draftTo} onChange={setDraftTo}/></label></div>
      {rangeIssue && <p role="status" className="oui-help">{rangeIssue}</p>}
      <div className="oui-picker-footer">
        <Button variant="primary" disabled={!!rangeIssue} onClick={applyRange}>应用</Button>
        <Button onClick={() => setCustomOpen(false)}>取消</Button>
      </div>
    </Popover></div>
    <div className="activity-period-navigation" role="group" aria-label="切换周期">
      {period!=='custom'&&<Tooltip content={`上一${periodName}`}><IconButton variant="quiet" label={`上一${periodName}`} disabled={!data||!!busy} onClick={event=>shift(-1, event.currentTarget)}><ChevronLeft size={18}/></IconButton></Tooltip>}
      {data ? <div className="activity-window">
        <Popover title="精确时间范围" className="activity-info-popover" trigger={
          <Button variant="quiet" className="activity-current-period" aria-label={`${data.window.start} 至 ${data.window.end}，精确时间范围`}>
            <span className="activity-short-date">{compactRange(data.window)}</span>
            <span className="activity-full-date">{data.window.start} 至 {data.window.end}</span>
          </Button>}>
          <div className="activity-stat-explanation">
            <p>时区　{data.window.timezone}</p>
            <p>开始　{reportWallTime(data.window.startAt, data.window.timezone)}<br />
              UTC　{reportTimestamp(data.window.startAt)}</p>
            <p>截止　{reportWallTime(data.window.endAt, data.window.timezone)} 前<br />
              UTC　{reportTimestamp(data.window.endAt)}</p>
          </div>
        </Popover>
      </div> : <span className="activity-current-period">{error ? '未能读取' : '读取中…'}</span>}
      {period!=='custom'&&<Tooltip content={`下一${periodName}`}><IconButton variant="quiet" label={`下一${periodName}`} disabled={!data||!!busy} onClick={event=>shift(1, event.currentTarget)}><ChevronRight size={18}/></IconButton></Tooltip>}
      <Tooltip content={`返回当前${period==='custom'?'周':periodName}`}><IconButton variant="quiet" label={`返回当前${period==='custom'?'周':periodName}`} onClick={()=>{const current=period==='custom'?'week':period;reset({period:current,date:'',from:'',to:''});}}><RotateCcw size={16}/></IconButton></Tooltip>
    </div></div></div>
    {error && <ReadFailure message={last + error} retryLabel="重试读取" onRetry={retryRead} />}
    {loading && <p role="status">{data ? last + '正在更新…' : '正在读取个人活动…'}</p>}
    {checking && !loading && <p role="status">正在核对最新数据…</p>}
    {freshness?.error && <ReadFailure message={'当前展示已保存快照，最新数据暂时无法核对。' + freshness.error}
      retryLabel="重新核对" onRetry={() => { heading.current?.focus(); void check(); }} />}
    {actionError && <ReadFailure message={actionError} retryLabel="重试读取" onRetry={retryRead} />}
    {data&&a&&<>
      {report && <span className="orbit-stat-muted">已保存快照</span>}
      <div className="orbit-stat-grid activity-overview-metrics">{metric('completed',a.actualCompleted)}{metric('created',a.created)}{metric('notes',a.notesAdded)}{metric('backlog',a.backlog,'待安排')}</div>
    </>}
    </div>
    {data&&a&&<>
      <div className="activity-analysis-grid">
        <section className="activity-module module-execution">
          <div className="activity-section-heading"><h2><ChartNoAxesCombined size={19}/>执行趋势</h2><div className="activity-chart-legend">{(['completed','created'] as const).map(key =>
            <Button key={key} variant="quiet" size="small" className={'activity-legend-'+key}
              aria-pressed={series==='both'||series===key} aria-disabled={series===key}
              onClick={() => setSeries(old => old===key ? old : old==='both' ? (key==='created'?'completed':'created') : 'both')}>
              {key==='completed'?'● 完成':'◆ 新增'}</Button>) }</div></div>
          {!daily.some(d => (series!=='created' && d.completed) || (series!=='completed' && d.created))
            ? <p className="orbit-stat-muted">{series==='both'?'本期没有新增或完成事项':series==='created'?'本期没有新增事项':'本期没有完成事项'}</p>
            : <div className="activity-chart" role="img" aria-label={series==='both'?'每日新增与实际完成趋势，精确数据见下方数据表':series==='created'?'每日新增趋势':'每日实际完成趋势'}>
            <div className="activity-scale" aria-hidden="true">
              <span>{maximum}</span><span>{maximum % 2 === 0 ? maximum / 2 : ''}</span><span>0</span>
            </div>
            <svg className="activity-trend" viewBox="30 24 900 172" preserveAspectRatio="none" aria-hidden="true">
              {[0, .5, 1].map(part => <line key={part} x1="30" y1={190-part*160} x2="930" y2={190-part*160}
                stroke="currentColor" opacity=".12" vectorEffect="non-scaling-stroke" />)}
              {daily.length <= 14 ? daily.map((d,i) => {
                const slot = 900 / daily.length, x = 30 + (i + .5) * slot, width = Math.min(26, slot * .25);
                return <g key={d.date}>
                  <rect visibility={series==='created'?'hidden':'visible'} x={x-width-3} y={190-d.completed*160/maximum} width={width} height={d.completed*160/maximum} rx="3" fill="var(--stat-completion)" />
                  <rect visibility={series==='completed'?'hidden':'visible'} x={x+3} y={190-d.created*160/maximum} width={width} height={d.created*160/maximum} rx="3" fill="var(--stat-execution)" />
                </g>;
              }) : <>{(['created','completed'] as const).filter(key => series==='both'||series===key).map(field => <polyline strokeDasharray={field==='created'?'6 3':undefined} key={field} points={points(field)} fill="none"
                stroke={field === 'created' ? 'var(--stat-execution)' : 'var(--stat-completion)'} strokeWidth="2" vectorEffect="non-scaling-stroke" />)}</>}
            </svg>
            <div className="activity-axis" data-bars={daily.length <= 14 || undefined} aria-hidden="true">
              {daily.length <= 14 ? daily.map((item,i) => <span key={item.date}
                data-tick={i === 0 || i === daily.length - 1 || i === Math.floor(daily.length / 2) || undefined}>
                {item.date.slice(5).replace('-', '/')}</span>) : <><span>{data.window.start}</span><span>{data.window.end}</span></>}
            </div>
          </div>}
          <details><summary>展开数据表</summary><div className="orbit-stat-table" role="region" aria-label="每日活动详细数据" tabIndex={0}><table><thead><tr><th>日期</th><th>新增</th><th>实际完成</th><th>记事</th><th>改期</th></tr></thead><tbody>{daily.map(d=><tr key={d.date}><th>{d.date}</th><td>{d.created}</td><td>{d.completed}</td><td>{d.notes}</td><td>{d.date<a.coverage.since.slice(0,10)?'未记录':d.rescheduled}</td></tr>)}</tbody></table></div></details>
        </section>
        <section className="activity-module module-completion">
          <div className="activity-section-heading"><h2>安排完成度</h2><StatisticsInfo label="安排完成度统计口径"><p>分母是本期安排日期内事项及周期实例，分子是其中当前已完成事项。实际完成按有效完成时间统计，包含无日期待办，两者口径不同。</p><p>创建至完成间隔：{a.averageCompletionHours===null?'暂无可靠样本':`${a.averageCompletionHours} 小时`}；可靠样本 {a.completionSamples} 项。</p>{data.tasks.unknownCompletedAt>0&&<p>{data.tasks.unknownCompletedAt} 项历史完成时间未记录。</p>}</StatisticsInfo></div>
          <div className="activity-completion-ratio"><strong>{data.tasks.rate===null?'—':data.tasks.rate}<small>{data.tasks.rate!==null&&'%'}</small></strong><span>{data.tasks.total?`${data.tasks.completed} / ${data.tasks.total} 项`:'暂无安排'}</span></div>
          {data.tasks.total>0&&<div className="activity-progress"><span style={{width:`${data.tasks.rate||0}%`}}/></div>}<div className="activity-completion-key"><span>已完成 {data.tasks.completed}</span><span>未完成 {data.tasks.pending}</span></div>
          <Button variant="quiet" className="activity-pending-link" onClick={()=>setSelectedMetric('scheduled')}>查看未完成事项<ArrowUpRight size={17}/></Button>
          <div className={`activity-overdue-status${a.overdue?' has-overdue':''}`}><CheckCheck size={17}/>{a.overdue?`${a.overdue} 项逾期`:'当前没有逾期事项'}{a.overdue>0&&<Button variant="quiet" onClick={()=>setSelectedMetric('overdue')}>查看</Button>}</div>
          {data.tasks.unknownCompletedAt>0&&<p className="orbit-stat-muted">{data.tasks.unknownCompletedAt} 项历史完成时间未记录</p>}
        </section>
      </div>
      <div className="activity-detail-grid">
        <section className="activity-module module-records"><div className="activity-section-heading"><h2>活动明细</h2><StatisticsInfo label="活动明细统计口径"><p>沿用当前报告的事项类型筛选；明细按真实记录展示，已移除或无法定位的对象保留记录。</p></StatisticsInfo></div><div className="activity-detail-tabs" role="group" aria-label="活动明细类型">{[['completed','完成'],['created','新增'],['notes','记事']].map(([id,label])=><Button key={id} variant={detailTab===id?'primary':'quiet'} aria-pressed={detailTab===id} onClick={()=>setDetailTab(id)}>{label}<span>{a.metricDetails[id]?.length??0}</span></Button>)}</div><Objects timeZone={data?.window.timezone} rows={a.metricDetails[detailTab]||[]}/></section>
        <section className="activity-module module-rhythm"><div className="activity-section-heading"><h2><Activity size={19}/>一周节律</h2><StatisticsInfo label="节律统计口径"><p>统计事项创建、有效完成、用户聊天与记事创建；系统通知不计入。</p></StatisticsInfo></div><ActivityHeatmap values={a.heatmap}/><div className="activity-rhythm-metrics">{metric('knowledge',data.knowledge.added)}{metric('ai',a.aiConfirmed)}</div></section>
      </div>
      <details className="activity-more-statistics"><summary>更多统计</summary>
        <section className="activity-module module-backlog"><div className="activity-section-heading"><h2><Archive size={19}/>积压与逾期</h2><StatisticsInfo label="积压与逾期统计口径"><p>当前状态快照：{detailDate(data.window.asOf,data.window.timezone)}。长期未处理指创建超过七天的无日期待办；不反推历史积压。改期只计有记录的日期变更操作。</p></StatisticsInfo></div><div className="orbit-stat-grid">{metric('backlog',a.backlog)}{metric('overdue',a.overdue)}{metric('aging',a.aging)}{metric('rescheduled',a.rescheduled)}</div>{metric('intervals',a.averageCompletionHours===null?'暂无可靠样本':`${a.averageCompletionHours} 小时`)}</section>
        <section className="activity-module module-knowledge"><div className="activity-section-heading"><h2><BookOpen size={19}/>知识积累</h2><StatisticsInfo label="知识积累统计口径"><p>知识当前有效 {data.knowledge.active} 条。阅读同条目半小时内去重；每条 AI 回复只计实际引用的条目。采集起点 {data.trackingSince.slice(0,10)}，历史未采集不表示零。</p></StatisticsInfo></div><div className="orbit-stat-grid">{metric('notes',a.notesAdded)}{metric('optimized',a.notesOptimized)}{metric('knowledge',data.knowledge.added)}{metric('reads',data.historyTracked?data.knowledge.reads:null)}{metric('citations',data.historyTracked?data.knowledge.citations:null)}</div><details><summary>知识条目</summary><Objects timeZone={data?.window.timezone} rows={data.knowledgeDetails}/></details></section>
        <section className="activity-module module-ai"><div className="activity-section-heading"><h2><BrainCircuit size={19}/>AI 协作与主题</h2><StatisticsInfo label="AI 协作与主题统计口径"><p>确认执行的创建或修改、成功工具步骤、从提醒卡片完成。建议生成不计采纳；不推断 AI 导致完成。</p><p>分类表示本期新增事项数量，不表示精力或时间占比。</p></StatisticsInfo></div><div className="orbit-stat-grid">{metric('ai',a.aiConfirmed)}{metric('assisted',a.reminderCompleted)}{metric('tools',a.toolUses)}</div><div className="activity-categories">{a.categories.length?a.categories.map(c=><details key={c.id}><summary>{({life:'生活',work:'工作',study:'学习',other:'其他'} as Record<string,string>)[c.id]||c.id} · {c.count} 项</summary><Objects timeZone={data?.window.timezone} rows={a.metricDetails['category:'+c.id]||[]}/></details>):<p className="orbit-stat-muted">本期没有分类事项。</p>}</div><div className="activity-categories">{a.sources?.map(s=><details key={s.id}><summary>创建来源：{({manual:'手动',ai:'AI 确认',import:'导入',unknown:'未记录'} as Record<string,string>)[s.id]} · {s.count}</summary><Objects timeZone={data?.window.timezone} rows={a.metricDetails['source:'+s.id]||[]}/></details>)}</div></section>
      </details>
    <section className="activity-insights-section"><div className="activity-section-heading"><h2>洞察与报告</h2><StatisticsInfo label="洞察生成说明"><p>点击生成后使用当前账号的 Provider 与模型；模型只读取统计和事项摘要。</p><p>改期、来源、AI 确认与记事优化从 {a.coverage.since.slice(0,10)} 开始采集。{a.coverage.mode==='complete'?'本期在采集范围内。':a.coverage.mode==='none'?'本期这些事件未记录。':'本期仅有部分记录。'}</p></StatisticsInfo></div>
    {changed&&<p role="status">数据已变化，当前展示已保存快照。可重新生成洞察更新快照。</p>}<div className="activity-report-actions">
      <Button variant="quiet" tone="brand" aria-label="保存事实报告" disabled={blocked} onClick={()=>void action('save')}>{busy==='save'?'保存中…':'保存报告'}</Button>
      <Button variant="quiet" tone="brand" disabled={blocked} onClick={()=>void action('insights')}>{busy==='insights'?'正在生成洞察…':report?.insights.length?'重新生成洞察':'生成洞察'}</Button>
      <Button variant="quiet" tone="brand" aria-label="预览并发送周报" disabled={blocked} onClick={()=>void action('preview')}>预览周报</Button>
    </div>{report?.insightError&&<p role="status">{report.insightError}。事实报告仍可阅读。</p>}{report?.insights.map((i,index)=><article className="activity-insight" key={index}><p>{i.text}</p><small>统计依据：{i.metrics.map(m=>names[m]||m).join('、')}</small><Objects timeZone={data?.window.timezone} emptyText="本条洞察基于汇总统计，未关联具体对象；可展开对应指标查看明细。" rows={Object.values(a.metricDetails).flat().filter(d=>i.objects.includes(d.id)).filter((d,n,rows)=>rows.findIndex(v=>v.id===d.id)===n)}/></article>)}
    {confirmSend&&<div className="activity-send-preview" role="region" aria-label="周报发送预览"><h3>Orbit Weekly · 发送预览</h3><p>{data.window.start} — {data.window.end} · 完成 {a.actualCompleted} 项，新增 {a.created} 项，积压 {a.backlog} 项，逾期 {a.overdue} 项。</p><p>知识新增 {data.knowledge.added} 条，记事新增 {a.notesAdded} 条，AI 确认执行 {a.aiConfirmed??'未记录'} 项。</p>{report?.insights.map((i,n)=><p key={n}>{i.text}</p>)}<h4>下一周期到期事项</h4><Objects timeZone={data?.window.timezone} rows={a.upcoming}/><p className="orbit-stat-muted">预览已绑定事实快照；确认后发送这份报告到已开启的邮件与站内渠道。同一报告和渠道去重；模型不可用时发送事实版。</p><Button disabled={blocked} onClick={()=>void action('deliver')}>{busy==='deliver'?'排队中…':'确认发送这份报告'}</Button><Button disabled={!!busy} onClick={()=>setPreview(undefined)}>取消</Button></div>}{report?.deliveries?.map(d=><p className="orbit-stat-muted" key={d.id}>{d.channel==='email'?'邮件':'站内'}：{({pending:'已排队',sending:'投递中',sent:d.channel==='email'?'SMTP accepted（收件箱未验证）':'已投递聊天',failed:'失败',suppressed:'已停止投递'} as Record<string,string>)[d.status]||d.status}{d.lastError&&` · ${d.lastError}`}</p>)}<details><summary>情报日报 · {data.reports.total} 份</summary><p className="orbit-stat-muted">与个人周报独立，同日同来源重发计一份；候选 {data.reports.candidates} 份不计入。</p><ul>{data.reportDetails.map(r=><li key={r.id}><Link to={'/reports/'+r.reportDate}>{r.reportDate} · {r.source}</Link></li>)}</ul></details></section>
    <AiUsageStatistics month={reportId || period === 'custom' ? data.window.end.slice(0, 7) : date.slice(0, 7) || undefined}/>
    </>}
    <Sheet open={!!selectedMetric} onOpenChange={open=>{if(!open)setSelectedMetric(null);}} title={selectedMetric==='scheduled'?'本期未完成事项':names[selectedMetric||'']||'活动明细'}><div className="activity-metric-detail">{selectedMetric==='intervals'&&<p className="orbit-stat-muted">可靠样本 {a?.completionSamples??0} 项；创建至完成间隔不表示投入或专注时长。</p>}{selectedMetric==='scheduled'?<Objects timeZone={data?.window.timezone} rows={data?.details.filter(item=>!item.completed)||[]}/>:<Objects timeZone={data?.window.timezone} rows={a?.metricDetails[selectedMetric||'']||[]} emptyText={metricUntracked?'本期此项历史未采集，不能按零计算。':'没有符合此口径的记录。'}/>}</div></Sheet>
  </div></PageFrame>;
}
