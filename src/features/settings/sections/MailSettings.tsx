import {SettingsDetail} from '../SettingsDetail';
import { useCallback,useEffect,useState } from 'react';
import { Button,Input,PasswordInput,Switch } from '../../../ui';
import { SettingRow,SettingSection } from "../SettingFields";
import { useSettingsConfirm } from '../SettingsConfirm';
import { useClearSensitive,useSettingsDirty,useSettingsActive, useSettingsFeedback,useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders,UserMailAccountStatus } from '../types';
export function MailSettings({ authHeaders }: {
    authHeaders: SettingsAuthHeaders;
}) {
    const settingsFetch = useSettingsRequest(), active = useSettingsActive();
    const feedback = useSettingsFeedback();
    const confirm = useSettingsConfirm();
    const [mailAccount, setMailAccount] = useState<UserMailAccountStatus | null>(null);
    const [mailUsername, setMailUsername] = useState('');
    const [mailAuthCode, setMailAuthCode] = useState('');
    const [mailEnabled, setMailEnabled] = useState(true);
    const [action, setAction] = useState<'save' | 'test' | 'remove' | null>(null);
    useSettingsDirty('credential:mail', !!mailAuthCode);
    useClearSensitive(() => setMailAuthCode(''));
    const [savedMail,setSavedMail]=useState('');
    const dirty = !!mailAccount && (!!mailAuthCode || JSON.stringify([mailUsername,mailEnabled]) !== savedMail);
    useSettingsDirty('mail',dirty);
    const [loadError, setLoadError] = useState('');
    const loadUserMailAccount = useCallback(async () => {
        setLoadError('');
        try {
            const response = await settingsFetch('/api/user-mail-account', { headers: authHeaders() });
            if (response.status === 429) {
                setLoadError('请求频繁，请稍后再试');
                return;
            }
            if (!response.ok) throw new Error('读取邮箱配置失败');
            const result = await response.json();
            const account = result.account as UserMailAccountStatus;
            setMailAccount(account);
            setMailUsername(account.username || '');
            setMailEnabled(account.configured ? account.enabled : true); setSavedMail(JSON.stringify([account.username || '',account.configured ? account.enabled : true]));
        }
        catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") return;
            setLoadError('请检查网络后重试');
        }
    }, [authHeaders, settingsFetch]);
    const saveUserMailAccount = async () => {
        if (!mailUsername.trim())
            return feedback.warning('请输入 QQ 邮箱账号');
        setAction('save');
        try {
            const body: Record<string, unknown> = {
                username: mailUsername.trim(),
                enabled: mailEnabled,
            };
            if (mailAuthCode.trim())
                body.authCode = mailAuthCode.trim();
            const response = await settingsFetch('/api/user-mail-account', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', ...authHeaders() },
                body: JSON.stringify(body),
            });
            const result = await response.json();
            if (!response.ok)
                throw new Error(result.error || '保存 QQ 邮箱配置失败');
            setMailAccount(result.account);
            setMailUsername(result.account.username || '');
            setMailEnabled(!!result.account.enabled);setSavedMail(JSON.stringify([result.account.username || '',!!result.account.enabled]));
            setMailAuthCode('');
            feedback.success('QQ 邮箱配置已保存');
        }
        catch (error: any) {
            feedback.error(error?.message || '保存 QQ 邮箱配置失败');
        }
        finally {
            setAction(null);
        }
    };
    const deleteUserMailAccount = async () => {
        if (!await confirm({
            title: '删除 QQ 邮箱配置？',
            description: '删除后，日报将无法读取此 QQ 邮箱的未读摘要。',
            confirmLabel: '删除配置',
        }))
            return;
        setAction('remove');
        try {
            const response = await settingsFetch('/api/user-mail-account', { method: 'DELETE', headers: authHeaders() });
            const result = await response.json();
            if (!response.ok)
                throw new Error(result.error || '删除 QQ 邮箱配置失败');
            setMailAccount(result.account);
            setMailUsername('');
            setMailAuthCode('');
            setMailEnabled(true);setSavedMail(JSON.stringify(['',true]));
            feedback.success('QQ 邮箱配置已删除');
        }
        catch (error: any) {
            feedback.error(error?.message || '删除 QQ 邮箱配置失败');
        }
        finally {
            setAction(null);
        }
    };
    const testUserMailAccount = async () => {
        setAction('test');
        try {
            const response = await settingsFetch('/api/user-mail-account/test', { method: 'POST', headers: authHeaders() });
            const result = await response.json();
            if (!response.ok)
                throw new Error(result.error || 'QQ 邮箱测试失败');
            const mailResult = result.result;
            if (mailResult?.status === 'OK') {
                feedback.success(`QQ 邮箱读取成功，发现 ${mailResult.unreadCount || 0} 封未读邮件`);
            }
            else {
                feedback.warning(mailResult?.error || 'QQ 邮箱暂时不可用');
            }
        }
        catch (error: any) {
            feedback.error(error?.message || 'QQ 邮箱测试失败');
        }
        finally {
            setAction(null);
        }
    };
    useEffect(() => { if (active && !mailAccount) void loadUserMailAccount(); }, [active, mailAccount, loadUserMailAccount]);
    const disabled = !!action || !mailAccount || !!loadError;
    return (<SettingSection id="mail" title="QQ 邮箱">
      {loadError && <div className="settings-mail-retry" role="alert">
        <span>{loadError}</span>
        <Button variant="quiet" aria-label="重试邮箱设置" onClick={loadUserMailAccount}>重试</Button>
      </div>}
      <SettingsDetail triggerId="setting-mail-89jpyf" label="邮箱账号" description="使用客户端授权码读取未读摘要，保留原邮件状态。" value={loadError ? '读取失败' : !mailAccount ? '读取中…' : dirty ? '未保存' : mailAccount.configured ? mailAccount.enabled ? '已启用' : '已停用' : '尚未配置 QQ 邮箱。'}>
      <SettingRow label="QQ 邮箱账号" htmlFor="settings-mail-username"><Input id="settings-mail-username" value={mailUsername} onChange={(event) => setMailUsername(String(event.target.value))} autoComplete="email" placeholder="例如：name@qq.com" disabled={disabled}/></SettingRow>
      <SettingRow label="客户端授权码" htmlFor="settings-mail-auth-code" description="在 QQ 邮箱中开启 IMAP 并获取客户端授权码。"><div className="settings-inline-save settings-inline-save--credential"><PasswordInput id="settings-mail-auth-code" value={mailAuthCode} onChange={(event) => setMailAuthCode(String(event.target.value))} autoComplete="new-password" placeholder={mailAccount?.configured ? '留空表示沿用已保存授权码' : '首次保存必须填写'} disabled={disabled}/></div></SettingRow>
      <SettingRow compact label="启用日报读取" description={mailAccount && !mailAccount.configured ? "保存后生效" : undefined}><Switch label="启用日报读取" checked={mailEnabled} onCheckedChange={value => setMailEnabled(Boolean(value))} disabled={disabled}/></SettingRow>
      {dirty && <div className="settings-actions"><Button variant="primary" loading={action === 'save'} disabled={disabled || !mailAccount?.encryptionConfigured} onClick={saveUserMailAccount}>保存邮箱配置</Button>
        <Button disabled={disabled} onClick={() => {
          setMailUsername(mailAccount?.username || '');
          setMailEnabled(mailAccount?.configured ? mailAccount.enabled : true);
          setMailAuthCode('');
        }}>取消</Button>
      </div>}
      {mailAccount && !mailAccount.encryptionConfigured && <p className="settings-help" role="alert">服务器尚未配置邮箱凭据加密密钥，暂时无法保存。</p>}
      {mailAccount?.configured && <SettingRow label="已保存的账号"
        description={mailAccount.username + (mailAccount.updatedAt ? ' · 更新于 ' + new Date(mailAccount.updatedAt).toLocaleString('zh-CN') : '')}>
        <div className="settings-actions">

          {mailAccount?.configured && <Button variant="secondary" loading={action === 'test'} disabled={disabled} onClick={testUserMailAccount}>测试读取</Button>}
          {mailAccount?.configured && <Button variant="danger" loading={action === 'remove'} disabled={disabled} onClick={deleteUserMailAccount}>删除配置</Button>}
        </div>
      </SettingRow>}
    </SettingsDetail></SettingSection>);
}
