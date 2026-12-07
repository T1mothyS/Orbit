import { useCallback, useEffect, useState } from 'react';
import { Button, Select } from '../../../ui';
import { AI_PROVIDER_NAMES, AI_ROUTABLE_FEATURES, aiConnectionPath, selectableModels,
  type AiConnection, type AiRoutableFeature, type AiRouting, type SelectableModel } from '../../../utils/ai-selection';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsDirty, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

const featureLabels: Record<AiRoutableFeature, string> = {
  home: '首页推荐', ai_import: 'AI 导入', email_import: '邮件导入', prompt_optimize: '记事优化',
  experience: '经历复盘', weekly_insights: '个人周报洞察', proactive: '主动提醒',
};

export function AiRoutingSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest(), active = useSettingsActive();
  const [routing, setRouting] = useState<AiRouting>();
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [feature, setFeature] = useState<AiRoutableFeature>('home');
  const [connectionId, setConnectionId] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<SelectableModel[]>([]);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const target = routing?.overrides[feature];
  const dirty = !!routing && (connectionId !== (target?.connectionId || '') || model !== (target?.modelId || ''));
  useSettingsDirty('ai-routing', opened && dirty);

  const api = useCallback(async (path: string, body?: AiRouting) => {
    const res = await request(path, { method: body ? 'PUT' : 'GET',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '模型路由暂时不可用');
    return data;
  }, [request, authHeaders]);
  const load = useCallback(async () => {
    try {
      const [value, data] = await Promise.all([api('/api/orbit/ai-routing'), api('/api/orbit/ai-connections')]);
      setRouting(value);
      setConnections(data.connections);
    } catch (cause) { if ((cause as Error).name !== 'AbortError') setError((cause as Error).message); }
  }, [api]);
  useEffect(() => {
    if (!active || !opened) return;
    void load();
    window.addEventListener('orbit:provider-update', load);
    return () => window.removeEventListener('orbit:provider-update', load);
  }, [active, opened, load]);
  useEffect(() => {
    setConnectionId(target?.connectionId || '');
    setModel(target?.modelId || '');
  }, [feature, target?.connectionId, target?.modelId]);
  useEffect(() => {
    setModels([]);
    if (!active || !opened || !connectionId) return;
    let live = true;
    void api(aiConnectionPath(connectionId) + '/models').then(data => {
      if (live) setModels(selectableModels(data.models));
    }).catch(cause => { if (live && cause.name !== 'AbortError') setError(cause.message); });
    return () => { live = false; };
  }, [active, opened, connectionId, api]);
  const save = async () => {
    setBusy(true); setError(''); setStatus('');
    try {
      const current = await api('/api/orbit/ai-routing');
      const overrides = { ...current.overrides };
      if (connectionId) overrides[feature] = { connectionId, modelId: model };
      else delete overrides[feature];
      const value = await api('/api/orbit/ai-routing', { default: current.default, overrides });
      setRouting(value); setStatus(featureLabels[feature] + '的模型路由已保存。');
      window.dispatchEvent(new Event('orbit:provider-update'));
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  const available = connections.filter(item => item.connected && item.enabled);
  const stale = connections.find(item => item.id === connectionId && !available.includes(item));
  return <SettingRow id="ai-feature-routing" label="按功能选择模型" description="单独选择的功能使用指定连接，其余功能跟随全局默认。">
    <div className="settings-stack">
      <Button variant="secondary" aria-expanded={opened} onClick={() => { setOpened(!opened); setError(''); }}>功能模型路由</Button>
      {opened && <>
        {!routing && !error && <p role="status">正在读取功能路由…</p>}
        <Select label="AI 功能" value={feature} disabled={busy} options={AI_ROUTABLE_FEATURES.map(item => ({
          value: item, label: featureLabels[item] + (routing?.overrides[item] ? ' · 已单独指定' : ''),
        }))} onValueChange={value => {
          const selected = AI_ROUTABLE_FEATURES.find(item => item === value);
          if (selected) { setFeature(selected); setStatus(''); setError(''); }
        }}/>
        <div className="settings-control-pair">
          <Select label="功能使用的连接" value={connectionId || 'default'} disabled={busy || !routing} options={[
            { value: 'default', label: '跟随全局默认' },
            ...available.map(item => ({ value: item.id, label: item.builtin ? item.name : item.name + ' · ' + AI_PROVIDER_NAMES[item.providerType] })),
            ...(stale ? [{ value: stale.id, label: stale.name + ' · 已停用或未连接', disabled: true }] : []),
          ]} onValueChange={value => { setConnectionId(value === 'default' ? '' : value || ''); setModel(''); setError(''); }}/>
          {connectionId && <Select label="功能指定模型" value={model || null} disabled={busy || !models.length} placeholder="选择模型"
            options={[...(model && !models.some(item => item.id === model) ? [{ value: model, label: model, disabled: true }] : []),
              ...models.map(item => ({ value: item.id, label: item.name }))]}
            onValueChange={value => setModel(value || '')}/>}
        </div>
        <div className="settings-actions"><Button disabled={!dirty || !!connectionId && !models.some(item => item.id === model)}
          loading={busy} onClick={() => void save()}>保存功能路由</Button></div>
        {status && <p role="status" className="oui-help">{status}</p>}
        {error && <p role="alert" className="oui-help">{error} <Button variant="quiet" onClick={() => void load()}>重试读取</Button></p>}
      </>}
    </div>
  </SettingRow>;
}
