import { CatalogSelect } from '../SettingsPicker';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AI_PROVIDER_NAMES, aiConnectionPath, aiModelsPath, type SelectableModel } from '../../../utils/ai-selection';
import { Button } from '../../../ui';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsRequest } from '../SettingsState';
import { selectionApi, type ConnectionOption } from '../../../services/ai-selection';

export function CapabilitySettings() {
  const request = useSettingsRequest();
  const active = useSettingsActive();
  const api = useMemo(() => selectionApi(request), [request]);
  const version = useRef(0);
  const [provider, setProvider] = useState<string | null>(null);
  const [connections, setConnections] = useState<ConnectionOption[]>([]);
  const [connectionError, setConnectionError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [models, setModels] = useState<SelectableModel[]>([]);
  const [model, setModel] = useState('');
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState<'images' | 'tools' | null>(null);
  const testing = Boolean(probing);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (!active) return;
    const load = async () => {
      const current = ++version.current;
      setConnections([]);
      setConnectionError(false);
      setStatus('');
      try {
        const options = await api.options();
        if (current === version.current) setConnections(options.filter(item => item.builtin || item.enabled && item.connected));
      } catch {
        if (current === version.current) setConnectionError(true);
      }
    };
    void load();
    window.addEventListener('orbit:provider-update', load);
    return () => { version.current++; window.removeEventListener('orbit:provider-update', load); };
  }, [active, api, refresh]);
  const selected = connections.find(item => item.id === provider);
  useEffect(() => {
    if (!active || !selected) {
      setModels([]);
      setLoading(false);
      setLoadError(false);
      return;
    }
    const path = selected.builtin || selected.legacySlot ? aiModelsPath(selected.providerType) : aiConnectionPath(selected.id) + '/models';
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    void (async () => {
      try {
        const rows = await api.catalog(path, controller.signal);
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
  }, [active, api, attempt, selected]);

  const canProbe = !!selected && !testing && !loading && models.some(item => item.id === model);
  async function probe(capability: 'images' | 'tools') {
    if (!canProbe || !selected) return;
    const current = version.current;
    setProbing(capability);
    setStatus('正在测试…');
    try {
      await api.probe(selected.id, model, capability);
      if (version.current === current) setStatus(capability === 'images' ? '已确认支持图片。' : '已确认支持工具。');
    } catch (error) {
      if (version.current === current) {
        setStatus(error instanceof DOMException && error.name === 'AbortError' ? '' : '测试未通过，可以换个模型再试。');
      }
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
          }} options={connections.map(item => ({ value: item.id, label: item.builtin ? item.name : item.name + ' · ' + AI_PROVIDER_NAMES[item.providerType] }))} />
        <CatalogSelect label="测试模型" disabled={loading || testing || !models.length} value={model || null}
          placeholder={loading ? '正在读取模型…' : provider ? '没有可选模型' : '选择模型'}
          onValueChange={value => { setModel(value || ''); setStatus(''); }}
          options={models.map(item => ({ value: item.id, label: item.name }))} />
      </div>
      <div className="settings-actions">
        <Button variant="secondary" loading={probing === 'images'} disabled={!canProbe} onClick={() => void probe('images')}>测试图片</Button>
        <Button variant="secondary" loading={probing === 'tools'} disabled={!canProbe} onClick={() => void probe('tools')}>测试工具</Button>
        {connectionError && <Button variant="quiet" onClick={() => setRefresh(current => current + 1)}>重试读取服务</Button>}
        {loadError && <Button variant="quiet" onClick={() => setAttempt(current => current + 1)}>重试读取</Button>}
      </div>
      {connectionError && <p className="oui-help" role="alert">暂时无法读取模型服务。</p>}
      {loadError && <p className="oui-help">无法读取模型，请检查这个服务是否已连接。</p>}
      {status && <p className="oui-help" role="status">{status}</p>}
    </div>
  </SettingRow>;
}
