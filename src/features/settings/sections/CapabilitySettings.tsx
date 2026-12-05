import { useEffect, useState } from 'react';
import { AI_PROVIDERS, AI_PROVIDER_NAMES, aiModelsPath, isAiProvider, selectableModels, type AiProvider, type SelectableModel } from '../../../utils/ai-selection';
import { Button, Select } from '../../../ui';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

export function CapabilitySettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest();
  const active = useSettingsActive();
  const [provider, setProvider] = useState<AiProvider | null>(null);
  const [models, setModels] = useState<SelectableModel[]>([]);
  const [model, setModel] = useState('');
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (!active || !provider) return;
    const path = aiModelsPath(provider);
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
  }, [active, attempt, authHeaders, provider, request]);

  async function probe(capability: 'images' | 'tools') {
    setTesting(true);
    setStatus('正在测试…');
    try {
      const response = await request('/api/orbit/providers/probe', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, model, capability }),
        signal: AbortSignal.timeout(65_000),
      });
      if (!response.ok) throw new Error();
      setStatus(capability === 'images' ? '已确认支持图片。' : '已确认支持工具。');
    } catch (error) {
      setStatus(error instanceof DOMException && error.name === 'AbortError' ? '' : '测试未通过，可以换个模型再试。');
    } finally {
      setTesting(false);
    }
  }

  return <SettingRow id="ai-model-capabilities" label="测试模型能力" keywords={['vision', '图片', 'tool calling', 'function calling']}
    description="用少量模型额度测试是否支持图片和工具。">
    <div className="settings-control-group">
      <div className="settings-control-pair">
        <Select label="测试服务" disabled={testing} value={provider} placeholder="选择服务"
          onValueChange={value => {
            if (!isAiProvider(value) || value === provider) return;
            setModels([]);
            setModel('');
            setStatus('');
            setLoading(true);
            setProvider(value);
          }} options={AI_PROVIDERS.map(value => ({ value, label: AI_PROVIDER_NAMES[value] }))} />
        <Select label="测试模型" disabled={loading || testing || !models.length} value={model || null}
          placeholder={loading ? '正在读取模型…' : provider ? '没有可选模型' : '选择模型'}
          onValueChange={value => { setModel(value || ''); setStatus(''); }}
          options={models.map(item => ({ value: item.id, label: item.name }))} />
      </div>
      <div className="settings-actions">
        <Button disabled={loading || testing || !model} onClick={() => void probe('images')}>测试图片</Button>
        <Button disabled={loading || testing || !model} onClick={() => void probe('tools')}>测试工具</Button>
        {loadError && <Button variant="quiet" onClick={() => setAttempt(current => current + 1)}>重试读取</Button>}
      </div>
      {loadError && <p className="oui-help">无法读取模型，请检查这个服务是否已连接。</p>}
      {status && <p className="oui-help" role="status">{status}</p>}
    </div>
  </SettingRow>;
}
