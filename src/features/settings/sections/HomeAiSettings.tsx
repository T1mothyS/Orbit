import { CatalogSelect } from '../SettingsPicker';
import {SettingsDetail} from '../SettingsDetail';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, InlineNotice, Switch } from '../../../ui';
import { withAiRoutingWrite } from '../../../utils/ai-routing-write';
import { AI_PROVIDER_NAMES, aiModelsPath, isByokProvider, selectableModels, type AiProvider, type AiConnection, type ProviderStatus, type SelectableModel } from '../../../utils/ai-selection';
import { DEFAULT_HOME_PREFERENCES, type HomePreferences } from '../../../utils/home';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsDirty, useSettingsFeedback, useSettingsRequest, useSettingsState } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

export function HomeAiSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest(), feedback = useSettingsFeedback(), active = useSettingsActive();
  const { request: write } = useSettingsState();
  const [saved, setSaved] = useState<HomePreferences>();
  const [pending, setPending] = useState<HomePreferences>();
  const [providerChoice, setProviderChoice] = useState<AiProvider>();
  const value = pending ?? saved ?? DEFAULT_HOME_PREFERENCES;
  const { enabled, useContext, selection } = value;
  const [inherited, setInherited] = useState<{ provider: AiProvider; model: string }>();
  const [manualHome, setManualHome] = useState(false);
  const provider = providerChoice ?? selection?.provider ?? inherited?.provider ?? 'workbuddy';
  const model = selection?.models[provider] ?? (!selection && inherited?.provider === provider ? inherited.model : '');
  const [unified, setUnified] = useState(false);
  const [needsChoice, setNeedsChoice] = useState(false);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [models, setModels] = useState<SelectableModel[]>([]), [modelError, setModelError] = useState(false);
  const [error, setError] = useState(false), [saveError, setSaveError] = useState('');
  const saveLock = useRef(false);
  const busy = !!pending;
  const [refresh, setRefresh] = useState(0);
  const load = useCallback(async () => {
    setError(false);
    try {
      const response = await request('/api/home/preferences', { headers: authHeaders() });
      if (!response.ok) throw new Error();
      const value: HomePreferences = await response.json();
      if (!saveLock.current) setSaved(value);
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
    let revision = 0;
    const updateRouting = () => {
      const current = ++revision;
      void Promise.all([request('/api/orbit/ai-routing', { headers: authHeaders() }),
        request('/api/orbit/ai-connections', { headers: authHeaders() })])
        .then(async ([routing, connections]) => {
          if (!routing.ok || !connections.ok) return;
          const [value, list] = await Promise.all([routing.json(), connections.json()]);
          if (!live || current !== revision) return;
          const target = value.overrides?.home ?? value.default;
          setManualHome(target?.connectionId === 'chatgpt');
          const connection: AiConnection | undefined = list.connections.find((item: AiConnection) => item.id === value.default?.connectionId);
          setInherited(connection && (connection.builtin || connection.legacySlot)
            ? { provider: connection.providerType, model: value.default.modelId } : undefined);
          setUnified(!!value.configured || list.connections.some((item: AiConnection) => !item.builtin && !item.legacySlot));
          setNeedsChoice(!!value.unavailable?.includes('home') ||
            (!value.overrides?.home && !!value.unavailable?.includes('default')));
        }).catch(() => {});
    };
    update(); updateRouting();
    const updated = () => { update(); updateRouting(); if (!saveLock.current) void load(); setRefresh(value => value + 1); };
    window.addEventListener('orbit:provider-update', updated);
    window.addEventListener('orbit:ai-default-update', updated);
    return () => {
      live = false;
      window.removeEventListener('orbit:provider-update', updated);
      window.removeEventListener('orbit:ai-default-update', updated);
    };
  }, [active, authHeaders, load, request]);
  useEffect(() => {
    if (!active || !enabled || unified) return;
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
  }, [active, authHeaders, enabled, provider, request, refresh, unified]);

  useSettingsDirty('home-ai', enabled && !unified && !busy && !!providerChoice && providerChoice !== (saved?.selection?.provider ?? inherited?.provider ?? 'workbuddy'));
  const save = async (patch: Partial<HomePreferences>) => {
    if (!saved || saveLock.current) return;
    saveLock.current = true;
    setPending({ ...saved, ...patch });
    setSaveError('');
    try {
      const data: HomePreferences = await withAiRoutingWrite(async () => {
        // Feature routing can update the stored Home selection independently.
        const latest = await write('/api/home/preferences', { headers: authHeaders() });
        if (!latest.ok) throw new Error('暂时无法读取首页设置。');
        const current: HomePreferences = await latest.json();
        setSaved(current);
        const next = { ...current, ...patch, expectedRevision: latest.headers.get('X-Orbit-Home-Revision') ?? undefined };
        if (patch.selection) next.selection = { ...patch.selection, models: { ...current.selection?.models, ...patch.selection.models } };
        const response = await write('/api/home/preferences', {
          method: 'PUT', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(next),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '首页推荐设置保存失败');
        return result;
      });
      setSaved(data);
      if (patch.enabled === false) setProviderChoice(undefined);
      feedback.success('首页推荐设置已保存');
      if (patch.selection) window.dispatchEvent(new Event('orbit:provider-update'));
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '首页推荐设置保存失败');
    } finally {
      if (patch.selection) setProviderChoice(undefined);
      setPending(undefined);
      saveLock.current = false;
    }
  };

  return <>
    <SettingRow compact label="首页智能推荐">
      <Switch label="开启首页智能推荐" checked={enabled} disabled={!saved || busy} onCheckedChange={next => void save({ enabled: next })}/>
    </SettingRow>
        {enabled && <>
        <SettingRow compact label="参考个人偏好与背景">
          <Switch label="允许首页模型参考个人偏好" checked={useContext} disabled={!saved || busy} onCheckedChange={next => void save({ useContext: next })}/>
        </SettingRow>
        <SettingsDetail label="首页推荐模型" value={needsChoice ? '请重新选择' : unified ? '按功能路由' : model || '未选择'}>
        {unified ? <p className="oui-help">{needsChoice
          ? '原模型不可用，请在「按功能选择模型」中为首页重新选择。'
          : '首页使用全局默认模型，也可以在「功能模型路由」中单独指定。'}</p> : <div className="settings-control-pair settings-home-models"><CatalogSelect label="首页模型服务" value={provider} disabled={!saved || busy} options={[
          { value: 'workbuddy', label: 'WorkBuddy' }, { value: 'chatgpt', label: 'ChatGPT' },
          ...providers.filter(item => isByokProvider(item.id) && item.connected).map(item => ({ value: item.id, label: item.name || AI_PROVIDER_NAMES[item.id] })),
          ...(isByokProvider(provider) && !providers.some(item => item.id === provider && item.connected) ? [{ value: provider, label: AI_PROVIDER_NAMES[provider], disabled: true }] : []),
        ]} onValueChange={next => { if (next && next !== provider) { setModels([]); setModelError(false); setProviderChoice(next as AiProvider); } }} />
        <CatalogSelect label="首页推荐模型" value={model || null} disabled={!saved || busy || !models.length}
          placeholder={modelError ? '请先连接服务' : '选择具体模型'}
          options={[...(model && !models.some(item => item.id === model) ? [{ value: model, label: model, disabled: true }] : []),
            ...models.map(item => ({ value: item.id, label: item.name }))]}
          onValueChange={next => { if (next && (next !== model || provider !== saved?.selection?.provider) && models.some(item => item.id === next))
            void save({ selection: { provider, models: { [provider]: next } } }); }} /></div>}
        {!needsChoice && (unified ? manualHome : provider === 'chatgpt') && <p className="oui-help">首页默认按规则推荐，仅在手动刷新时使用 ChatGPT。</p>}
        {modelError && !unified && <Button variant="quiet" onClick={() => setRefresh(value => value + 1)} disabled={busy}>重试读取模型</Button>}
        </SettingsDetail></>}
        {saveError && <InlineNotice tone="danger" title={saveError} />}
        {error && <div className="settings-status" role="alert"><span>暂时无法读取首页设置。</span><div><Button variant="quiet" onClick={() => void load()}>重试读取设置</Button></div></div>}

  </>;
}
