import { useCallback, useEffect, useRef, useState } from 'react';
import { AI_PROVIDER_NAMES, aiConnectionPath, aiModelsPath, initialModel, selectableModels, type AiConnection, type AiRouting, type AiProvider, type AiSelection, type ProviderStatus, type SelectableModel } from '../utils/ai-selection';

function useLegacyAiSelection(authHeaders: () => Record<string, string>, authenticated: boolean) {
  const [selection, setSelection] = useState<AiSelection>({ provider: 'workbuddy', models: {} });
  const current = useRef(selection);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [models, setModels] = useState<SelectableModel[]>([]);
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false);
  const [error, setError] = useState(''), [saveError, setSaveError] = useState('');
  const revision = useRef(0), writing = useRef(false);
  const pendingWrite = useRef<Promise<unknown> | null>(null);
  const api = useCallback(async (path: string, body?: unknown) => {
    const response = await fetch(path, { method: body === undefined ? 'GET' : 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error || '模型设置暂时不可用');
    return data;
  }, [authHeaders]);
  const update = (value: AiSelection) => { current.current = value; setSelection(value); };
  const persist = useCallback(async (value: AiSelection, epoch: number) => {
    writing.current = true; setSaving(true); setSaveError('');
    const operation = api('/api/orbit/preferences', { aiSelection: value });
    pendingWrite.current = operation;
    try { await operation; }
    catch { if (epoch === revision.current) setSaveError('模型偏好未保存，本次选择仍可使用。请重试保存。'); }
    finally { if (pendingWrite.current === operation) pendingWrite.current = null; if (epoch === revision.current) { writing.current = false; setSaving(false); } }
  }, [api]);
  const loadCatalog = useCallback(async (value: AiSelection, statuses: ProviderStatus[], epoch: number, saveChoice = false) => {
    setModels([]); setError(''); setSaveError('');
    if (!statuses.find(item => item.id === value.provider)?.connected) { setError(`${AI_PROVIDER_NAMES[value.provider]} 尚未连接，请在设置中连接后重试。`); return; }
    const data = await api(aiModelsPath(value.provider));
    const defaultModel = value.provider === 'workbuddy' && !value.models.workbuddy ? (await api('/api/schedule-model')).model : typeof data.defaultModel === 'string' && data.defaultModel ? data.defaultModel : undefined;
    if (epoch !== revision.current) return;
    const catalog = selectableModels(data.models);
    setModels(catalog);
    const id = initialModel(value.provider, catalog, value.models[value.provider], defaultModel);
    const next = { ...value, models: { ...value.models, ...(id ? { [value.provider]: id } : {}) } };
    update(next);
    if (!catalog.length) { setError('当前账号暂未提供可用模型，请重试。'); return; }
    if (id && !catalog.some(model => model.id === id)) { setError('上次使用的模型目前不可用，请选择可用模型。'); return; }
    if (!id) { setError('当前目录没有 Luna，请在模型设置中选择具体模型。'); return; }
    if (saveChoice || id !== value.models[value.provider]) await persist(next, epoch);
  }, [api, persist]);
  const initialize = useCallback(async () => {
    const epoch = ++revision.current;
    setLoading(true); setError(''); setSaveError(''); setModels([]);
    try {
      // A connection update must read preferences after an in-flight explicit choice has settled.
      await pendingWrite.current?.catch(() => undefined);
      if (epoch !== revision.current) return;
      writing.current = false; setSaving(false);
      const [preferences, status] = await Promise.all([api('/api/orbit/preferences'), api('/api/orbit/providers')]);
      if (epoch !== revision.current) return;
      const statuses: ProviderStatus[] = status.providers || []; setProviders(statuses);
      const value: AiSelection = preferences.aiSelection || { provider: statuses.some(item => item.id === 'chatgpt' && item.connected) ? 'chatgpt' : statuses.find(item => item.connected)?.id || 'workbuddy', models: {} };
      update(value); await loadCatalog(value, statuses, epoch);
    } catch (cause) { if (epoch === revision.current) setError(cause instanceof Error && cause.name === 'TimeoutError' ? '模型目录读取超时，请重试。' : cause instanceof Error ? cause.message : '模型目录读取失败'); }
    finally { if (epoch === revision.current) setLoading(false); }
  }, [api, loadCatalog]);
  useEffect(() => {
    if (!authenticated) return;
    void initialize(); window.addEventListener('orbit:provider-update', initialize);
    return () => { revision.current++; window.removeEventListener('orbit:provider-update', initialize); };
  }, [authenticated, initialize]);
  const chooseProvider = async (provider: AiProvider) => {
    if (loading || writing.current || provider === current.current.provider) return;
    const epoch = ++revision.current, next = { ...current.current, provider };
    update(next); setLoading(true);
    try { await loadCatalog(next, providers, epoch, true); }
    catch (cause) { if (epoch === revision.current) setError(cause instanceof Error ? cause.message : '模型目录读取失败'); }
    finally { if (epoch === revision.current) setLoading(false); }
  };
  const chooseModel = async (model: string) => {
    if (loading || writing.current || !models.some(item => item.id === model)) return;
    const next = { ...current.current, models: { ...current.current.models, [current.current.provider]: model } };
    update(next); setError(''); await persist(next, revision.current);
  };
  const retry = async () => {
    if (loading || writing.current) return;
    if (saveError) { await persist(current.current, revision.current); return; }
    const epoch = ++revision.current; setLoading(true);
    try { const status = await api('/api/orbit/providers'); if (epoch !== revision.current) return; setProviders(status.providers); await loadCatalog(current.current, status.providers, epoch); }
    catch (cause) { if (epoch === revision.current) setError(cause instanceof Error ? cause.message : '读取失败，请重试'); }
    finally { if (epoch === revision.current) setLoading(false); }
  };
  const model = selection.models[selection.provider] || '';
  const connected = providers.find(item => item.id === selection.provider)?.connected;
  const ready = !loading && !saving && !error && providers.some(item => item.id === selection.provider && item.connected) && models.some(item => item.id === model);
  return { provider: selection.provider, providers, model, models, connected, loading, saving, error, saveError, ready, chooseProvider, chooseModel, retry };
}


