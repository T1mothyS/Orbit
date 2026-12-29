import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from './useAuth';
import { accountRequest } from '../services/session';
import { selectionApi } from '../services/ai-selection';
import { JsonRequestError } from '../services/json-client';
import { withAiRoutingWrite } from '../utils/ai-routing-write';
import {
  AI_PROVIDER_NAMES, aiConnectionPath, aiModelsPath, initialModel, selectableModels,
  type AiConnection, type AiProvider, type AiSelection, type AiTarget, type SelectableModel,
} from '../utils/ai-selection';

export interface AiModelGroup {
  id: string;
  name: string;
  provider: AiProvider;
  connected: boolean;
  models: SelectableModel[];
  settingsAnchor?: string;
  defaultModel?: string;
  loading?: boolean;
  error?: string;
}

const saveFailure = '未能确认模型偏好已保存。本次选择仍可使用。';

export function useAiSelection(active: boolean) {
  const { token } = useAuth();
  const client = useRef<ReturnType<typeof selectionApi> | null>(null);
  const [connections, setConnections] = useState<AiConnection[]>();
  const [groups, setGroups] = useState<AiModelGroup[]>([]);
  const [selection, setSelection] = useState<AiTarget | null>(null);
  const [savedDefault, setSavedDefault] = useState<AiTarget | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const epoch = useRef(0);
  const pending = useRef<Promise<boolean> | null>(null);
  const readingCatalogs = useRef(new Map<string, Promise<AiModelGroup>>());
  const legacySelection = useRef<AiSelection | null>(null);
  const remembered = useRef<Record<string, string>>({});

  const clearSelection = useCallback((message: string) => {
    epoch.current++;
    readingCatalogs.current.clear();
    legacySelection.current = null;
    setGroups([]); setConnections(undefined); setSelection(null); setSavedDefault(null);
    setLoading(false); setSaving(false); setSaveError(''); setError(message);
  }, []);

  const load = useCallback(async (refresh = false) => {
    const api = client.current;
    if (!api) return;
    if (pending.current) {
      const revision = epoch.current;
      // Provider updates read the saved route after the explicit choice finishes.
      if (!await pending.current || revision !== epoch.current) return;
    }
    const revision = ++epoch.current;
    readingCatalogs.current.clear();
    setLoading(true); setSaving(false); setError(''); setSaveError('');
    try {
      let available: AiConnection[] | undefined;
      let nextGroups: AiModelGroup[];
      let target: AiTarget | null;
      const sources = await api.sources();
      if (epoch.current !== revision) return;
      if (sources) {
        const { routing } = sources;
        available = sources.connections.filter(item => item.enabled);
        nextGroups = available.map(item => ({
          id: item.id, name: item.name, provider: item.providerType, connected: item.connected,
          defaultModel: item.defaultModel, models: [], loading: item.connected,
          settingsAnchor: item.builtin ? undefined : item.legacySlot ? 'byok-' + item.legacySlot : 'ai-connection-' + item.id,
        }));
        target = routing.default;
        if (!target && !routing.configured) {
          const builtin = available.find(item => item.id === 'chatgpt' && item.connected) ||
            available.find(item => item.builtin && item.connected);
          if (builtin) target = { connectionId: builtin.id, modelId: '' };
        }
        setSavedDefault(routing.default);
        if (routing.unavailable?.includes('default')) setError('原默认模型不可用，请重新选择连接与模型。');
        legacySelection.current = null;
      } else {
        const { providers, saved } = await api.legacy();
        if (epoch.current !== revision) return;
        nextGroups = providers.map(item => ({
          id: item.id, name: item.name || AI_PROVIDER_NAMES[item.id], provider: item.id,
          connected: item.connected, models: [], loading: item.connected,
        }));
        const provider: AiProvider = saved?.provider ??
          (providers.find(item => item.id === 'chatgpt' && item.connected) || providers.find(item => item.connected))?.id ?? 'workbuddy';
        legacySelection.current = saved ?? { provider, models: {} };
        target = { connectionId: provider, modelId: saved?.models[provider] || '' };
        setSavedDefault(target.modelId ? target : null);
      }
      setConnections(available?.filter(item => item.connected));
      setGroups(nextGroups);
      setSelection(target);
      const active = nextGroups.find(item => item.id === target?.connectionId);
      if (target && !active) setError('当前连接已停用或移除，请选择其他模型。');
      if (!active?.connected) setLoading(false);

      await Promise.all(nextGroups.filter(item => item.connected).map(async group => {
        const connection = available?.find(item => item.id === group.id);
        const reading = (async (): Promise<AiModelGroup> => {
          try {
            const path = !connection || connection.builtin ? aiModelsPath(group.provider) +
              (refresh && group.provider === 'workbuddy' ? '?refresh=1' : '') : aiConnectionPath(group.id) + '/models';
            const data = await api.json(path, refresh && connection && !connection.builtin ? 'POST' : 'GET');
            const models = selectableModels(data.models);
            let defaultModel = group.defaultModel || (typeof data.defaultModel === 'string' ? data.defaultModel : undefined);
            if (!connection && group.provider === 'workbuddy' && !target?.modelId && !defaultModel) {
              const { model } = await api.json('/api/schedule-model');
              if (typeof model === 'string') defaultModel = model;
            }
            return { ...group, models, defaultModel, loading: false };
          } catch {
            return { ...group, loading: false, error: '目录读取失败' };
          }
        })();
        readingCatalogs.current.set(group.id, reading);
        const result = await reading;
        if (epoch.current !== revision) return;
        readingCatalogs.current.delete(group.id);
        setGroups(current => current.map(item => item.id === group.id ? result : item));
        if (group === active) {
          const modelId = initialModel(group.provider, result.models, target?.modelId, result.defaultModel);
          setSelection({ connectionId: group.id, modelId });
          setLoading(false);
        }
      }));
    } catch (cause) {
      if (epoch.current !== revision) return;
      clearSelection(cause instanceof Error && cause.name !== 'TimeoutError' ? cause.message : 'AI 连接读取失败，请重试。');
    }
  }, [clearSelection]);

  useEffect(() => {
    if (!active || !token) { setSavedDefault(null); setLoading(true); return; }
    const controller = new AbortController();
    client.current = selectionApi(accountRequest(token, controller.signal));
    const update = () => { void load(); };
    update();
    window.addEventListener('orbit:provider-update', update);
    return () => {
      epoch.current++;
      controller.abort();
      client.current = null;
      legacySelection.current = null;
      pending.current = null;
      readingCatalogs.current.clear();
      remembered.current = {};
      window.removeEventListener('orbit:provider-update', update);
    };
  }, [active, token, load]);

  const persist = async (target: AiTarget) => {
    const api = client.current;
    if (!api || pending.current) return false;
    const revision = epoch.current;
    setSaving(true);
    setSaveError('');
    const operation = withAiRoutingWrite(async () => {
      if (epoch.current !== revision) return false;
      try {
        if (legacySelection.current) {
          const value = await api.prepareLegacyDefault(target);
          if (epoch.current !== revision) return false;
          await api.saveLegacy(value);
          if (epoch.current === revision) legacySelection.current = value;
        } else {
          const routing = await api.routing();
          if (epoch.current !== revision) return false;
          await api.saveDefault(target, routing);
        }
        if (epoch.current === revision) setSavedDefault(target);
        return epoch.current === revision;
      } catch (cause) {
        if (epoch.current !== revision) return false;
        if (cause instanceof Error && cause.name === 'AbortError') {
          remembered.current = {};
          clearSelection('登录状态已变化。');
        } else if (legacySelection.current && cause instanceof JsonRequestError && cause.status === 409) {
          remembered.current = {};
          clearSelection('模型设置已变化，请重新读取。');
        } else setSaveError(saveFailure);
        return false;
      }
    });
    pending.current = operation;
    try { return await operation; }
    finally {
      if (pending.current === operation) pending.current = null;
      if (epoch.current === revision) setSaving(false);
    }
  };

  const apply = async (id: string, modelId: string) => {
    if (selection?.connectionId === id && selection.modelId === modelId && !saveError) {
      // An inferred default still needs to be saved after an explicit selection.
      if (remembered.current[id] === modelId) return true;
    }
    const target = { connectionId: id, modelId };
    setSelection(target);
    setError('');
    const saved = await persist(target);
    if (saved) {
      remembered.current[id] = modelId;
      window.dispatchEvent(new Event('orbit:ai-default-update'));
    }
    return saved;
  };

  const choose = async (id: string, modelId: string) => {
    const group = groups.find(item => item.id === id);
    if (loading || pending.current || !group?.connected || !group.models.some(item => item.id === modelId)) return false;
    return apply(id, modelId);
  };

  const current = groups.find(group => group.id === selection?.connectionId);
  const model = selection?.modelId || '';
  const models = current?.models || [];
  const usable = models.some(item => item.id === model);
  const selectionError = current?.error ? '当前连接的模型目录读取失败。' :
    current?.connected && !loading && !usable ? (models.length ? '当前模型不可用，请重新选择。' : '当前连接没有可选模型。') : '';

  const chooseConnection = async (id: string) => {
    if (loading || pending.current || selection?.connectionId === id) return;
    const revision = epoch.current;
    const reading = readingCatalogs.current.get(id);
    if (reading) setLoading(true);
    const group = reading ? await reading : groups.find(item => item.id === id);
    if (revision !== epoch.current) return;
    if (reading) setLoading(false);
    if (!group) return;
    if (selection?.modelId && usable) remembered.current[selection.connectionId] = selection.modelId;
    const next = initialModel(group.provider, group.models, remembered.current[id] || legacySelection.current?.models[group.provider], group.defaultModel);
    const available = group.models.some(item => item.id === next);
    if (available) await apply(id, next);
    else {
      setSelection({ connectionId: id, modelId: next });
      setError(''); setSaveError('');
    }
  };

  return {
    groups, connections, savedDefault, provider: current?.provider || 'workbuddy' as const,
    providers: groups.map(item => ({ id: item.provider, connected: item.connected, name: item.name })),
    connectionId: connections ? selection?.connectionId : undefined, connectionName: current?.name,
    connected: groups.length ? (current?.connected ?? groups.some(item => item.connected)) : undefined,
    model, models, loading, saving, error: error || selectionError, loadError: error, saveError,
    ready: !loading && !saving && !error && !!current?.connected && usable,
    choose, chooseConnection, chooseProvider: chooseConnection,
    chooseModel: (id: string) => current ? choose(current.id, id) : Promise.resolve(false),
    retry: () => saveError && selection ? choose(selection.connectionId, selection.modelId) : load(true),
  };
}
