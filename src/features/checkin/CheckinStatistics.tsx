import { useEffect, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, IconButton, InlineNotice, LoadingState, Select } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import { isPerfectCheckinDay, type CheckinDayStats, type CheckinMonth, type CheckinProject, type CheckinTrack } from '../../utils/checkin';
import { checkinRequest } from './api';
import './checkin-statistics.css';

function fraction(done: number, total: number) { return total ? Math.round(100 * done / total) : null; }
function labelRate(value: number | null) { return value === null ? '—' : value + '%'; }
function monthShift(month: string, delta: number) {
  const date = new Date(month + '-01T12:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}
function labelMonth(month: string) { return month ? month.slice(0, 4) + '年' + Number(month.slice(5)) + '月' : '本月'; }
function labelDay(day: string) { return Number(day.slice(5, 7)) + '月' + Number(day.slice(8)) + '日'; }

function monthMessage(data: CheckinMonth) {
  if (data.currentStreak >= 7) return '已经连着完成了 ' + data.currentStreak + ' 个计划日。按自己的节奏继续就好。';
  if (data.perfectDays >= 3) return '这个月已有 ' + data.perfectDays + ' 天完成了全部计划。';
  if (data.completed) return '每一次完成，都为自己的日常留下一点记录。';
  if (data.adHoc) return '这个月已经有了随手记录。';
  return '从随手记下第一件小事开始。';
}

function Overview({ data }: { data: CheckinMonth }) {
  const rate = fraction(data.completed, data.planned);
  return <section className="checkin-surface checkin-month-overview" aria-label="月度总览">
    <div className="checkin-progress">
      <svg className="checkin-progress-ring" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="42" pathLength="100" />
        {!!rate && <circle className="checkin-progress-value" cx="50" cy="50" r="42" pathLength="100" strokeDasharray={rate + ' 100'} transform="rotate(-90 50 50)" />}
      </svg>
      <div><h2>计划完成率</h2><strong>{labelRate(rate)}</strong><span>{data.completed} / {data.planned} 次</span></div>
    </div>
    <dl className="checkin-month-metrics">
      <div><dt>当前连击</dt><dd><strong>{data.currentStreak}</strong> 天<small>历史最长 {data.longestStreak} 天</small></dd></div>
      <div><dt>本月全勤</dt><dd><strong>{data.perfectDays}</strong> 天<small>完成全部计划</small></dd></div>
      <div><dt>本月记录</dt><dd><strong>{data.totalRecords}</strong> 条<small><span>计划 {data.completed}</span><span>随手 {data.adHoc}</span></small></dd></div>
    </dl>
    <p className="checkin-month-message">{monthMessage(data)}</p>
  </section>;
}

function DayRhythm({ days }: { days: CheckinDayStats[] }) {
  const fallback = days.findLastIndex(day => day.planned || day.adHoc);
  const [selected, setSelected] = useState(Math.max(fallback, 0));
  const index = Math.min(selected, days.length - 1);
  const day = days[index];
  function select(next: number) { setSelected(Math.max(0, Math.min(days.length - 1, next))); }
  function activate(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    event.preventDefault();
    select(event.key === 'Home' ? 0 : event.key === 'End' ? days.length - 1 :
      index + (event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : -1));
  }
  function pick(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    select(Math.floor((event.clientX - left) / width * days.length));
  }
  if (!day) return null;
  const summary = day.planned ? '计划完成 ' + day.completed + ' / ' + day.planned : day.scheduled ? '计划尚未开始' : '当天没有计划';
  return <section className="checkin-surface" aria-label="每日节奏">
    <header className="checkin-list-heading"><h2>每日节奏</h2>
      <span className="checkin-chart-key"><i data-marker="perfect" />全勤 <i data-marker="adhoc" />随手记</span>
    </header>
    <div className="checkin-rhythm" style={{ gridTemplateColumns: 'repeat(' + days.length + ', minmax(0, 1fr))' }}
      role="slider" tabIndex={0} aria-label="选择日期查看完成明细" aria-valuemin={1} aria-valuemax={days.length}
      aria-valuenow={index + 1} aria-valuetext={labelDay(day.day) + '，' + summary + (day.adHoc ? '，随手记 ' + day.adHoc : '')}
      onKeyDown={activate} onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        pick(event);
      }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event); }}>
      {days.map((item, i) => {
        const rate = fraction(item.completed, item.planned);
        const showLabel = i === 0 || i === days.length - 1 || (i + 1) % 5 === 0 && i < days.length - 2;
        return <span key={item.day} className="checkin-day-bar" aria-hidden="true" data-highlight={i === index || undefined}>
          <span className="checkin-day-track" data-scheduled={item.scheduled > 0 || undefined} aria-hidden="true">
            {!!rate && <span data-perfect={isPerfectCheckinDay(item) || undefined} style={{ height: rate + '%' }} />}
          </span>
          <span className="checkin-day-marker" data-adhoc={!!item.adHoc || undefined} aria-hidden="true" />
          <span className="checkin-day-label" aria-hidden="true">{showLabel ? i + 1 : ''}</span>
        </span>;
      })}
    </div>
    <div className="checkin-rhythm-detail" aria-live="polite" aria-atomic="true">
      <div><strong>{labelDay(day.day)}</strong><span>
        {summary}
        {day.missed ? ' · 漏打 ' + day.missed : ''}
        {day.incomplete ? ' · 未完成 ' + day.incomplete : ''}
        {day.offTarget ? ' · 未达标 ' + day.offTarget : ''}
        {day.adHoc ? ' · 随手记 ' + day.adHoc : ''}
      </span></div>
      <div className="checkin-chart-arrows">
        <IconButton variant="quiet" label="查看前一天" disabled={index === 0} onClick={() => select(index - 1)}><ChevronLeft size={17} /></IconButton>
        <IconButton variant="quiet" label="查看后一天" disabled={index === days.length - 1} onClick={() => select(index + 1)}><ChevronRight size={17} /></IconButton>
      </div>
    </div>
    <details className="checkin-day-table"><summary>查看逐日数据</summary>
      <table aria-label="每日节奏明细"><thead><tr><th>日期</th><th>计划</th><th>完成</th><th>随手记</th></tr></thead>
        <tbody>{days.map((item, i) => <tr key={item.day} aria-current={i === index ? 'date' : undefined}>
          <th scope="row">{item.day.slice(5).replace('-', '/')}</th><td>{item.planned}</td><td>{item.completed}</td><td>{item.adHoc}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </section>;
}

function Sparkline({ trend, lastDay }: { trend: NonNullable<CheckinTrack['trend']>; lastDay: number }) {
  const { points, unit } = trend;
  if (!points.length) return null;
  const values = points.map(point => point.value), min = Math.min(...values), max = Math.max(...values);
  const coords = points.map(point => ({
    x: 4 + (Number(point.day.slice(8)) - 1) / (lastDay - 1) * 152,
    y: min === max ? 17 : 28 - 22 * (point.value - min) / (max - min),
  }));
  const gaps: string[] = [];
  const path = coords.map(({ x, y }, i) => {
    const from = i ? Number(points[i - 1].day.slice(8)) + 1 : 1;
    const to = Number(points[i].day.slice(8)) - 1;
    if (i && from <= to) gaps.push(from === to ? from + '日' : from + '–' + to + '日');
    return (i && from > to ? 'L ' : 'M ') + x + ' ' + y;
  }).join(' ');
  const change = values.at(-1)! - values[0], label = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3, signDisplay: 'exceptZero' }).format(change);
  return <div className="checkin-sparkline">
    <svg viewBox="0 0 160 34" role="img" aria-label="本月数值走势">
      {coords.length > 1 && <path d={path} />}
      {coords.map(({ x, y }, i) => <circle key={points[i].day} cx={x} cy={y} r={i === coords.length - 1 ? 2.7 : 1.9} />)}
    </svg>
    <span>{coords.length > 1 ? '本月变化 ' + label : '当前记录 ' + values[0]}{unit ? ' ' + unit : ''}</span>
    {!!gaps.length && <span className="checkin-missing">缺测 {gaps.join('、')}</span>}
  </div>;
}

