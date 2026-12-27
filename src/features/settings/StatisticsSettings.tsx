import { useEffect,useState } from 'react';
import { useLocation,useNavigate } from 'react-router-dom';
import { ArrowUpRight, Check } from 'lucide-react';
import { localDate, localMinute } from './display';
import { Button,Tabs,TextLink,HelpPopover } from '../../ui';
import { DEFAULT_STATISTICS_FILTERS,parseStatisticsFilters,type StatisticsFilters } from '../../utils/statistics-filters';
import { SettingsDetail } from './SettingsDetail';
import { SettingRow,SettingSection,SettingsGroup } from './SettingFields';
import { settingsCategories } from './navigation';
import { useSettingsActive,useSettingsDirty,useSettingsRequest } from './SettingsState';

type SavedReport = { id:string; rangeStart:string; rangeEnd:string };

function SavedReportRow({ report }: { report: SavedReport }) {
  const start = new Date(report.rangeStart);
  const end = new Date(report.rangeEnd);
  // Report intervals exclude the end instant. Midnight belongs to the next day.
  const last = Number.isFinite(end.getTime()) && end > start ? new Date(end.getTime() - 1).toISOString() : report.rangeEnd;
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

export function StatisticsSettings() {
  const location=useLocation(),navigate=useNavigate(),active=useSettingsActive(),request=useSettingsRequest();
  const history=location.pathname.endsWith('/history');
  const [saved,setSaved]=useState<StatisticsFilters|null>(null),[draft,setDraft]=useState<StatisticsFilters>({...DEFAULT_STATISTICS_FILTERS});
  const [reports,setReports]=useState<SavedReport[]>([]),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0);
  const dirty=!!saved&&JSON.stringify(saved)!==JSON.stringify(draft);
  useSettingsDirty('statistics',dirty);
  useEffect(()=>{
    if(!active)return;
    let alive=true;
    const load=async()=>{setError('');try{
      if(history){const r=await request('/api/orbit/activity-reports');const d=await r.json();if(!r.ok)throw new Error(d.error||'报告列表读取失败');if(alive){setReports(d.reports||[]);setLoaded(true);}}
      else {const r=await request('/api/orbit/preferences');const d=await r.json();if(!r.ok)throw new Error(d.error||'统计偏好读取失败');const value=parseStatisticsFilters(d.statisticsFilters||DEFAULT_STATISTICS_FILTERS);if(alive){setSaved(value);if(!dirty)setDraft(value);}}
    }catch(e){if(alive&&!(e instanceof DOMException&&e.name==='AbortError'))setError(e instanceof Error?e.message:'读取失败');}};
    void load();return()=>{alive=false;};
  },[active,history,retry,request]);
  const [editing, setEditing] = useState<keyof StatisticsFilters | null>(null);
  const save=async(next: StatisticsFilters)=>{
    if (busy || !saved) return;
    setDraft(next);
    setBusy(true);setError('');setNotice('');try{
    const r=await request('/api/orbit/preferences',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({statisticsFilters:next})});const d=await r.json();if(!r.ok)throw new Error(d.error||'保存失败');setSaved(next);setEditing(null);setNotice('默认筛选已保存');
  }catch(e){setError(e instanceof Error?e.message:'保存失败');}finally{setBusy(false);}};
  const filter = (key: keyof StatisticsFilters, label: string, options: Record<string, string>) =>
    <SettingsDetail label={label} value={options[draft[key]]} expanded={editing === key}
      onExpandedChange={open => setEditing(open ? key : null)}>
      {Object.entries(options).map(([value, title]) =>
        <SettingRow key={value} label={title} aria-pressed={draft[key] === value} chevron={false}
          trailingIcon={draft[key] === value ? <Check size={18} /> : undefined}
          disabled={busy} onPress={() => {
            if (draft[key] === value) setEditing(null);
            else if (dirty) {
              // After a failed save, keep edits local until explicit retry or cancel.
              setDraft({...draft, [key]: value});
              setError('');
              setEditing(null);
            } else void save({...draft, [key]: value});
          }} />)}
    </SettingsDetail>;
  const tabs=settingsCategories.find(item=>item.id==='statistics')!.children!;
  return <><Tabs label="使用统计设置分类" value={history?'history':'filters'} onValueChange={value=>navigate(tabs.find(item=>item.id===value)!.to,{state:location.state})} items={tabs.map(item=>({value:item.id,label:item.title,content:item.id==='history'?<SettingSection id="statistics-history" title="已保存报告">
    {!loaded&&!error?<div className="settings-card-body"><p className="settings-help" role="status">正在读取报告…</p></div>:reports.length?<ul className="statistics-saved-list">{reports.map(report=><SavedReportRow key={report.id} report={report}/>)}</ul>:loaded?<div className="settings-card-body"><p className="settings-help">还没有已保存的报告。</p></div>:null}
  </SettingSection>:<SettingSection id="statistics" bare title="默认筛选" description="默认筛选用于新打开的报告，不影响已保存的报告。">
    <SettingsGroup title="默认筛选条件" id="statistics-filters">
      {!saved?<div className="settings-card-body"><p className="settings-help" role="status">正在读取统计偏好…</p></div>:<>
        {filter('taskType', '事项类型', {all:'全部事项',event:'日程',todo:'待办',reminder:'周期事项'})}
        {filter('reportSource', '日报来源', {all:'全部来源',local:'Local',cloud:'Cloud'})}
        {dirty && !busy && <div className="settings-actions settings-card-body">
          <Button variant="primary" onClick={()=>void save(draft)}>保存默认筛选</Button>
          <Button variant="quiet" onClick={()=>{setDraft(saved);setError('');setNotice('');}}>取消</Button>
        </div>}
      </>}
    </SettingsGroup>
    <SettingsGroup title="报告">
      <SettingRow label="查看个人活动报告" to="/project?view=statistics" trailingIcon={<ArrowUpRight size={16}/>}/>
    </SettingsGroup>
  </SettingSection>}))}/>{notice&&<p className="settings-note" role="status">{notice}</p>}{error&&<p className="settings-note settings-error-text" role="alert">{error} <Button onClick={()=>setRetry(v=>v+1)}>重新读取</Button></p>}</>;
}
