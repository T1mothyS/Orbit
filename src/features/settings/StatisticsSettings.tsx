import { useCallback, useId, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowUpRight, Check } from 'lucide-react';
import { useSnapshotRead } from '../../hooks/useSnapshotRead';
import { readSavedReports, type SavedReport } from '../../services/statistics-settings';
import { Button, Tabs, TextLink, HelpPopover } from '../../ui';
import type { StatisticsFilters } from '../../utils/statistics-filters';
import { localDate, localMinute } from './display';
import { settingsCategories } from './navigation';
import { SettingRow, SettingSection, SettingsGroup } from './SettingFields';
import { SettingsDetail } from './SettingsDetail';
import { useSettingsActive, useSettingsRequest } from './SettingsState';
import { useStatisticsFilters } from './useStatisticsFilters';

function SavedReportRow({ report }: { report: SavedReport }) {
  const end = new Date(report.rangeEnd);
  // Report intervals exclude the end instant. Midnight belongs to the next day.
  const last = new Date(end.getTime() - 1).toISOString();
  const from = localDate(report.rangeStart), to = localDate(last);
  const range = from === to ? from : from + ' 至 ' + (from.slice(0, 4) === to.slice(0, 4) ? to.slice(5) : to);
  return <li>
    <TextLink to={'/project?view=statistics&report='+encodeURIComponent(report.id)}>
      <span>{range}</span><ArrowUpRight size={16} aria-hidden="true" />
    </TextLink>
    <HelpPopover label={range + ' 的时间范围'}>
      <p>开始　{localMinute(report.rangeStart)}</p>
      <p>截止　{localMinute(report.rangeEnd)} 前</p>
      <p>时区　{Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
    </HelpPopover>
  </li>;
}

function RetryRead({ load }: { load: () => void }) {
  return <Button onClick={event => {
    event.currentTarget.closest<HTMLElement>('section[tabindex]')?.focus();
    load();
  }}>重新读取</Button>;
}

function SavedReports() {
  const request = useSettingsRequest();
  const read = useCallback((signal: AbortSignal) => readSavedReports(request, signal), [request]);
  const { data, loading, error, load } = useSnapshotRead(read);
  if (error) return <p role="alert" className="settings-note settings-error-text settings-card-body">{error} <RetryRead load={load} /></p>;
  if (loading || !data) return <div className="settings-card-body">
    <p className="settings-help" role="status">正在读取报告…</p>
  </div>;
  return data.length
    ? <ul className="statistics-saved-list">{data.map(report => <SavedReportRow key={report.id} report={report} />)}</ul>
    : <div className="settings-card-body"><p className="settings-help">还没有已保存的报告。</p></div>;
}

export function StatisticsSettings() {
  const location = useLocation(), navigate = useNavigate(), active = useSettingsActive();
  const history = location.pathname.endsWith('/history');
  const { state, busy, dirty, locked, loading, readError, load, save, edit, discard } = useStatisticsFilters(active && !history);
  const [editing, setEditing] = useState<keyof StatisticsFilters | null>(null);
  const group = useId();
  function focus(field?: keyof StatisticsFilters) {
    const key = field ?? (state?.saved.taskType !== state?.draft.taskType ? 'taskType' : 'reportSource');
    document.getElementById(group + '-' + key)?.focus();
  }
  const filter = (key: keyof StatisticsFilters, label: string, options: Record<string, string>) => state &&
    <SettingsDetail triggerId={group + '-' + key} label={label} value={options[state.draft[key]]} expanded={editing === key}
      description={state.conflicts?.includes(key) ? `最新值为“${options[state.saved[key]]}”，请重新选择。` : undefined}
      onExpandedChange={open => setEditing(open ? key : null)}>
      {Object.entries(options).map(([value, title]) =>
        <SettingRow key={value} label={title} aria-pressed={state.draft[key] === value} chevron={false}
          trailingIcon={state.draft[key] === value ? <Check size={18} /> : undefined}
          disabled={locked} onPress={() => {
            focus(key);
            edit({ ...state.draft, [key]: value }, key);
            setEditing(null);
          }} />)}
    </SettingsDetail>;
  const stale = state ? ' 上次确认于 ' + state.at.toLocaleString('zh-CN', { hour12: false }) + '。' : '';
  const tabs = settingsCategories.find(item => item.id === 'statistics')!.children!;
  return <Tabs label="使用统计设置分类" value={history ? 'history' : 'filters'}
    onValueChange={value => navigate(tabs.find(item => item.id === value)!.to, { state: location.state })}
    items={tabs.map(item => ({ value: item.id, label: item.title, content: item.id === 'history'
      ? <SettingsGroup id="statistics-history" title="已保存报告">
        {active && history && <SavedReports />}
      </SettingsGroup>
      : <SettingSection id="statistics" bare title="默认筛选" description="默认筛选用于新打开的报告，不影响已保存的报告。">
        <SettingsGroup title="默认筛选条件" id="statistics-filters">
          {loading && <div className="settings-card-body"><p className="settings-help" role="status">正在读取统计偏好…{stale}</p></div>}
          {filter('taskType', '事项类型', { all: '全部事项', event: '日程', todo: '待办', reminder: '周期事项' })}
          {filter('reportSource', '日报来源', { all: '全部来源', local: 'Local', cloud: 'Cloud' })}
          {!loading && (busy || readError || state?.error || state?.notice || dirty) && <div className="settings-card-body">
            {busy && <p className="settings-help" role="status">正在保存默认筛选…</p>}
            {readError ? <p className="settings-help settings-error-text" role="alert">
              {readError}{stale}{dirty && '已保留草稿。'} <RetryRead load={load} />
            </p> : state?.error && <p className="settings-help settings-error-text" role="alert">{state.error}</p>}
            {!readError && state?.notice && <p className="settings-help" role="status">{state.notice}</p>}
            {state && dirty && !busy && <div className="settings-actions">
              <Button variant="primary" disabled={locked || !!state.conflicts?.length}
                onClick={() => { focus(); void save(state.draft); }}>保存默认筛选</Button>
              <Button variant="quiet" onClick={() => { focus(); discard(); setEditing(null); }}>取消</Button>
            </div>}
          </div>}
        </SettingsGroup>
        <SettingsGroup title="报告">
          <SettingRow label="查看个人活动报告" to="/project?view=statistics" trailingIcon={<ArrowUpRight size={16} />} />
        </SettingsGroup>
      </SettingSection> }))} />;
}
