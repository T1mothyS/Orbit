import { CatalogSelect } from '../SettingsPicker';
import {SettingsDetail} from '../SettingsDetail';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, InlineNotice, Switch } from '../../../ui';
import { withAiRoutingWrite } from '../../../utils/ai-routing-write';
import { AI_PROVIDER_NAMES, aiModelsPath, isByokProvider, type AiProvider, type ProviderStatus, type SelectableModel } from '../../../utils/ai-selection';
import { DEFAULT_HOME_PREFERENCES, type HomePreferences } from '../../../utils/home';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsDirty, useSettingsFeedback, useSettingsRequest, useSettingsState } from '../SettingsState';
import { selectionApi, hasUnifiedRouting } from '../../../services/ai-selection';
import { homePreferencesApi } from '../../../services/home-preferences';

export function HomeAiSettings() {
  const request = useSettingsRequest(), feedback = useSettingsFeedback(), active = useSettingsActive();
  const { request: write } = useSettingsState();
  const api = useMemo(() => selectionApi(request), [request]);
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
  const latest = useRef(0);
  const [routing, setRouting] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, retryRouting] = useState(0);
  const load = useCallback(async () => {
    const version = ++latest.current;
    setError(false);
    try {
      const { current } = await homePreferencesApi(request).read();
      if (version === latest.current && !saveLock.current) setSaved(current);
    } catch (error) {
      if (version === latest.current && !(error instanceof DOMException && error.name === 'AbortError')) setError(true);
    }
  }, [request]);
  useEffect(() => {
    // Visited settings sections stay mounted. Re-enter only with a fresh decision.
    if (!active) { setRouting('loading'); return; }
    let revision = 0;
    const updateRouting = async () => {
      const current = ++revision;
      setRouting('loading');
      try {
        const sources = await api.sources();
        if (current !== revision) return;
        const usesRouting = hasUnifiedRouting(sources);
        const choices = usesRouting ? [] : await api.providers();
        if (current !== revision) return;
        request.assertCurrent();
        const value = sources?.routing;
        const target = value?.overrides.home ?? value?.default;
        const connection = sources?.connections.find(item => item.id === value?.default?.connectionId);
        setManualHome(target?.connectionId === 'chatgpt');
        setInherited(value?.default && connection && (connection.builtin || connection.legacySlot)
          ? { provider: connection.providerType, model: value.default.modelId } : undefined);
        setUnified(usesRouting);
        setNeedsChoice(!!value?.unavailable?.includes('home') ||
          (!value?.overrides.home && !!value?.unavailable?.includes('default')));
        setProviders(choices);
        setRouting('ready');
      } catch {
        if (current === revision) setRouting('failed');
      }
    };
    const updated = () => {
      void updateRouting();
      if (!saveLock.current) void load();
      setRefresh(value => value + 1);
    };
    updated();
    window.addEventListener('orbit:provider-update', updated);
    window.addEventListener('orbit:ai-default-update', updated);
    return () => {
      revision++;
      latest.current++;
      window.removeEventListener('orbit:provider-update', updated);
      window.removeEventListener('orbit:ai-default-update', updated);
    };
  }, [active, api, load, request, reload]);
  useEffect(() => {
    if (!active || !enabled || routing !== 'ready' || unified) return;
    let live = true;
    setModels([]);
    setModelError(false);
    void api.catalog(aiModelsPath(provider)).then(rows => {
      if (live) setModels(rows);
    }).catch(() => { if (live) setModelError(true); });
    return () => { live = false; };
  }, [active, api, enabled, provider, refresh, routing, unified]);

  useSettingsDirty('home-ai', enabled && !unified && !busy && !!providerChoice && providerChoice !== (saved?.selection?.provider ?? inherited?.provider ?? 'workbuddy'));
  const save = async (patch: Partial<HomePreferences>) => {
    if (!saved || saveLock.current || (Object.hasOwn(patch, 'selection') && (unified || routing !== 'ready'))) return;
    latest.current++;
    saveLock.current = true;
    setPending({ ...saved, ...patch });
    setSaveError('');
    try {
      const data = await withAiRoutingWrite(async () => {
        // Feature routing can update the stored Home selection independently.
        const editor = homePreferencesApi(write);
        const latest = await editor.read();
        setSaved(latest.current);
        return editor.save(latest, patch);
      });
      write.assertCurrent();
      setSaved(data);
      if (patch.enabled === false) setProviderChoice(undefined);
      feedback.success('首页推荐设置已保存');
      if (patch.selection) window.dispatchEvent(new Event('orbit:provider-update'));
    } catch (error) {
      setSaveError(error instanceof Error && error.name !== 'AbortError' && error.name !== 'TimeoutError'
        ? error.message : '无法确认首页推荐设置的保存结果，请刷新后核对。');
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
        <SettingsDetail label="首页推荐模型" value={routing === 'failed' ? '读取失败' : routing === 'loading' ? '读取中…'
          : needsChoice ? '请重新选择' : unified ? '按功能路由' : model || '未选择'}>
        {routing === 'failed' && <Button variant="quiet" onClick={() => retryRouting(n => n + 1)}>重试读取首页模型路由</Button>}
        {routing === 'ready' && <>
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
        </>}
        </SettingsDetail></>}
        {saveError && <InlineNotice tone="danger" title={saveError} />}
        {error && <div className="settings-status" role="alert"><span>暂时无法读取首页设置。</span><div><Button variant="quiet" onClick={() => void load()}>重试读取设置</Button></div></div>}

  </>;
}