function TrackRibbons({ tracks }: { tracks: CheckinTrack[] }) {
  return <section className="checkin-surface" aria-label="项目轨道">
    <header className="checkin-list-heading"><h2>项目轨道</h2><span className="checkin-chart-key">
      <i data-marker="perfect" />全勤 <i data-marker="partial" />部分 <i data-marker="none" />未完成
    </span></header>
    {tracks.length ? <ul className="checkin-tracks">{tracks.map(track => <li key={track.projectId}>
      <div className="checkin-track-title"><strong>{track.name}</strong>
        <span>{labelRate(fraction(track.completed, track.planned))}</span>{track.currentStreak > 0 && <Badge tone="success">连击 {track.currentStreak} 天</Badge>}</div>
      <div className="checkin-ribbon" role="img" aria-label={track.name + '，本月每天的计划进度'}
        style={{ gridTemplateColumns: 'repeat(' + track.days.length + ', minmax(0, 1fr))' }}>
        {track.days.map(day => <i key={day.day} aria-hidden="true" title={labelDay(day.day) + (day.planned ? ' · ' + day.completed + ' / ' + day.planned : ' · 暂无开始的计划')}
          data-marker={isPerfectCheckinDay(day) ? 'perfect' : day.completed ? 'partial' : day.planned ? 'none' : undefined} />)}
      </div>
      {track.trend && <Sparkline trend={track.trend} lastDay={track.days.length} />}
    </li>)}</ul> : <EmptyState title="这个月暂无项目记录" description="开始打卡后，可以在这里查看每个项目的节奏。" />}
  </section>;
}