export function useAiSelection(authHeaders: () => Record<string, string>, authenticated: boolean) {
  const [modern, setModern] = useState(false);
  const legacy = useLegacyAiSelection(authHeaders, authenticated && !modern);
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [connectionId, setConnectionId] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<SelectableModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const task = useRef(0);
  const pendingChoice = useRef<Promise<boolean> | null>(null);
  const remembered = useRef<Record<string, string>>({});
  const api = useCallback(async (path: string, body?: AiRouting) => {
    const response = await fetch(path, {
      method: body ? 'PUT' : 'GET', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20_000), ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || 'AI 模型暂时不可用');
    return value;
  }, [authHeaders]);

  const catalog = useCallback(async (item: AiConnection, rawModel: string, epoch: number) => {
    if (!item.enabled || !item.connected) throw new Error('当前模型连接已停用或未连接，请选择其他连接。');
    const data = await api(aiConnectionPath(item.id) + '/models');
    const list = selectableModels(data.models);
    const next = initialModel(item.providerType, list, rawModel, data.defaultModel || item.defaultModel);
    if (task.current !== epoch) return '';
    setModels(list);
    setModel(next);
    if (!list.length) setError('当前连接没有模型。请在设置中刷新目录或填写模型 ID。');
    else if (!next || !list.some(entry => entry.id === next)) setError('当前模型不可用，请重新选择。');
    return list.some(entry => entry.id === next) ? next : '';
  }, [api]);

  const load = useCallback(async () => {
    if (pendingChoice.current) {
      // Read the default only after the user's in-flight model choice has settled.
      const choosingEpoch = task.current;
      const saved = await pendingChoice.current;
      if (!saved || task.current !== choosingEpoch) return;
    }
    const epoch = ++task.current;
    try {
      const [available, routing] = await Promise.all([api('/api/orbit/ai-connections'), api('/api/orbit/ai-routing')]);
      if (task.current !== epoch) return;
      const list: AiConnection[] = available.connections;
      const enabled = list.filter(item => item.enabled && item.connected);
      const useConnections = !!routing.configured || list.some(item => !item.builtin && !item.legacySlot);
      setConnections(enabled);
      setModern(useConnections);
      if (!useConnections) return;
      setLoading(true); setModels([]); setModel(''); setError(''); setSaveError('');
      const preferred = list.find(item => item.id === routing.default?.connectionId);
      const selected = preferred;
      setConnectionId(selected?.id || '');
      if (routing.default && !preferred) throw new Error('默认 AI 连接已删除，请选择其他连接。');
      if (!selected) throw new Error(enabled.length ? '请选择全局默认 AI 连接。' : '请在设置中启用一个 AI 连接。');
      await catalog(selected, routing.default.modelId, epoch);
    } catch (cause) {
      if (task.current === epoch) setError((cause as Error).message || 'AI 连接读取失败');
    } finally {
      if (task.current === epoch) setLoading(false);
    }
  }, [api, catalog]);

  useEffect(() => {
    if (!authenticated) return;
    void load();
    window.addEventListener('orbit:provider-update', load);
    return () => { task.current++; pendingChoice.current = null; remembered.current = {}; window.removeEventListener('orbit:provider-update', load); };
  }, [authenticated, load]);

  const persist = async (id: string, modelId: string, epoch: number) => {
    setSaving(true);
    setSaveError('');
    try {
      const routing = await api('/api/orbit/ai-routing');
      if (task.current !== epoch) return false;
      await api('/api/orbit/ai-routing', { default: { connectionId: id, modelId }, overrides: routing.overrides });
      return true;
    } catch {
      if (task.current === epoch) setSaveError('模型偏好未保存，本次选择仍可使用。请重试保存。');
      return false;
    } finally { setSaving(false); }
  };
  const finishChoice = async (operation: Promise<boolean>) => {
    pendingChoice.current = operation;
    try { await operation; }
    finally { if (pendingChoice.current === operation) pendingChoice.current = null; }
  };
  const chooseConnection = async (id: string) => {
    const item = connections.find(candidate => candidate.id === id);
    if (!item || id === connectionId || loading || saving || pendingChoice.current) return;
    const epoch = ++task.current;
    if (model && connectionId) remembered.current[connectionId] = model;
    setConnectionId(id); setModels([]); setModel(''); setError(''); setSaveError(''); setLoading(true);
    await finishChoice((async () => {
      try {
        const next = await catalog(item, remembered.current[id] || '', epoch);
        return next && task.current === epoch ? await persist(id, next, epoch) : false;
      } catch (cause) {
        if (task.current === epoch) setError((cause as Error).message);
        return false;
      }
      finally { if (task.current === epoch) setLoading(false); }
    })());
  };
  const chooseModel = async (next: string) => {
    if (!models.some(item => item.id === next) || saving || loading || pendingChoice.current) return;
    setModel(next); setError('');
    remembered.current[connectionId] = next;
    await finishChoice(persist(connectionId, next, task.current));
  };
  const current = connections.find(item => item.id === connectionId);
  if (!modern) return { ...legacy, connectionId: undefined, connectionName: undefined, connections: undefined, chooseConnection };
  return {
    ...legacy, provider: current?.providerType ?? 'workbuddy' as const, connectionId, connectionName: current?.name,
    connections, chooseConnection, model, models, loading, saving, error, saveError,
    connected: !!current, ready: !loading && !saving && !error && !!current && models.some(item => item.id === model),
    chooseModel, retry: () => saveError && connectionId && model ? finishChoice(persist(connectionId, model, task.current)) : load(),
  };
}
