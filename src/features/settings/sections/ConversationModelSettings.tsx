import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAiSelection } from '../../../hooks/useAiSelection';
import { Button, IconButton } from '../../../ui';
import { SettingRow } from '../SettingFields';
import { SettingsPicker } from '../SettingsPicker';
import { useSettingsActive } from '../SettingsState';
import { AiQuickSetup, type SetupProps } from './AiQuickSetup';

export function ConversationModelSettings({ authHeaders, setup, setSetup, eligible }: SetupProps & { eligible?: boolean }) {
  const active = useSettingsActive();
  const ai = useAiSelection(authHeaders, active);
  const [open, setOpen] = useState(false);
  const busy = ai.loading || ai.saving;
  const error = ai.saveError || ai.error;
  const label = [ai.connectionName, ai.models.find(item => item.id === ai.model)?.name || ai.model].filter(Boolean).join(' · ');
  return <>
    {eligible && <AiQuickSetup authHeaders={authHeaders} setup={setup} setSetup={setSetup} ai={ai}/>}
    <SettingRow id="ai-chat-model" label="默认模型" description={error || undefined}
      value={ai.loading ? '读取中…' : label || '未选择'} aria-haspopup="dialog"
      disabled={busy} onPress={() => setOpen(true)}/>
    {open && active && <SettingsPicker title="选择默认模型" placeholder="搜索模型或服务商"
      groups={ai.groups.map(group => ({id: group.id, name: group.name, options: group.connected ? group.models : [],
        message: group.loading ? '正在读取目录…' : group.error || (!group.connected ? '未连接' : !group.models.length ? '暂无模型' : undefined)}))}
      selected={[ai.connectionId || ai.provider, ai.model]} busy={busy} onClose={() => setOpen(false)}
      header={!ai.saveError && <IconButton label="刷新模型目录" variant="quiet" disabled={busy} onClick={() => void ai.retry()}><RefreshCw size={16}/></IconButton>}
      onSelect={async (id, model) => { if (await ai.choose(id, model)) setOpen(false); }}>
      {error && <div role="alert" className="settings-status">{error}
        <Button variant="quiet" disabled={busy} onClick={() => void ai.retry()}>{ai.saveError ? '重试保存' : '重试读取'}</Button>
      </div>}
    </SettingsPicker>}
  </>;
}
