import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Badge, Button, CopyButton, Dialog, ExternalLink, FilePicker } from '../../../ui';
import { SettingsDetail } from '../SettingsDetail';
import { useSettingsConfirm } from '../SettingsConfirm';
import { useSettingsActive, useSettingsRequest } from '../SettingsState';
import type { SetupProps } from './AiQuickSetup';

type Status = { connected: boolean; eligible: boolean; email?: string; clientId?: string };
const path = '/api/orbit/chatgpt';

export function ChatGPTSettings({ authHeaders, setup, setSetup, onEligibility }: SetupProps & { onEligibility: (eligible: boolean) => void }) {
  const request = useSettingsRequest(), confirm = useSettingsConfirm(), active = useSettingsActive();
  const [status, setStatus] = useState<Status>();
  const [stage, setStage] = useState<1 | 2>(1);
  const [message, setMessage] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const lock = useRef(false), epoch = useRef(0);
  const guide = setup === 'authorize' && active;
  const command = status?.clientId ? 'npm run chatgpt:connect -- --registration "orbit-chatgpt-registration.json"' : 'npm run chatgpt:connect';
  const read = useCallback(async () => {
    const version = ++epoch.current;
    setError('');
    try {
      const response = await request(path, { headers: authHeaders(), signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error();
      const value = await response.json();
      if (version === epoch.current) { setStatus(value); onEligibility(value.eligible); }
    } catch {
      if (version === epoch.current) setError('无法读取 ChatGPT 状态，请检查网络后重试。');
    }
  }, [request, authHeaders, onEligibility]);
  useEffect(() => {
    if (active) void read();
    return () => { epoch.current++; };
  }, [active, read]);
  useEffect(() => { if (!guide) setStage(1); }, [guide]);
  async function run(action: () => Promise<void>) {
    if (lock.current || !active) return;
    lock.current = true;
    setBusy(true); setError(''); setMessage('');
    try { await action(); }
    catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) setError(e instanceof Error && e.name === 'Error' ? e.message : '操作结果未确认，请重新读取连接状态后再试。');
    } finally { lock.current = false; setBusy(false); }
  }
  async function registration() {
    const response = await request(path + '/registration', { headers: authHeaders(), signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('下载失败，请重新读取连接状态。');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url; link.download = 'orbit-chatgpt-registration.json'; link.click();
    URL.revokeObjectURL(url);
    setMessage('请把命令中的文件名替换为下载文件的完整路径。');
  }
  async function post(action: 'import' | 'disconnect', body: unknown) {
    const response = await request(path + '/' + action, {
      method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      if (action === 'disconnect') throw new Error('无法断开连接，请重新读取状态。');
      const detail = await response.json().catch(() => null);
      const reason = typeof detail?.error === 'string' ? detail.error : '';
      if (/HTTPS|loopback/.test(reason)) throw new Error('请在 HTTPS 站点或本机页面导入授权文件。');
      if (/注册身份|身份不匹配/.test(reason)) throw new Error('账号或注册信息不匹配。请返回上一步，使用原账号和下载的注册信息重新授权。');
      if (/仅登录权限/.test(reason)) throw new Error('当前授权仅允许登录。请重新运行助手并允许模型调用。');
      if (response.status >= 500 || /签名|公钥|timeout|fetch failed/i.test(reason))
        throw new Error('无法验证授权签名，请检查服务器到授权服务的网络连接，再重试导入。');
      throw new Error('授权验证失败，请核对账号和有效期，或返回上一步重新授权。');
    }
    const value = await response.json();
    window.dispatchEvent(new Event('orbit:provider-update'));
    return value;
  }
  async function importFile(file: File) {
    if (file.size > 65536 || !file.size) throw new Error('请选择不超过 64 KB 的授权文件。');
    // Never render JSON parser errors: they can quote the credential itself.
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { throw new Error('文件无法解析，请选择助手生成的 JSON 授权文件。'); }
    if (![data?.access_token, data?.id_token, data?.refresh_token, data?.client_id].every(value => typeof value === 'string' && value)) throw new Error('这不是完整授权文件，请选择 orbit-chatgpt-import.json。');
    const result: Status = await post('import', data);
    if (!result.connected) throw new Error('连接未确认，请重新读取状态。');
    setStatus(result);
    setSetup('imported');
  }
  const feedback = <>{message && <p role="status">{message}</p>}{error && <div role="alert">{error}
    <Button variant="quiet" disabled={busy} onClick={() => void read()}>重新读取状态</Button></div>}</>;
  return <>
    <SettingsDetail label="ChatGPT" value={status ? status.connected ? '已连接' : status.eligible ? '未连接' : '未开放' : error ? '读取失败' : '读取中…'}>
      <div id="setting-ai-1xetp3u" tabIndex={-1} className="settings-stack">
        <p className="settings-help">{status?.connected ? status.email || '使用 ChatGPT 个人套餐' : status?.eligible ? '使用你的 ChatGPT 套餐手动对话。' : status ? '此账号尚未开放试点。' : ''}</p>
        {status?.eligible && <div className="settings-actions">
          <Button variant={status.connected ? 'secondary' : 'primary'} disabled={busy} onClick={() => { setError(''); setMessage(''); setSetup('authorize'); }}>{status.connected ? '重新授权' : '连接 ChatGPT'}</Button>
          {status.connected && <Button variant="danger" disabled={busy} onClick={async () => {
            if (!await confirm('断开 ChatGPT 后，使用此连接的模型将不可用。需要时可以重新授权。是否继续？')) return;
            void run(async () => {
              const result = await post('disconnect', {});
              setMessage(result.message);
              setStatus(undefined);
              await read();
            });
          }}>断开连接</Button>}
        </div>}
        {!guide && feedback}
        <ExternalLink className="settings-external-row" href="https://chatgpt.com/#settings" target="_blank" rel="noopener noreferrer">管理 ChatGPT 套餐使用与应用访问<ArrowUpRight size={16} aria-hidden="true"/></ExternalLink>
      </div>
    </SettingsDetail>
    <Dialog title="连接 ChatGPT" open={guide} busy={busy} onOpenChange={open => { if (!open && !busy) setSetup(null); }}
      footer={<>
        <Button disabled={busy} onClick={() => stage === 2 ? setStage(1) : setSetup(null)}>{stage === 2 ? '上一步' : '取消'}</Button>
        {status?.eligible && (stage === 1 ?
          <Button variant="primary" disabled={busy} onClick={() => { setStage(2); setMessage(''); setError(''); }}>已有授权文件</Button> :
          <FilePicker label="导入授权文件" accept="application/json,.json" disabled={busy}
            renderTrigger={choose => <Button loading={busy} variant="primary" onClick={choose}>导入授权文件</Button>}
            onFile={file => void run(() => importFile(file))}/>)}
      </>}>
      <div className="ai-guide-body">
        {status?.eligible ? <>
          <Badge tone="brand">第 {stage} 步 / 共 3 步</Badge>
          {stage === 1 ? <>
            <strong>本人授权</strong>
            <p>在装有 Orbit 源码的电脑上，进入项目目录运行下面的命令。在系统浏览器核对 ChatGPT 账号并同意授权。手机上可先用电脑完成这一步。</p>
            {status.clientId && <><p>重新授权时，先下载注册信息，再把命令中的文件名换成下载文件的完整路径。</p>
              <Button disabled={busy} onClick={() => void run(registration)}>下载重新授权信息</Button></>}
            <div className="ai-guide-command"><code>{command}</code><CopyButton text={command} label="复制授权命令"/></div>
            <p>已经有助手生成的授权文件？直接进入下一步。</p>
          </> : <>
            <strong>导入并验证</strong>
            <p>选择助手提示位置的 <code>orbit-chatgpt-import.json</code>。请使用 HTTPS 或本机页面，勿将文件发送给他人。</p>
            <p>{status.connected ? '导入会更新当前账号的授权。' : ''}验证后可查看推荐配置，确认前不会修改模型。成功后请删除传输副本。</p>
          </>}
        </> : <p>{status ? '仅已开放的 Orbit 账号可以连接 ChatGPT。' : !error && '正在检查账号权限…'}</p>}
        {feedback}
      </div>
    </Dialog>
  </>;
}
