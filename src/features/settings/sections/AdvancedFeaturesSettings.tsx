import { ArrowUpRight } from 'lucide-react';
import { IconLink } from '../../../ui';
import { SettingRow, SettingSection } from '../SettingFields';

export function AdvancedFeaturesSettings() {
  return <SettingSection id="advanced-features" title="扩展功能">
    <SettingRow id="advanced-mail-import" label="邮箱导入" description="从邮件提取事务，核对后导入。" headingAction={<IconLink to="/import" state={{ importReturnTo: '/settings/advanced' }} label="打开邮箱导入"><ArrowUpRight size={18} aria-hidden="true" /></IconLink>} />
    <SettingRow id="advanced-experience" label="记录经历" description="整理个人经历，确认后保存。" headingAction={<IconLink to="/library/experience" label="打开记录经历"><ArrowUpRight size={18} aria-hidden="true" /></IconLink>} />
    <SettingRow id="advanced-research" label="研究与观点" description="管理研究记录与已确认观点。" headingAction={<IconLink to="/research" label="打开研究与观点"><ArrowUpRight size={18} aria-hidden="true" /></IconLink>} />
  </SettingSection>;
}
