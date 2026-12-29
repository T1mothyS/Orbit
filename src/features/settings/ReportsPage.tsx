import { useEffect,useState } from 'react';
import { useSettingsTabs } from './useSettingsTabs';
import { Tabs } from '../../ui';
import { SettingsActivity,useSettingsActive,useSettingsState } from './SettingsState';
import { ContextEditor } from './context/ContextEditor';
import { DailyReportSettings } from './sections/DailyReportSettings';
import { MailSettings } from './sections/MailSettings';
import { ReportEmailSettings } from './sections/ReportEmailSettings';
export function ReportsPage() {
  const active = useSettingsActive(), { authHeaders } = useSettingsState();
  const { value: tab, select } = useSettingsTabs('reports');
  const [visitedFunctional, setVisitedFunctional] = useState(false);
  useEffect(() => { if (tab === 'functional') setVisitedFunctional(true); }, [tab]);
  return <Tabs label="日报设置分类" value={tab} onValueChange={select} keepMounted items={[
    { value: 'personal', label: '个性化', content: <SettingsActivity active={active && tab === 'personal'}><section id="settings-report-personalization" aria-label="日报个性化" tabIndex={-1}><ContextEditor /></section></SettingsActivity> },
    { value: 'functional', label: '接收与邮件', content: (visitedFunctional || tab === 'functional') ? <SettingsActivity active={active && tab === 'functional'}><ReportEmailSettings /><DailyReportSettings authHeaders={authHeaders} /><MailSettings authHeaders={authHeaders} /></SettingsActivity> : null },
  ]} />;
}
