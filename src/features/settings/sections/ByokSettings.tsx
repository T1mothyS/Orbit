import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Cloud, Ellipsis, Pencil, Plus, RefreshCw, Trash2, Waypoints } from 'lucide-react';
import { Badge, Button, IconButton, Menu, Input, PasswordInput, Select, Switch, Textarea } from '../../../ui';
import { AI_PROVIDER_NAMES, aiConnectionPath, isApiProvider, type AiConnection, type AiProviderTemplate, type ApiProvider } from '../../../utils/ai-selection';
import { parseCurlProvider } from '../../../utils/curl-provider-parser';
import { SettingsDetail } from '../SettingsDetail';
import { useSettingsConfirm } from '../SettingsConfirm';
import { sensitiveEndpoint, useClearSensitive, useSettingsActive, useSettingsDirty, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

interface ConnectionDraft {
  id?: string;
  providerType: ApiProvider;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: string;
  defaultModel: string;
  originalUrl?: string;
}
const emptyDraft = (): ConnectionDraft => ({
  providerType: 'openai_compatible', name: '', baseUrl: '', apiKey: '', models: '', defaultModel: '',
});
function fields(draft: ConnectionDraft) {
  return { providerType: draft.providerType, name: draft.name.trim(), baseUrl: draft.baseUrl.trim(),
    models: draft.models.split(/\r?\n/).map(item => item.trim()).filter(Boolean), defaultModel: draft.defaultModel.trim() };
}
const endpoint = '/api/orbit/ai-connections';

export function ByokSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const active = useSettingsActive(), request = useSettingsRequest(), confirm = useSettingsConfirm();
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [providers, setProviders] = useState<AiProviderTemplate[]>([]);
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  const [curl, setCurl] = useState('');
  const [curlOpen, setCurlOpen] = useState(false);
  const [keyField, setKeyField] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const editTrigger = useRef<HTMLElement | null>(null);
  const returnFocus = useRef(false);
  const initial = useRef(emptyDraft());
  const [cleared, setCleared] = useState({ key: false, url: false, command: false });
  const sensitiveUrl = !!draft && sensitiveEndpoint(draft.baseUrl, initial.current.baseUrl);
  const editing = !!draft;
  useLayoutEffect(() => {
    if (editing) document.getElementById('ai-connection-name')?.focus();
  }, [editing, draft?.id]);
  useEffect(() => {
    if (busy || draft || !returnFocus.current) return;
    returnFocus.current = false;
    if (editTrigger.current?.isConnected) editTrigger.current.focus();
    else document.getElementById('ai-add-connection')?.focus();
  }, [busy, draft]);
  useClearSensitive(() => {
    if (draft?.apiKey || curl.trim() || sensitiveUrl) {
      setCleared({ key: !!draft?.apiKey, url: sensitiveUrl, command: !!curl.trim() });
      setKeyField(n => n + 1);
    }
    setDraft(current => current && { ...current, apiKey: '', baseUrl: sensitiveUrl ? initial.current.baseUrl : current.baseUrl });
    setCurl('');
    setCurlOpen(false);
  });
  useSettingsDirty('ai-connection', !!draft && JSON.stringify(fields(draft)) !== JSON.stringify(fields(initial.current)));
  useSettingsDirty('credential:connection', !!draft && !!(draft.apiKey || curl.trim() || sensitiveUrl));

  const api = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    const res = await request(path, {
      method, headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await res.json();
    if (!res.ok) throw new Error(value.error || '暂时无法操作 AI 连接');
    return value;
  }, [authHeaders, request]);

  const load = useCallback(async () => {
    const value = await api(endpoint);
    setConnections(value.connections);
    setProviders(value.providers);
    setLoaded(true);
  }, [api]);

  useEffect(() => {
    if (active) void load().catch(cause => { if (cause.name !== 'AbortError') setError(cause.message); });
  }, [active, load]);

  function change(fields: Partial<ConnectionDraft>) {
    setDraft(current => current && { ...current, ...fields });
  }
  function edit(connection?: AiConnection) {
    editTrigger.current = document.getElementById(connection ? 'ai-more-' + connection.id : 'ai-add-connection');
    setError(''); setStatus(''); setCurl(''); setCurlOpen(false);
    setCleared({ key: false, url: false, command: false });
    initial.current = connection && isApiProvider(connection.providerType) ? {
      id: connection.id, providerType: connection.providerType, name: connection.name,
      baseUrl: connection.baseUrl, originalUrl: connection.baseUrl, apiKey: '',
      models: connection.configuredModels.join('\n'), defaultModel: connection.defaultModel,
    } : emptyDraft();
    setDraft(initial.current);
  }
  function close() {
    returnFocus.current = true;
    setDraft(null); setCurl(''); setCurlOpen(false);
  }
  async function perform(action: () => Promise<string>, refresh = true) {
    setBusy(true); setStatus(''); setError('');
    try {
      const message = await action();
      setStatus(message);
      if (refresh) {
        await load();
        window.dispatchEvent(new Event('orbit:provider-update'));
      }
    } catch (cause) {
      if ((cause as Error).name !== 'AbortError') setError((cause as Error).message);
    } finally { setBusy(false); }
  }
  function applyCurl() {
    try {
      const parsed = parseCurlProvider(curl);
      const host = new URL(parsed.baseUrl).hostname;
      const parsedType = parsed.providerType ?? (host === 'api.openai.com' ? 'openai'
        : host === 'generativelanguage.googleapis.com' ? 'gemini' : 'openai_compatible');
      if (draft?.id && parsedType === 'anthropic' && draft.providerType !== parsedType) throw new Error('请新增 Anthropic 连接以使用 Messages 协议。');
      change({ providerType: draft?.id ? draft.providerType : parsedType, name: draft?.name || parsed.serviceName,
        baseUrl: parsed.baseUrl, ...(parsed.apiKey ? { apiKey: parsed.apiKey } : {}),
        ...(parsed.model ? { models: [...new Set([...(draft?.models.split(/\r?\n/).filter(Boolean) ?? []), parsed.model])].join('\n'), defaultModel: parsed.model } : {}) });
      setKeyField(value => value + 1);
      setCurl(''); setCurlOpen(false); setError(''); setStatus('已填入命令中的配置，请核对后保存。');
    } catch (cause) { setError((cause as Error).message); }
  }

  const personal = connections.filter(connection => !connection.builtin);
  return <SettingsDetail label="其他 API 连接" value={loaded ? personal.length + ' 个连接' : error ? '读取失败' : '读取中…'}>
    <div id="settings-byok" tabIndex={-1}>
    <div id="ai-connections" tabIndex={-1} className="settings-stack">
      {!loaded && error && <Button variant="quiet" onClick={() => void perform(async () => { await load(); return '已读取连接'; }, false)}>重试读取</Button>}
      {!loaded && !error && <p role="status">正在读取 AI 连接…</p>}
      {status && <p role="status" className="oui-help">{status}</p>}
      {error && <p role="alert" className="oui-help">{error}</p>}
      {draft && <form aria-label={draft.id ? '编辑 API 连接' : '新增 API 连接'} className="settings-credential-form"
        onSubmit={event => {
          event.preventDefault();
          void perform(async () => {
            await api(draft.id ? aiConnectionPath(draft.id) : endpoint, draft.id ? 'PUT' : 'POST', {
              ...fields(draft), apiKey: draft.apiKey,
            });
            close();
            return '连接已保存';
          });
        }}>
        <div className="settings-provider-row"><span>API 服务商</span>
        <Select variant="inline" label="API 服务商" value={draft.providerType} disabled={busy || !!draft.id}
          options={providers.filter(item => !item.builtin).map(item => ({ value: item.id, label: item.name }))}
          onValueChange={value => { if (isApiProvider(value)) change({ providerType: value,
            baseUrl: providers.find(item => item.id === value)?.defaultBaseUrl || '', apiKey: '' }); }} />
        <Button variant="quiet" tone="brand" type="button" disabled={busy} onClick={() => { setCurl(''); setCurlOpen(!curlOpen); }}>
          {curlOpen ? '关闭 cURL 导入' : '从 cURL 填写'}
        </Button></div>
        {curlOpen && <div className="settings-stack">
          <label htmlFor="ai-connection-curl">粘贴 cURL 命令</label>
          {cleared.command && !curl && <span className="oui-help">请重新粘贴命令。</span>}
          <Textarea id="ai-connection-curl" value={curl} onChange={event => setCurl(event.target.value)} autoComplete="off" spellCheck={false}/>
          <Button type="button" variant="secondary" disabled={!curl.trim() || busy} onClick={applyCurl}>填写连接配置</Button>
        </div>}
        <fieldset className="settings-connection-fields"><legend>{draft.id ? '连接信息' : '连接信息 · 必填'}</legend>
        <label htmlFor="ai-connection-name">连接名称</label>
        <Input id="ai-connection-name" value={draft.name} required maxLength={60} disabled={busy} onChange={event => change({ name: event.target.value })} />
        <label htmlFor="ai-connection-url">Base URL</label>
        {cleared.url && draft.baseUrl === initial.current.baseUrl && <span className="oui-help">请重新填写服务地址。</span>}
        <Input id="ai-connection-url" type="url" value={draft.baseUrl} required disabled={busy} onChange={event => change({ baseUrl: event.target.value, apiKey: '' })} />
        <label htmlFor="ai-connection-key">API Key</label>
        {cleared.key && !draft.apiKey && <span className="oui-help">请重新输入密钥。</span>}
        <PasswordInput key={keyField} id="ai-connection-key" value={draft.apiKey} disabled={busy} autoComplete="new-password"
          required={!draft.id || draft.baseUrl.trim().replace(/\/+$/, '') !== draft.originalUrl}
          placeholder={draft.id ? '留空保留当前密钥' : '输入 API Key'}
          onChange={event => change({ apiKey: event.target.value })} />
        {draft.id && <span className="oui-help">更换 Base URL 时，请重新填写该地址的 API Key。</span>}
        </fieldset>
        <fieldset className="settings-connection-fields"><legend>模型设置 · 可选</legend>
        <label htmlFor="ai-connection-models">手动添加模型（每行一个）</label>
        <Textarea id="ai-connection-models" value={draft.models} rows={3} disabled={busy} onChange={event => change({ models: event.target.value })}/>
        <label htmlFor="ai-connection-default">连接默认模型</label>
        <Input id="ai-connection-default" value={draft.defaultModel} disabled={busy} onChange={event => change({ defaultModel: event.target.value })}/>
        </fieldset>
        <div className="settings-actions">
          <Button type="submit" variant="primary" loading={busy}>保存连接</Button>
          <Button type="button" variant="quiet" disabled={busy} onClick={close}>取消</Button>
        </div>
      </form>}
    </div>
    <div className="ai-connection-list">
      {personal.map(connection => {
        const disabled = busy || !!draft;
        const provider = AI_PROVIDER_NAMES[connection.providerType];
        const Icon = connection.providerType === 'openai_compatible' ? Waypoints : Cloud;
        return <div className="ai-connection-row" key={connection.id}
          id={connection.legacySlot ? 'byok-' + connection.legacySlot : 'ai-connection-' + connection.id}>
          <span className="ai-connection-mark"><Icon size={19} aria-hidden="true"/></span>
          <div className="ai-setup-copy"><strong>{connection.name}</strong>
            <div className="oui-help">{connection.name !== provider && provider + ' · '}<span className="ai-model-count">{connection.modelCount} 个模型</span></div>
          </div>
          <Badge tone={connection.connected && connection.enabled ? 'success' : 'neutral'}>
            {!connection.enabled ? '已停用' : connection.connected ? '已连接' : '未连接'}
          </Badge>
          <Switch label={'启用 ' + connection.name} checked={connection.enabled} disabled={disabled}
            onCheckedChange={enabled => void perform(async () => {
              await api(aiConnectionPath(connection.id), 'PUT', { enabled });
              return enabled ? '已启用 ' + connection.name : '已停用 ' + connection.name;
            })}/>
          <Button className="ai-connection-test" variant="quiet" tone="brand" aria-label={'测试 ' + connection.name}
            disabled={disabled || !connection.enabled} onClick={() => void perform(async () => {
              const result = await api(aiConnectionPath(connection.id) + '/test', 'POST');
              return '连接验证通过 · ' + result.model;
            }, false)}>测试连接</Button>
          <Menu label={connection.name + ' 操作'} trigger={<IconButton id={'ai-more-' + connection.id} variant="quiet"
            label={'更多操作 ' + connection.name} disabled={disabled}><Ellipsis size={20}/></IconButton>} items={[
            { id: 'edit', label: '编辑连接', icon: <Pencil size={16}/>, disabled, onSelect: () => edit(connection) },
            { id: 'refresh', label: '刷新模型', icon: <RefreshCw size={16}/>, disabled: disabled || !connection.enabled,
              onSelect: () => void perform(async () => {
                const result = await api(aiConnectionPath(connection.id) + '/models', 'POST');
                return '模型目录已刷新 · ' + result.models.length + ' 个模型';
              }) },
            { id: 'delete', label: '删除连接', icon: <Trash2 size={16}/>, danger: true, separatorBefore: true, disabled,
              onSelect: async () => {
                if (!await confirm('删除「' + connection.name + '」会移除其密钥和引用它的模型路由。')) return;
                await perform(async () => {
                  const result = await api(aiConnectionPath(connection.id), 'DELETE');
                  editTrigger.current = null;
                  returnFocus.current = true;
                  return result.cleared.length ? '连接已删除，已清理 ' + result.cleared.length + ' 项模型路由。' : '连接已删除。';
                });
              } },
          ]}/>
        </div>;
      })}
      {!draft && <Button id="ai-add-connection" variant="quiet" tone="brand" leadingIcon={<Plus size={17}/>}
        disabled={busy || !loaded} onClick={() => edit()}>新增 API 连接</Button>}
    </div>
    </div>
  </SettingsDetail>;
}
