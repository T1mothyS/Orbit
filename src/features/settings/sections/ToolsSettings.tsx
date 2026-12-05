import { ArrowUpRight } from 'lucide-react';
import { IconButton } from '../../../ui';
import { SettingRow,SettingSection } from "../SettingFields";
export function ToolsSettings({ onOpenTools }: {
    onOpenTools?: () => void;
}) {
    return (<SettingSection id="tools" title="挂载工具">
      <SettingRow label="Tools 工具中心" description="打开你挂载的网页工具。" headingAction={<IconButton label="打开 Tools" variant="quiet" onClick={onOpenTools} disabled={!onOpenTools}><ArrowUpRight size={18} aria-hidden="true" /></IconButton>} />
    </SettingSection>);
}
