import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Select, Switch } from '../../../ui';
import { AI_PROVIDER_NAMES, aiModelsPath, isByokProvider, type AiProvider, type ProviderStatus, type SelectableModel } from '../../../utils/ai-selection';
import { DEFAULT_HOME_PREFERENCES, type HomePreferences } from '../../../utils/home';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsDirty, useSettingsFeedback, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

interface UsageRow {
  source: 'home' | 'orbit'; provider: AiProvider; model: string; requests: number;
  token_reports: number; input_tokens: number; output_tokens: number; cost_reports: number; cost_usd: number;
}

export function HomeAiSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest(), feedback = useSettingsFeedback(), active = useSettingsActive();
  const [saved, setSaved] = useState<HomePreferences>();
  const [enabled, setEnabled] = useState(false), [useContext, setUseContext] = useState(false);
  const [provider, setProvider] = useState<AiProvider>('workbuddy'), [model, setModel] = useState('');
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [models, setModels] = useState<SelectableModel[]>([]), [modelError, setModelError] = useState(false);
  const [usage, setUsage] = useState<UsageRow[]>(), [usageError, setUsageError] = useState(false);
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
    let live = true;
    setUsageError(false);
    void request('/api/orbit/ai-usage', { headers: authHeaders() }).then(async response => {
      if (!response.ok) throw new Error();
      const data: { rows: UsageRow[] } = await response.json();
      if (live) setUsage(data.rows);
    }).catch(() => { if (live) setUsageError(true); });
    return () => { live = false; };
  }, [active, load, request, authHeaders, refresh]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const update = () => { void request('/api/orbit/providers', { headers: authHeaders() }).then(res => res.json()).then(data => {
      if (live && Array.isArray(data.providers)) setProviders(data.providers);
    }).catch(() => {}); };
    update();
    const updated = () => { update(); setRefresh(value => value + 1); };
    window.addEventListener('orbit:provider-update', updated);
    return () => { live = false; window.removeEventListener('orbit:provider-update', updated); };
  }, [active, authHeaders, request]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    setModels([]);
    setModelError(false);
    const path = aiModelsPath(provider);
    void request(path, { headers: authHeaders() }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (live) setModels((data.models || []).flatMap((entry: { id?: string; modelId?: string; name?: string; displayName?: string }) => {
        const id = entry.id || entry.modelId;
        return id ? [{ id, name: entry.name || entry.displayName || id }] : [];
      }));
    }).catch(() => { if (live) setModelError(true); });
    return () => { live = false; };
  }, [active, authHeaders, provider, request, refresh]);

  const value: HomePreferences = { enabled, useContext, selection: model ? { provider, models: { [provider]: model } } : null };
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
    <SettingRow label="首页智能推荐" description="为首页单独选择模型，提炼少量待办。个人偏好和背景仅在授权后提供摘录。">
      <div className="settings-stack">
        <div className="settings-actions">
          <Switch label="开启首页智能推荐" checked={enabled} disabled={!saved || busy} onCheckedChange={setEnabled} />
          <span>{enabled ? '已开启' : '已关闭'}</span>
        </div>
        <div className="settings-actions">
          <Switch label="允许首页模型参考个人偏好" checked={useContext} disabled={!saved || !enabled || busy} onCheckedChange={setUseContext} />
          <span>参考个人偏好与背景</span>
        </div>
        <Select label="首页模型服务" value={provider} disabled={!saved || busy} options={[
          { value: 'workbuddy', label: 'WorkBuddy' }, { value: 'chatgpt', label: 'ChatGPT' },
          ...providers.filter(item => isByokProvider(item.id) && item.connected).map(item => ({ value: item.id, label: item.name || AI_PROVIDER_NAMES[item.id] })),
          ...(isByokProvider(provider) && !providers.some(item => item.id === provider && item.connected) ? [{ value: provider, label: AI_PROVIDER_NAMES[provider], disabled: true }] : []),
        ]} onValueChange={next => { if (next && next !== provider) { setModels([]); setProvider(next as AiProvider); setModel(''); } }} />
        <Select label="首页推荐模型" value={model || null} disabled={!saved || busy || !models.length}
          placeholder={modelError ? '请先连接服务' : '选择具体模型'}
          options={[...(model && !models.some(item => item.id === model) ? [{ value: model, label: model, disabled: true }] : []),
            ...models.map(item => ({ value: item.id, label: item.name }))]}
          onValueChange={next => setModel(next || '')} />
        <div className="settings-actions">
          <Button onClick={() => void save()} loading={busy} disabled={!dirty || (enabled && !model)}>保存首页推荐</Button>
          <Button variant="quiet" onClick={() => setRefresh(value => value + 1)} disabled={busy}>重新读取模型</Button>
        </div>
        {error && <p role="alert">首页设置暂时无法读取，可以重新读取模型和设置。</p>}
      </div>
    </SettingRow>
    <SettingRow label="API 用量与费用" description="按来源与模型汇总本月用量，费用以服务商回执为准。">
      <div className="settings-usage">
        {usageError ? <p role="alert">API 用量暂时无法读取。</p> : usage?.length ? usage.map(row =>
          <article className="settings-usage-card" key={JSON.stringify([row.source, row.provider, row.model])}>
            <header>
              <Badge tone="brand">{row.source === 'home' ? '首页推荐' : 'Orbit 其他调用'}</Badge>
              <Badge>{AI_PROVIDER_NAMES[row.provider] || row.provider}</Badge>
              <Badge>{row.model}</Badge>
            </header>
            <dl>
              <div><dt>调用</dt><dd>{row.requests.toLocaleString('zh-CN')}<small>次</small></dd></div>
              <div><dt>Token</dt><dd>{row.token_reports ? (row.input_tokens + row.output_tokens).toLocaleString('zh-CN') : '未提供'}</dd></div>
              <div><dt>已记录费用</dt><dd>{row.cost_reports ? <><small>USD</small> {row.cost_usd.toFixed(6)}</> : '未提供'}</dd></div>
            </dl>
            {(row.token_reports > 0 || row.cost_reports > 0 && row.cost_reports < row.requests) && <p>
              {row.token_reports > 0 && <>输入 {row.input_tokens.toLocaleString('zh-CN')} · 输出 {row.output_tokens.toLocaleString('zh-CN')}{row.token_reports < row.requests ? '（部分调用）' : ''}</>}
              {row.cost_reports > 0 && row.cost_reports < row.requests && <span>费用来自部分调用</span>}
            </p>}
          </article>) : <p>{usage ? '本月暂无调用记录。' : '正在读取用量…'}</p>}
      </div>
    </SettingRow>
  </>;
}
