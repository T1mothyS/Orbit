import { CatalogSelect } from '../SettingsPicker';
import { useEffect, useState } from 'react';
import { AI_PROVIDER_NAMES, aiConnectionPath, aiModelsPath, selectableModels, type AiConnection, type SelectableModel } from '../../../utils/ai-selection';
import { Button } from '../../../ui';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

export function CapabilitySettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest();
  const active = useSettingsActive();
  const [provider, setProvider] = useState<string | null>(null);
  const [connections, setConnections] = useState<AiConnection[]>([]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const load = async () => {
      try {
        const response = await request('/api/orbit/ai-connections', { headers: authHeaders() });
        if (!response.ok) return;
        const result = await response.json();
        if (live) setConnections(result.connections);
      } catch { /* The next connection update retries the list. */ }
    };
    void load();
    window.addEventListener('orbit:provider-update', load);
    return () => { live = false; window.removeEventListener('orbit:provider-update', load); };
  }, [active, authHeaders, request]);
  const [models, setModels] = useState<SelectableModel[]>([]);
  const [model, setModel] = useState('');
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState<'images' | 'tools' | null>(null);
  const testing = Boolean(probing);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [status, setStatus] = useState('');

  const selected = connections.find(item => (item.legacySlot || item.id) === provider);
  useEffect(() => {
    if (!active || !selected) return;
    const path = selected.builtin || selected.legacySlot ? aiModelsPath(selected.providerType) : aiConnectionPath(selected.id) + '/models';
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    void (async () => {
      try {
        const response = await request(path, { headers: authHeaders(), signal: controller.signal });
        if (!response.ok) throw new Error();
        const rows = selectableModels((await response.json()).models);
        if (controller.signal.aborted) return;
        setModels(rows);
        setModel(current => rows.some(item => item.id === current) ? current : rows[0]?.id || '');
      } catch {
        if (!controller.signal.aborted) {
          setLoadError(true);
          setModels([]);
          setModel('');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [active, attempt, authHeaders, selected?.id, selected?.enabled, request]);

  async function probe(capability: 'images' | 'tools') {
    setProbing(capability);
    setStatus('正在测试…');
    try {
      const response = await request('/api/orbit/providers/probe', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId: selected?.id, model, capability }),
        signal: AbortSignal.timeout(65_000),
      });
      if (!response.ok) throw new Error();
      setStatus(capability === 'images' ? '已确认支持图片。' : '已确认支持工具。');
    } catch (error) {
      setStatus(error instanceof DOMException && error.name === 'AbortError' ? '' : '测试未通过，可以换个模型再试。');
    } finally {
      setProbing(null);
    }
  }

  return <SettingRow id="ai-model-capabilities" label="测试模型能力" keywords={['vision', '图片', 'tool calling', 'function calling']}
    description="用少量模型额度测试是否支持图片和工具。">
    <div className="settings-control-group">
      <div className="settings-control-pair">
        <CatalogSelect label="测试服务" disabled={testing} value={provider} placeholder="选择服务"
          onValueChange={value => {
            if (!value || value === provider) return;
            setModels([]);
            setModel('');
            setStatus('');
            setLoading(true);
            setProvider(value);
          }} options={connections.filter(item => item.builtin || item.enabled && item.connected).map(item => ({ value: item.legacySlot || item.id, label: item.builtin ? item.name : item.name + ' · ' + AI_PROVIDER_NAMES[item.providerType] }))} />
        <CatalogSelect label="测试模型" disabled={loading || testing || !models.length} value={model || null}
          placeholder={loading ? '正在读取模型…' : provider ? '没有可选模型' : '选择模型'}
          onValueChange={value => { setModel(value || ''); setStatus(''); }}
          options={models.map(item => ({ value: item.id, label: item.name }))} />
      </div>
      <div className="settings-actions">
        <Button variant="secondary" loading={probing === 'images'} disabled={loading || testing || !model} onClick={() => void probe('images')}>测试图片</Button>
        <Button variant="secondary" loading={probing === 'tools'} disabled={loading || testing || !model} onClick={() => void probe('tools')}>测试工具</Button>
        {loadError && <Button variant="quiet" onClick={() => setAttempt(current => current + 1)}>重试读取</Button>}
      </div>
      {loadError && <p className="oui-help">无法读取模型，请检查这个服务是否已连接。</p>}
      {status && <p className="oui-help" role="status">{status}</p>}
    </div>
  </SettingRow>;
}
