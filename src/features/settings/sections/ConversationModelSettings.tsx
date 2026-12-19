import {SettingsDetail} from '../SettingsDetail';
import { AiProviderSelect } from '../../../components/AiProviderSelect';
import { useAiSelection } from '../../../hooks/useAiSelection';
import { Button, Select } from '../../../ui';
import { SettingRow } from '../SettingFields';
import { useSettingsActive } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

export function ConversationModelSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const active = useSettingsActive();
  const ai = useAiSelection(authHeaders, active);
  const busy = ai.loading || ai.saving;
  const error = ai.error || ai.saveError;
  return <SettingsDetail label="默认模型" description={error || undefined} value={ai.loading ? '读取中…' : ai.connectionName || ai.models.find(item => item.id === ai.model)?.name || ai.model || '未选择'}>
<SettingRow id="ai-chat-model" label="全局默认连接与模型" description="未单独指定模型的 AI 功能使用此选择。">
    <div className="settings-control-group">
      <div className="settings-control-pair">
        <AiProviderSelect selectOnly label="对话模型服务" provider={ai.provider} providers={ai.providers} connections={ai.connections} connectionId={ai.connectionId} onConnectionChange={id => void ai.chooseConnection(id)} disabled={busy}
          onChange={provider => void ai.chooseProvider(provider)} />
        <Select label="对话使用的模型" value={ai.model || null} placeholder="选择模型" disabled={busy || !ai.models.length}
          onValueChange={model => { if (model) void ai.chooseModel(model); }} options={[
            ...(ai.model && !ai.models.some(model => model.id === ai.model) ? [{ value: ai.model, label: ai.model, disabled: true }] : []),
            ...ai.models.map(model => ({ value: model.id, label: model.name })),
          ]} />
      </div>
      {busy && <p className="oui-help" role="status">{ai.loading ? '正在读取模型…' : '正在保存选择…'}</p>}
      {ai.connected === false && !busy ? <p className="oui-help">连接服务后即可选模型。</p> : error && <div className="settings-status" role="alert">
        <span>{error}</span><div><Button variant="quiet" disabled={busy} onClick={() => void ai.retry()}>{ai.saveError ? '重试保存' : '重试读取'}</Button></div>
      </div>}
    </div>
  </SettingRow>
</SettingsDetail>;
}
