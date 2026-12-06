import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Input, PasswordInput, Textarea } from '../../../ui';
import { AI_PROVIDER_NAMES, BYOK_PROVIDERS, type ByokProvider } from '../../../utils/ai-selection';
import { parseCurlProvider } from '../../../utils/curl-provider-parser';
import { SettingRow } from '../SettingFields';
import { useSettingsConfirm } from '../SettingsConfirm';
import { useClearSensitive, useSettingsActive, useSettingsDirty, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

interface Connection {
  connected: boolean;
  name: string;
  baseUrl: string;
  configuredModels: string[];
  defaultModel: string;
}

export function ByokSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  return <div className="settings-ai-group" id="settings-byok" tabIndex={-1}>
    {BYOK_PROVIDERS.map(provider => <ConnectionSetting key={provider} provider={provider} authHeaders={authHeaders} />)}
  </div>;
}

function ConnectionSetting({ provider, authHeaders }: { provider: ByokProvider; authHeaders: SettingsAuthHeaders }) {
  const endpoint = '/api/orbit/byok/' + provider;
  const custom = provider === 'openai_compatible';
  const active = useSettingsActive(), request = useSettingsRequest(), confirm = useSettingsConfirm();
  const [saved, setSaved] = useState<Connection>();
  const [key, setKey] = useState(''), [name, setName] = useState(''), [baseUrl, setBaseUrl] = useState('');
  const [models, setModels] = useState(''), [defaultModel, setDefaultModel] = useState('');
  const [editing, setEditing] = useState(false), [busy, setBusy] = useState(false);
  const [curl, setCurl] = useState('');
  const [curlOpen, setCurlOpen] = useState(false);
  const [curlFeedback, setCurlFeedback] = useState<{ message: string; error?: boolean }>();
  const [keyFieldRevision, setKeyFieldRevision] = useState(0);
  const [notice, setNotice] = useState(''), [error, setError] = useState(false);
  const call = useCallback(async (suffix = '', method = 'GET', value?: object) => {
    const res = await request(endpoint + suffix, { method, headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      ...(value && { body: JSON.stringify(value) }), signal: AbortSignal.timeout(55_000) });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.error || '无法读取模型服务');
    return payload;
  }, [request, authHeaders, endpoint]);
  function apply(value: Connection) {
    setSaved(value);
    setName(custom && !value.connected ? '' : value.name);
    setBaseUrl(value.baseUrl);
    setModels(value.configuredModels.join('\n'));
    setDefaultModel(value.defaultModel);
    setKey('');
    setCurl('');
    setCurlOpen(false);
    setCurlFeedback(undefined);
  }
  useClearSensitive(() => { setKey(''); setCurl(''); setCurlOpen(false); setCurlFeedback(undefined); });
  useSettingsDirty('byok-' + provider, editing && (!!key || !!curl || name !== (custom && !saved?.connected ? '' : saved?.name) || baseUrl !== saved?.baseUrl
    || models !== saved?.configuredModels.join('\n') || defaultModel !== saved?.defaultModel));
  useEffect(() => {
    if (!active) return;
    let live = true;
    void call().then(value => { if (live) apply(value); }).catch(() => {
      if (live) { setNotice('模型服务状态暂时无法读取。'); setError(true); }
    });
    return () => { live = false; };
  }, [active, call]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(false);
    setNotice('');
    try { await action(); }
    catch (cause) { setError(true); setNotice(cause instanceof Error ? cause.message : '模型服务操作失败'); }
    finally { setBusy(false); }
  }
  function importCurl() {
    try {
      const fields = parseCurlProvider(curl);
      const currentModels = models.split(/\r?\n/).map(model => model.trim()).filter(Boolean);
      const updatedModels = fields.model && !currentModels.includes(fields.model)
        ? [...currentModels, fields.model].join('\n') : '';
      if (updatedModels && (currentModels.length >= 40 || updatedModels.length > 8000)) {
        throw new Error('已达到手动模型列表上限。请先移除一个模型再填写。');
      }
      const filled: string[] = [];
      if (custom) {
        setBaseUrl(fields.baseUrl);
        if (!name.trim()) setName(fields.serviceName);
        filled.push('Base URL');
      }
      if (fields.apiKey) {
        setKey(fields.apiKey);
        setKeyFieldRevision(revision => revision + 1);
        filled.push('API Key');
      }
      if (fields.model) {
        if (updatedModels) setModels(updatedModels);
        setDefaultModel(fields.model);
        filled.push('模型与默认模型');
      }
      if (!filled.length) throw new Error('没有识别到 API Key 或模型，请检查命令。');
      setCurl('');
      setCurlFeedback({ message: '已填写' + filled.join('、') + '。核对后可手动保存与测试连接。' });
    } catch (cause) {
      setCurlFeedback({ error: true, message: cause instanceof Error ? cause.message : '无法读取 cURL。' });
    }
  }
  const signalUpdate = () => window.dispatchEvent(new Event('orbit:provider-update'));
  const details = custom ? '连接 DeepSeek、OpenRouter 等兼容服务。'
    : provider === 'openai' ? '使用你的 OpenAI 密钥和额度。' : '使用来自 Google AI Studio 的 Gemini 密钥。';

  return <SettingRow id={'byok-' + provider} label={AI_PROVIDER_NAMES[provider]} description={details}>
    <div className="settings-stack">
      <div><Badge tone={saved?.connected ? 'success' : 'neutral'}>{saved ? saved.connected ? '已配置' : '未配置' : '读取中'}</Badge>
        {custom && saved?.connected && <p className="oui-help">{saved.name} · {saved.baseUrl}</p>}</div>
      {editing && <div className="settings-stack">
        <Button variant="secondary" disabled={busy} aria-expanded={curlOpen}
          aria-controls={curlOpen ? provider + '-curl-import' : undefined} onClick={() => {
            if (curlOpen) { setCurl(''); setCurlFeedback(undefined); }
            setCurlOpen(open => !open);
          }}>从 cURL 填写</Button>
        {curlOpen && <div id={provider + '-curl-import'} className="settings-stack">
          <label className="settings-field-label" htmlFor={provider + '-curl'}>粘贴 cURL 命令</label>
          <Textarea id={provider + '-curl'} rows={4} value={curl} maxLength={32000} spellCheck={false} autoComplete="off"
            disabled={busy} onChange={event => setCurl(event.target.value)} />
          <div className="settings-actions">
            <Button disabled={busy || !curl.trim()} onClick={importCurl}>填写表单</Button>
          </div>
          {curlFeedback && <p className="oui-help" role={curlFeedback.error ? 'alert' : 'status'}>{curlFeedback.message}</p>}
        </div>}
        {custom && <>
          <label className="settings-field-label" htmlFor={provider + '-name'}>服务名称</label>
          <Input id={provider + '-name'} value={name} onChange={event => setName(event.target.value)} maxLength={60} disabled={busy} />
          <label className="settings-field-label" htmlFor={provider + '-url'}>Base URL</label>
          <Input id={provider + '-url'} value={baseUrl} onChange={event => setBaseUrl(event.target.value)} maxLength={500} placeholder="https://api.example.com/v1" disabled={busy} />
        </>}
        <label className="settings-field-label" htmlFor={provider + '-key'}>{AI_PROVIDER_NAMES[provider]} API Key</label>
        <PasswordInput key={keyFieldRevision} id={provider + '-key'} autoComplete="new-password" value={key} onChange={event => setKey(event.target.value)}
          placeholder={saved?.connected ? '留空保留原凭据' : '输入你的 API Key'} maxLength={4096} disabled={busy} />
        <label className="settings-field-label" htmlFor={provider + '-models'}>手动添加模型（每行一个）</label>
        <Textarea id={provider + '-models'} compact value={models} onChange={event => setModels(event.target.value)} maxLength={8000} disabled={busy} />
        <label className="settings-field-label" htmlFor={provider + '-default'}>默认模型</label>
        <Input id={provider + '-default'} value={defaultModel} onChange={event => setDefaultModel(event.target.value)} maxLength={200} disabled={busy} />
        <div className="settings-actions">
          <Button variant="primary" loading={busy} disabled={!saved?.connected && !key.trim()} onClick={() => void run(async () => {
            apply(await call('', 'PUT', { apiKey: key.trim(), ...(custom ? { name, baseUrl } : {}),
              models: models.split(/\r?\n/).map(model => model.trim()).filter(Boolean), defaultModel: defaultModel.trim() }));
            setEditing(false);
            signalUpdate();
            setNotice('服务配置已保存。');
          })}>保存 {AI_PROVIDER_NAMES[provider]}</Button>
          <Button variant="quiet" disabled={busy} onClick={() => { if (saved) apply(saved); setEditing(false); setNotice(''); }}>取消</Button>
        </div>
      </div>}
      {!editing && <div className="settings-actions">
        <Button variant="secondary" disabled={!saved || busy} onClick={() => setEditing(true)}>{saved?.connected ? '编辑配置' : '配置 ' + AI_PROVIDER_NAMES[provider]}</Button>
        {saved?.connected && <>
          <Button disabled={busy} onClick={() => void run(async () => {
            await call('/test', 'POST');
            setNotice('连接测试通过，已记入用量。');
          })}>测试连接</Button>
          <Button disabled={busy} onClick={() => void run(async () => {
            const data = await call('/models', 'POST') as { models: { id: string }[] };
            setNotice(data.models.length ? '已读取 ' + data.models.length + ' 个模型，可在模型选择器中查看。' : '服务暂未提供可用模型。');
            signalUpdate();
          })}>刷新模型</Button>
          <Button variant="danger" disabled={busy} onClick={() => void run(async () => {
            if (!await confirm('移除此服务的凭据后，首页与对话偏好将保留，重新连接前无法调用。')) return;
            apply(await call('', 'DELETE'));
            signalUpdate();
            setNotice('凭据已移除。');
          })}>移除凭据</Button>
        </>}
      </div>}
      {notice && <p className="oui-help" role={error ? 'alert' : 'status'}>{notice}</p>}
    </div>
  </SettingRow>;
}
