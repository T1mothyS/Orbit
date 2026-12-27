import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { Badge, Button, Dialog } from '../../../ui';
import type { useAiSelection } from '../../../hooks/useAiSelection';
import { AI_ROUTABLE_FEATURES, initialModel, type AiRouting, type AiRoutingSnapshot, type AiTarget } from '../../../utils/ai-selection';
import { withAiRoutingWrite } from '../../../utils/ai-routing-write';
import { useSettingsActive, useSettingsRequest, useSettingsState } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

export type SetupProps = {
  authHeaders: SettingsAuthHeaders;
  setup: 'authorize' | 'review' | 'imported' | null;
  setSetup: (step: SetupProps['setup']) => void;
};
const path = '/api/orbit/ai-routing';
const sameRoute = (a: AiRouting, b: AiRouting) =>
  [a.default, ...AI_ROUTABLE_FEATURES.map(key => a.overrides[key])].every((target, index) => {
    const next = index ? b.overrides[AI_ROUTABLE_FEATURES[index - 1]] : b.default;
    return target?.connectionId === next?.connectionId && target?.modelId === next?.modelId;
  });

export function AiQuickSetup({ authHeaders, setup, setSetup, ai }: SetupProps & { ai: ReturnType<typeof useAiSelection> }) {
  const active = useSettingsActive(), request = useSettingsRequest();
  const { request: write } = useSettingsState();
  const [before, setBefore] = useState<AiRoutingSnapshot>();
  const [undo, setUndo] = useState<{ previous: AiRouting; revision: string }>();
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false), lock = useRef(false);
  const [attempt, retry] = useState(0);
  const reviewing = active && (setup === 'review' || setup === 'imported');
  const chat = ai.groups.find(group => group.id === 'chatgpt' && group.connected);
  const selected = ai.savedDefault?.connectionId === 'chatgpt' && ai.savedDefault.modelId === ai.model && ai.ready;
  const id = chat && initialModel('chatgpt', chat.models, selected ? ai.model : undefined);
  const model = chat?.models.find(item => item.id === id);
  const pending = ai.loading || ai.saving || chat?.loading || busy;

  useEffect(() => {
    setBefore(undefined);
    if (!reviewing) return;
    let live = true;
    setError('');
    setMessage(setup === 'imported' ? '已导入授权，请删除本机传输副本。' : '');
    void request(path, { headers: authHeaders(), signal: AbortSignal.timeout(15000) }).then(async response => {
      if (!response.ok) throw new Error();
      const snapshot: AiRoutingSnapshot = await response.json();
      if (!snapshot.revision || !snapshot.overrides) throw new Error();
      if (live) setBefore(snapshot);
    }).catch(() => { if (live) setError('无法核对原配置，请重新读取。'); });
    return () => { live = false; };
  }, [reviewing, request, authHeaders, attempt, setup]);

  const nameOf = (target: AiTarget) => {
    const group = ai.groups.find(item => item.id === target.connectionId);
    const title = group?.models.find(item => item.id === target.modelId)?.name || target.modelId;
    return group && group.name !== title ? group.name + ' · ' + title : title;
  };
  const current = before?.default;
  const unchanged = current?.connectionId === 'chatgpt';
  const followers = AI_ROUTABLE_FEATURES.filter(key => !before?.overrides[key] && !before?.unavailable?.includes(key));
  const canApply = !!before && !!model && !ai.saveError && !pending && !unchanged && !before.unavailable?.includes('default') && !error;
  const apply = () => {
    if (!canApply || !before || !model || !before.revision) return;
    const overrides = { ...before.overrides };
    // Keep all previously inherited targets on their original service.
    if (current) for (const key of followers) overrides[key] = current;
    void commit({ default: { connectionId: 'chatgpt', modelId: model.id }, overrides }, before.revision, before);
  };
  async function commit(next: AiRouting, revision: string, previous?: AiRouting) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setMessage(''); setError('');
    try {
      const result = await withAiRoutingWrite(async () => {
        const headers = { ...authHeaders(), 'Content-Type': 'application/json' };
        const saved = await write(path, { method: 'PUT', headers, signal: AbortSignal.timeout(20000),
          body: JSON.stringify({ default: next.default, overrides: next.overrides, expectedRevision: revision }) });
        if (!saved.ok) throw new Error(saved.status === 409 ? '配置已变化，请重新核对，未覆盖其他修改。' : '保存失败，请检查原有连接是否可用。');
        const response = await write(path, { headers, signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error();
        const actual: AiRoutingSnapshot = await response.json();
        if (!actual.revision || !sameRoute(actual, next)) throw new Error();
        return actual.revision;
      });
      setUndo(previous ? { previous, revision: result } : undefined);
      setMessage(previous ? '已应用推荐配置，其他已选模型保持不变。' : '已恢复之前的模型配置。');
      setSetup(null);
    } catch (e) {
      setUndo(undefined);
      setError(e instanceof Error && e.name === 'Error' && e.message || '无法核实保存结果，请重新读取后再操作。');
    } finally {
      window.dispatchEvent(new Event('orbit:provider-update'));
      lock.current = false; setBusy(false);
    }
  }
  const reload = () => { retry(n => n + 1); window.dispatchEvent(new Event('orbit:provider-update')); };
  return <>
    <div className="ai-setup-row">
      <span className="ai-setup-mark"><Sparkles size={20} aria-hidden="true"/></span>
      <div className="ai-setup-copy"><strong>推荐配置</strong>
        <div className="oui-help">{pending ? '正在核对模型…' : selected ? '对话已使用 ' + model?.name + '，无需切换。'
          : chat ? model ? '对话使用 ' + model.name + '，保留其他已选模型。' : '暂未找到推荐模型，可手动选择默认模型。'
          : '连接 ChatGPT，使用个人套餐对话。'}</div>
        {!reviewing && message && <div className="oui-help" role="status">{message}</div>}
        {!reviewing && error && <div role="alert">{error}</div>}
      </div>
      {undo ? <Button variant="quiet" tone="brand" disabled={pending} onClick={() => void commit(undo.previous, undo.revision)}>撤销配置</Button>
        : <Button variant={selected ? 'quiet' : 'primary'} tone="brand" disabled={pending}
          onClick={() => setSetup(chat ? 'review' : 'authorize')}>{selected ? '查看配置' : chat ? '一键配置' : '连接指南'}</Button>}
    </div>
    <Dialog open={reviewing} busy={busy} title="确认模型范围" onOpenChange={open => { if (!open && !busy) setSetup(null); }}
      footer={<><Button disabled={busy} onClick={() => setSetup(null)}>{unchanged ? '完成' : '取消'}</Button>
        {error || (!pending && !model) ? <Button disabled={pending} onClick={reload}>重新读取</Button>
          : !unchanged && <Button variant="primary" loading={busy} disabled={!canApply} onClick={apply}>应用推荐配置</Button>}</>}>
      {setup === 'imported' && <><Badge tone="brand">第 3 步 / 共 3 步</Badge><p role="status">授权已导入。请删除本机传输副本，后续由服务器刷新。</p></>}
      {error ? <p role="alert">{error}</p> : !before || pending ? <p role="status">正在核对当前配置…</p> :
        <div className="ai-guide-body">
          <strong>{unchanged ? '已配置 ' + nameOf(current) : model ? '对话使用 ChatGPT · ' + model.name : '暂未找到可用的推荐模型'}</strong>
          {before.unavailable?.includes('default') ? <p>原默认连接已不可用，请先在默认模型中手动选择。</p> :
            unchanged ? <p>已保留当前模型。需要更换时，请使用「默认模型」。</p> :
              current ? <p>原默认模型为 {nameOf(current)}。{followers.length > 0 && '原先跟随默认的 ' + followers.length + ' 项功能将固定使用该模型。'}已单独指定的模型不变。</p> :
                <p>尚未设置默认模型。未单独指定的功能将跟随新默认，邮件导入和主动提醒需单独选择支持自动运行的模型。</p>}
          {before.overrides.home && <p>首页推荐保留 {nameOf(before.overrides.home)}。</p>}
          <p>ChatGPT 个人套餐仅供手动使用。首页推荐和周报洞察使用它时需要手动触发。</p>
          {ai.saveError && <p role="alert">请先在默认模型中处理未保存的选择。</p>}
          {!model && <p>请重新读取目录，或返回「默认模型」手动选择。不会自动改用其他服务。</p>}
        </div>}
    </Dialog>
  </>;
}