function ChoiceBreakdown({ choices }: { choices: NonNullable<CheckinMonth['choices']> }) {
  return <section className="checkin-surface" aria-label="常选内容">
    <header className="checkin-list-heading"><h2>常选内容</h2><span>来自 {choices.records} 条有选项的完成记录</span></header>
    <ul className="checkin-choice-bars">{choices.options.map(option => {
      const share = fraction(option.count, choices.records)!;
      return <li key={option.label}><span>{option.label}</span><span className="checkin-choice-meter" aria-hidden="true"><i style={{ width: share + '%' }} /></span><strong>{share}%</strong></li>;
    })}</ul>
    <p className="oui-help">多选时，同一条记录可计入多个选项。</p>
  </section>;
}

export function CheckinStatistics({ projects, refresh }: { projects: CheckinProject[]; refresh: number }) {
  const { authHeaders } = useAuth();
  const [search, setSearch] = useSearchParams();
  const month = search.get('month') ?? '', projectId = search.get('project') ?? '';
  const [result, setResult] = useState<{ data: CheckinMonth; key: string }>();
  const [problem, setProblem] = useState('');
  const [retry, setRetry] = useState(0);
  const key = month + ':' + projectId;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (month) query.set('month', month);
    if (projectId) query.set('projectId', projectId);
    setProblem('');
    void checkinRequest<CheckinMonth>(authHeaders, '/month?' + query, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ data, key });
    }).catch(cause => {
      if (!controller.signal.aborted) setProblem((cause as Error).message);
    });
    return () => controller.abort();
  }, [authHeaders, key, month, projectId, refresh, retry]);
  function select(name: 'month' | 'project', value: string | null) {
    const updated = new URLSearchParams(search);
    if (value) updated.set(name, value); else updated.delete(name);
    setSearch(updated, { replace: true });
  }
  const shown = month || result?.data.currentMonth || '';
  const data = result?.key === key ? result.data : undefined;
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(shown);
  return <div className="checkin-statistics">
    <div className="checkin-toolbar checkin-statistics-controls">
      <div className="checkin-month-picker" role="group" aria-label="选择统计月份">
        <IconButton label="上个月" variant="quiet" disabled={!validMonth || shown <= '0001-01' || !result && !!problem} onClick={() => select('month', monthShift(shown, -1))}><ChevronLeft size={20} /></IconButton>
        <strong>{validMonth ? labelMonth(shown) : '本月'}</strong>
        <IconButton label="下个月" variant="quiet" disabled={!validMonth || !result || shown >= result.data.currentMonth} onClick={() => select('month', monthShift(shown, 1))}><ChevronRight size={20} /></IconButton>
      </div>
      <Select label="筛选打卡项目" placeholder="全部项目" value={projectId || 'all'} options={[{ value: 'all', label: '全部项目' }, ...projects.map(project => ({ value: project.projectId, label: project.config.name }))]}
        onValueChange={value => select('project', value === 'all' ? null : value)} />
    </div>
    {problem ? <div><InlineNotice tone="danger" title={problem} /><div className="checkin-actions">
      <Button variant="quiet" onClick={() => setRetry(value => value + 1)}>重试</Button>
      {(month || projectId) && <Button variant="quiet" onClick={() => setSearch({ view: 'statistics' }, { replace: true })}>清除筛选</Button>}
    </div></div>
      : data ? <>
        <Overview data={data} />
        <DayRhythm key={data.month + projectId} days={data.days} />
        <TrackRibbons tracks={data.tracks} />
        {data.choices && <ChoiceBreakdown choices={data.choices} />}
      </> : <LoadingState label="正在汇总打卡…" />}
  </div>;
}
