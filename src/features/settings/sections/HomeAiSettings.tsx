import { useCallback, useEffect, useState } from 'react';
import { Button, Select, Switch } from '../../../ui';
import { AI_PROVIDER_NAMES, aiModelsPath, isByokProvider, selectableModels, type AiProvider, type AiConnection, type ProviderStatus, type SelectableModel } from '../../../utils/ai-selection';
import { DEFAULT_HOME_PREFERENCES, type HomePreferences } from '../../../utils/home';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsDirty, useSettingsFeedback, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

export function HomeAiSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest(), feedback = useSettingsFeedback(), active = useSettingsActive();
  const [saved, setSaved] = useState<HomePreferences>();
  const [enabled, setEnabled] = useState(false), [useContext, setUseContext] = useState(false);
  const [provider, setProvider] = useState<AiProvider>('workbuddy'), [model, setModel] = useState('');
  const [unified, setUnified] = useState(false);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [models, setModels] = useState<SelectableModel[]>([]), [modelError, setModelError] = useState(false);
  const [error, setError] = useState(false), [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const load = useCallback(async () => {
    setError(false);
    try {
      const response = await request('/api/home/preferences', { headers: authHeaders() });
      if (!response.ok) throw new Error();
      const value: HomePreferences = await response.json();
      setSaved(value);
      setEnabled(value.enabled);
      setUseContext(value.useContext);
      setProvider(value.selection?.provider || 'workbuddy');
      setModel(value.selection?.models[value.selection.provider] || '');
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setError(true);
    }
  }, [request, authHeaders]);
  useEffect(() => {
    if (!active) return;
    if (!saved) void load();
  }, [active, load, saved]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const update = () => { void request('/api/orbit/providers', { headers: authHeaders() }).then(res => res.json()).then(data => {
      if (live && Array.isArray(data.providers)) setProviders(data.providers);
    }).catch(() => {}); };
    const updateRouting = () => {
      void Promise.all([request('/api/orbit/ai-routing', { headers: authHeaders() }),
        request('/api/orbit/ai-connections', { headers: authHeaders() })])
        .then(async ([routing, connections]) => {
          if (!routing.ok || !connections.ok) return;
          const [value, list] = await Promise.all([routing.json(), connections.json()]);
          if (live) setUnified(!!value.configured || list.connections.some((item: AiConnection) => !item.builtin && !item.legacySlot));
        }).catch(() => {});
    };
    update(); updateRouting();
    const updated = () => { update(); updateRouting(); setRefresh(value => value + 1); };
    window.addEventListener('orbit:provider-update', updated);
    return () => { live = false; window.removeEventListener('orbit:provider-update', updated); };
  }, [active, authHeaders, request]);
  useEffect(() => {
    if (!active || unified) return;
    let live = true;
    setModels([]);
    setModelError(false);
    const path = aiModelsPath(provider);
    void request(path, { headers: authHeaders() }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (live) setModels(selectableModels(data.models));
    }).catch(() => { if (live) setModelError(true); });
    return () => { live = false; };
  }, [active, authHeaders, provider, request, refresh, unified]);

  const value: HomePreferences = { enabled, useContext, selection: unified ? saved?.selection || null : model ? { provider, models: { [provider]: model } } : null };
  const dirty = !!saved && JSON.stringify(value) !== JSON.stringify(saved ?? DEFAULT_HOME_PREFERENCES);
  useSettingsDirty('home-ai', dirty);
  const save = async () => {
    setBusy(true);
    try {
      const response = await request('/api/home/preferences', {
        method: 'PUT', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(value),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '首页推荐设置保存失败');
      setSaved(data);
      feedback.success('首页推荐设置已保存');
    } catch (error) {
      feedback.error(error instanceof Error ? error.message : '首页推荐设置保存失败');
    } finally { setBusy(false); }
  };

  return <>
    <SettingRow label="首页智能推荐" description="选一个模型，帮你提炼首页最值得关注的事项。">
      <div className="settings-control-group">
        <div className="settings-actions">
          <Switch label="开启首页智能推荐" checked={enabled} disabled={!saved || busy} onCheckedChange={setEnabled} />
          <span>{enabled ? '已开启' : '已关闭'}</span>
        </div>
        <div className="settings-actions">
          <Switch label="允许首页模型参考个人偏好" checked={useContext} disabled={!saved || !enabled || busy} onCheckedChange={setUseContext} />
          <span>参考个人偏好与背景</span>
        </div>
        {unified ? <p className="oui-help">首页使用全局默认模型，也可以在「功能模型路由」中单独指定。</p> : <div className="settings-control-pair"><Select label="首页模型服务" value={provider} disabled={!saved || busy} options={[
          { value: 'workbuddy', label: 'WorkBuddy' }, { value: 'chatgpt', label: 'ChatGPT' },
          ...providers.filter(item => isByokProvider(item.id) && item.connected).map(item => ({ value: item.id, label: item.name || AI_PROVIDER_NAMES[item.id] })),
          ...(isByokProvider(provider) && !providers.some(item => item.id === provider && item.connected) ? [{ value: provider, label: AI_PROVIDER_NAMES[provider], disabled: true }] : []),
        ]} onValueChange={next => { if (next && next !== provider) { setModels([]); setProvider(next as AiProvider); setModel(''); } }} />
        <Select label="首页推荐模型" value={model || null} disabled={!saved || busy || !models.length}
          placeholder={modelError ? '请先连接服务' : '选择具体模型'}
          options={[...(model && !models.some(item => item.id === model) ? [{ value: model, label: model, disabled: true }] : []),
            ...models.map(item => ({ value: item.id, label: item.name }))]}
          onValueChange={next => setModel(next || '')} /></div>}
        <div className="settings-actions">
          <Button onClick={() => void save()} loading={busy} disabled={!dirty || (enabled && !model && !unified)}>保存首页推荐</Button>
          {modelError && !unified && <Button variant="quiet" onClick={() => setRefresh(value => value + 1)} disabled={busy}>重试读取模型</Button>}
        </div>
        {error && <div className="settings-status" role="alert"><span>暂时无法读取首页设置。</span><div><Button variant="quiet" onClick={() => void load()}>重试读取设置</Button></div></div>}
      </div>
    </SettingRow>
  </>;
}
