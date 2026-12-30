import { useCallback, useEffect, useState } from 'react';
import { usePageRequest } from '../../hooks/usePageRequest';
import { useSnapshotRead } from '../../hooks/useSnapshotRead';
import { readSourceOptions } from '../../services/ai-selection';
import { readExperienceModels } from '../../services/experience-sessions';
import type { ExperienceData } from '../../types/experience';
import { initialModel, isByokProvider } from '../../utils/ai-selection';

type Choice = { connectionId: string; model: string; automatic?: boolean };

export function useExperienceModels(session: ExperienceData | undefined, beforeRead: () => void) {
  const saved = session?.selection;
  const loaded = !!session;
  const request = usePageRequest();
  const [choice, choose] = useState<Choice>();
  const sources = useSnapshotRead(useCallback((signal: AbortSignal) => {
    beforeRead();
    return readSourceOptions(request, signal);
  }, [request, beforeRead]));
  const refresh = sources.load;
  useEffect(() => {
    const reload = () => { void refresh(); };
    window.addEventListener('orbit:provider-update', reload);
    return () => window.removeEventListener('orbit:provider-update', reload);
  }, [refresh]);

  // Any provider update invalidates even a directory with the same connection ID.
  const source = !sources.error && !sources.loading ? sources.data : undefined;
  const connections = source?.connections ?? [];
  const routing = source?.routing;
  const override = routing?.overrides.experience;
  const target = override ?? routing?.default;
  const blocked = routing?.unavailable;
  const previous = choice ?? saved;
  const id = previous?.connectionId;
  // Only old selections without an exact connection ID use a legacy slot.
  const provider = saved?.provider;
  const existing = id ? connections.find(row => row.id === id)
    : isByokProvider(provider) ? connections.find(row => row.legacySlot === provider)
    : connections.find(row => row.builtin && row.id === provider);
  const configured = connections.find(row => row.id === target?.connectionId);
  const followsRoute = !previous || (choice?.automatic && !saved);
  const unavailable = (previous && !existing) || (followsRoute && (blocked?.includes('experience')
    || (!override && blocked?.includes('default')) || (target && !configured)));
  const selected = unavailable ? undefined : existing ?? configured
    ?? connections.find(row => row.id === 'chatgpt') ?? connections[0];
  const connectionId = selected?.id ?? '';
  const current = previous ? previous.model : target?.modelId;

  const read = useCallback(async (signal: AbortSignal) => {
    if (!loaded || !connectionId || !source) return;
    beforeRead();
    return readExperienceModels(request, connectionId, signal);
  }, [request, connectionId, source, loaded, beforeRead]);
  const list = useSnapshotRead(read);
  const models = list.data ?? [];
  const loading = sources.loading || (!!selected && (list.loading || (!list.lastRead && !list.error)));
  const model = selected && !loading && !list.error
    ? initialModel(selected.providerType, models, current) || models[0]?.id || '' : '';
  const modelError = sources.error || list.error || (loading ? ''
    : !connections.length ? '暂无可用的模型来源。'
    : unavailable ? '原有模型来源不可用，请重新选择连接与模型。'
    : !models.length ? '暂无可用模型。' : '');
  const modelUsable = !!model && models.some(row => row.id === model);

  // Pin the first usable pair displayed in this editor, even if the user
  // chose only a source. A refresh must not substitute a different model.
  useEffect(() => {
    if (modelUsable && !choice?.model) {
      choose(current => current === choice
        ? { connectionId, model, automatic: !choice && !saved } : current);
    }
  }, [choice, connectionId, model, modelUsable, saved]);

  return {
    connections, connectionId, models, model, modelError, modelUsable, loading,
    retry: list.error ? list.load : refresh,
    selectConnection(value: string | null) {
      if (value && value !== connectionId) choose({ connectionId: value, model: '' });
    },
    selectModel(value: string | null) {
      if (value) choose({ connectionId, model: value });
    },
  };
}
