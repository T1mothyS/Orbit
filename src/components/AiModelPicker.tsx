import { useState, type ReactElement } from 'react';
import { ArrowRight, Check, RefreshCw } from 'lucide-react';
import { Badge, Button, IconButton, Input, Popover, TextLink } from '../ui';
import type { useAiSelection } from '../hooks/useAiSelection';
import { AI_PROVIDER_NAMES, isByokProvider, type AiProvider } from '../utils/ai-selection';

export function aiConnectionSettings(provider: AiProvider, anchor?: string) {
  if (anchor) return '/settings/ai?settings=' + encodeURIComponent(anchor);
  if (provider === 'workbuddy') return '/settings/ai?settings=setting-ai-8qd2c6';
  if (provider === 'chatgpt') return '/settings/ai?settings=setting-ai-1xetp3u';
  return isByokProvider(provider) ? '/settings/ai#byok-' + provider : '/settings/ai#settings-byok';
}

export function AiModelPicker({ ai, busy, settingsReturnTo, trigger, open, onOpenChange }: {
  ai: ReturnType<typeof useAiSelection>; busy: boolean; settingsReturnTo: string;
  trigger: ReactElement; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  return <Popover trigger={trigger} title="切换模型" open={open} onOpenChange={onOpenChange}
    side="top" align="end" positionMethod="fixed" dismissOnBack className="orbit-model-popover"
    headerAction={<IconButton variant="quiet" disabled={ai.loading || ai.saving}
      label={ai.saveError ? '重试保存偏好' : '刷新模型目录'} onClick={() => void ai.retry()}><RefreshCw size={16} aria-hidden="true" /></IconButton>}>
    <AiModelOptions ai={ai} busy={busy} settingsReturnTo={settingsReturnTo} onChosen={() => onOpenChange(false)} />
    <footer className="orbit-model-footer">
      <TextLink to="/settings/ai" state={{ settingsReturnTo }}>管理 API 连接与费用 <ArrowRight size={15} aria-hidden="true" /></TextLink>
    </footer>
  </Popover>;
}

function AiModelOptions({ ai, busy, settingsReturnTo, onChosen }: {
  ai: ReturnType<typeof useAiSelection>; busy: boolean; settingsReturnTo: string; onChosen: () => void;
}) {
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLocaleLowerCase();
  const needsFilter = ai.groups.reduce((count, group) => count + group.models.length, 0) > 8;
  const groups = ai.groups.flatMap(group => {
    const matchesConnection = [group.name, AI_PROVIDER_NAMES[group.provider]].some(value => value.toLocaleLowerCase().includes(query));
    const models = matchesConnection ? group.models : group.models.filter(model =>
      [model.name, model.id].some(value => value.toLocaleLowerCase().includes(query)));
    return matchesConnection || models.length ? [{ ...group, models }] : [];
  });

  return <div className="orbit-composer-models">
    {needsFilter && <Input type="search" inputMode="search" aria-label="筛选模型" placeholder="筛选连接或模型" value={filter}
      onChange={event => setFilter(event.target.value)} />}
    {(ai.loading || ai.saving) && <p className="oui-help" role="status">{ai.saving ? '正在保存模型…' : '正在读取模型…'}</p>}
    {(ai.error || ai.saveError) && <p className="orbit-inline-error" role="alert">{ai.saveError || ai.error}</p>}
    {!ai.loading && !ai.loadError && !groups.length && <p className="oui-help" role="status">{query ? '没有匹配的模型' : '暂无可用连接'}</p>}
    {groups.map(group => <section className="orbit-model-group" key={group.id} aria-labelledby={'orbit-model-group-' + group.id}>
      <div className="orbit-model-group-title">
        <h3 id={'orbit-model-group-' + group.id}>{group.name}</h3>
        {group.name.trim().toLocaleLowerCase() !== AI_PROVIDER_NAMES[group.provider].toLocaleLowerCase() &&
          <Badge>{AI_PROVIDER_NAMES[group.provider]}</Badge>}
      </div>
      {group.models.length ? group.models.map(model => {
        const active = (ai.connectionId || ai.provider) === group.id && ai.model === model.id;
        return <Button key={model.id} type="button" className="orbit-model-option" variant="quiet" aria-pressed={active}
          title={model.name} disabled={busy || ai.loading || ai.saving}
          onClick={async () => { if (await ai.choose(group.id, model.id)) onChosen(); }}>
          <span>{model.name}</span>{active && <Check size={16} aria-hidden="true" />}
        </Button>;
      }) : group.loading ? <p className="oui-help" role="status">正在读取目录…</p> :
        <div className="orbit-model-group-empty">
          <span>{group.error || (group.connected ? '暂无模型' : '未连接')}</span>
          <TextLink to={aiConnectionSettings(group.provider, group.settingsAnchor)}
            state={{ settingsReturnTo }}>去配置 {group.name}</TextLink>
        </div>}
    </section>)}
  </div>;
}
