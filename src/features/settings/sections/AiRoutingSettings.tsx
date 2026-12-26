import { SettingsPicker, type ChoiceGroup } from '../SettingsPicker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { Button, InlineNotice, IconButton } from '../../../ui';
import { withAiRoutingWrite } from '../../../utils/ai-routing-write';
import { AI_PROVIDER_NAMES, AI_ROUTABLE_FEATURES, aiConnectionPath, selectableModels,
  type AiConnection, type AiRoutableFeature, type AiRouting, type AiRoutingSnapshot, type AiTarget } from '../../../utils/ai-selection';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsRequest, useSettingsState } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

const featureLabels: Record<AiRoutableFeature, string> = {
  home: '首页推荐', ai_import: 'AI 导入', email_import: '邮件导入', prompt_optimize: '记事优化',
  experience: '经历复盘', weekly_insights: '个人周报洞察', proactive: '主动提醒',
};

export function AiRoutingSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest(), active = useSettingsActive();
  const { request: write } = useSettingsState();
  const saveLock = useRef(false);
  const [routing, setRouting] = useState<AiRouting & Pick<AiRoutingSnapshot, 'unavailable'>>();
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [feature, setFeature] = useState<AiRoutableFeature>('home');
  const [choosing, setChoosing] = useState(false);
  const [catalog, setCatalog] = useState<ChoiceGroup[]>([]);
  const [revision, refresh] = useState(0);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const target = routing?.overrides[feature];
  const unavailable = routing?.unavailable?.includes(feature);
  const api = useCallback(async (path: string, body?: AiRouting & { expectedRevision?: string; followDefault?: AiRoutableFeature }, mutation = false) => {
    const res = await (mutation ? write : request)(path, { method: body ? 'PUT' : 'GET',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '模型路由暂时不可用');
    return data;
  }, [request, authHeaders, write]);
  const load = useCallback(async () => {
    try {
      const [value, data] = await Promise.all([api('/api/orbit/ai-routing'), api('/api/orbit/ai-connections')]);
      if (!saveLock.current) setRouting(value);
      setConnections(data.connections);
      setError('');
    } catch (cause) { if ((cause as Error).name !== 'AbortError') setError((cause as Error).message); }
  }, [api]);
  useEffect(() => {
    if (!active) return;
    void load();
    window.addEventListener('orbit:provider-update', load);
    return () => window.removeEventListener('orbit:provider-update', load);
  }, [active, load]);
  useEffect(() => {
    if (!active || !choosing) return;
    let live = true;
    const available = connections.filter(item => item.connected && item.enabled);
    setCatalog(available.map(item => ({id: item.id, name: item.name, options: [], message: '正在读取目录…'})));
    for (const item of available) {
      const update = (result: ChoiceGroup) => {
        if (live) setCatalog(rows => rows.map(row => row.id === item.id ? result : row));
      };
      const name = item.builtin ? item.name : item.name + ' · ' + AI_PROVIDER_NAMES[item.providerType];
      void api(aiConnectionPath(item.id) + '/models').then(data => {
        const options = selectableModels(data.models);
        update({id: item.id, name, options, message: options.length ? undefined : '暂无模型'});
      }).catch(() => update({id: item.id, name, options: [], message: '目录读取失败，请刷新'}));
    }
    return () => { live = false; };
  }, [active, choosing, connections, revision, api]);
  const save = async (selection: AiTarget | null) => {
    if (!routing || saveLock.current) return;
    if (selection && (!connections.some(item => item.id === selection.connectionId && item.connected && item.enabled)
      || !catalog.some(group => group.id === selection.connectionId && group.options.some(item => item.id === selection.modelId)))) return;
    if (selection ? selection.connectionId === target?.connectionId && selection.modelId === target.modelId : !target && !unavailable) {
      setChoosing(false);
      return;
    }
    saveLock.current = true;
    setBusy(true); setError(''); setSaveError(''); setStatus('');
    let previous = routing;
    try {
      const value: AiRouting = await withAiRoutingWrite(async () => {
        const current: AiRoutingSnapshot = await api('/api/orbit/ai-routing', undefined, true);
        previous = current;
        const overrides = { ...current.overrides };
        if (selection) overrides[feature] = selection;
        else delete overrides[feature];
        const followDefault = !selection && current.unavailable?.includes(feature) ? feature : undefined;
        const saved = await api('/api/orbit/ai-routing', {
          default: current.default, overrides, expectedRevision: current.revision, followDefault,
        }, true);
        return { ...saved, unavailable: current.unavailable?.filter(slot => slot !== feature) };
      });
      setChoosing(false);
      setRouting(value); setStatus(featureLabels[feature] + '的模型路由已保存。');
      window.dispatchEvent(new Event('orbit:provider-update'));
    } catch (cause) {
      setRouting(previous);
      setSaveError((cause as Error).message);
    } finally { saveLock.current = false; setBusy(false); }
  };
  const count = routing && AI_ROUTABLE_FEATURES.filter(item => routing.overrides[item]).length;
  const blocked = routing?.unavailable?.filter(slot => slot !== 'default').length;
  return <>
    <SettingRow id="ai-feature-routing" label="按功能选择模型" aria-label="功能模型路由"
      value={blocked ? blocked + ' 项需重选' : routing ? (count ? count + ' 项单独指定' : '跟随全局默认') : error ? '读取失败' : '读取中…'}
      aria-expanded={opened} onPress={() => setOpened(!opened)}
      trailingIcon={opened ? <ChevronDown size={16}/> : <ChevronRight size={16}/>} />
    {opened && <div className="settings-detail settings-route-fields">
      {AI_ROUTABLE_FEATURES.map(key => {
        const item = routing?.overrides[key];
        const source = connections.find(connection => connection.id === item?.connectionId);
        return <SettingRow key={key} label={featureLabels[key]} aria-haspopup="dialog"
          value={!routing ? '暂不可用' : routing.unavailable?.includes(key) ? '请重新选择' : item ? item.modelId : '跟随默认'}
          className={item ? 'settings-override' : undefined}
          description={item && (!source?.enabled || !source.connected) ? '指定连接已停用或未连接' : undefined}
          disabled={!routing || busy} onPress={() => {
            setFeature(key); setCatalog([]); setSaveError(''); setStatus(''); setChoosing(true);
          }}/>;
      })}
      {status && <p role="status" className="oui-help">{status}</p>}
      {error && <p role="alert" className="oui-help">{error} <Button variant="quiet" onClick={() => void load()}>重试读取</Button></p>}
    </div>}
    {active && choosing && <SettingsPicker title={featureLabels[feature] + ' · 选择模型'}
      placeholder="搜索模型或服务商" groups={catalog} busy={busy}
      selected={target ? [target.connectionId, target.modelId] : undefined}
      header={<IconButton label="刷新模型目录" variant="quiet" disabled={busy} onClick={() => refresh(n => n + 1)}><RefreshCw size={16}/></IconButton>}
      onSelect={(connectionId, modelId) => void save({connectionId, modelId})}
      onClose={() => setChoosing(false)}>
      <SettingRow label="跟随全局默认" disabled={busy} aria-pressed={!target && !unavailable} chevron={false} onPress={() => void save(null)}/>
      {saveError && <InlineNotice tone="danger" title={saveError}/>}
    </SettingsPicker>}
  </>;
}
