import {SettingsDetail} from '../SettingsDetail';
import { useCallback,useEffect,useState } from 'react';
import {ArrowUpRight, RefreshCw} from 'lucide-react';
import { Button,ExternalLink,IconButton,Input,PasswordInput,Tooltip } from '../../../ui';
import { SettingRow,SettingSection,SettingsGroup } from "../SettingFields";
import { sensitiveEndpoint,useClearSensitive,useSettingsActive,useSettingsDirty,useSettingsFeedback,useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';
import { CapabilitySettings } from './CapabilitySettings';
import { ChatGPTSettings } from './ChatGPTSettings';
import { ModelSettings } from './ModelSettings';
import { AiUsagePricingSettings } from './AiUsagePricingSettings';
import { HomeAiSettings } from './HomeAiSettings';
import { ByokSettings } from './ByokSettings';
import { SearchSettings } from './SearchSettings';
import { AiRoutingSettings } from './AiRoutingSettings';
import type { SetupProps } from './AiQuickSetup';
import { ConversationModelSettings } from './ConversationModelSettings';
interface LoginStatus {
    isLoggedIn: boolean;
    checking: boolean;
    hasApiKey?: boolean;
    usingSharedApi?: boolean;
    apiKey?: string;
    error?: string;
}
export function AiSettings({ authHeaders, isAdmin = false }: {
    authHeaders: SettingsAuthHeaders;
    isAdmin?: boolean;
}) {
    const [setup, setSetup] = useState<SetupProps['setup']>(null);
    const [eligible, setEligible] = useState<boolean>();
    const settingsFetch = useSettingsRequest();
    const active = useSettingsActive();
    useEffect(() => { if (!active) setSetup(null); }, [active]);
    const feedback = useSettingsFeedback();
    // ---------- 当前账号的 AI 凭据 ----------
    const [showEnvConfig, setShowEnvConfig] = useState(false);
    const [envConfig, setEnvConfig] = useState({
        apiKey: '',
        baseUrl: '',
    });
    const [savedBaseUrl,setSavedBaseUrl]=useState('');
    const sensitiveUrl = sensitiveEndpoint(envConfig.baseUrl, savedBaseUrl);
    useSettingsDirty('credential:ai', showEnvConfig && (!!envConfig.apiKey || sensitiveUrl));
    useClearSensitive(() => { setEnvConfig(current => ({ apiKey: '', baseUrl: sensitiveUrl ? savedBaseUrl : current.baseUrl })); });
    useSettingsDirty('ai-key',showEnvConfig && (!!envConfig.apiKey || envConfig.baseUrl.trim()!==savedBaseUrl.trim()));
    const [savingEnv, setSavingEnv] = useState(false);
    const [loadingConfig, setLoadingConfig] = useState(false);
    const invalidKey=/[^\x21-\x7e]/.test(envConfig.apiKey.trim());
    const [loginStatus, setLoginStatus] = useState<LoginStatus>({
        isLoggedIn: false,
        checking: true,
    });
    // 仅在编辑时加载保存的地址。接口不返回密钥。
    const loadUserApiKey = useCallback(async () => {
        setLoadingConfig(true);
        try {
            const res = await settingsFetch('/api/user-api-key', { headers: authHeaders() });
            if (!res.ok)
                throw new Error('无法读取 AI 配置');
            const data = await res.json();
            setEnvConfig({ apiKey: '', baseUrl: data.baseUrl || '' });setSavedBaseUrl(data.baseUrl || '');
            return true;
        }
        catch (error) {
            if (!(error instanceof DOMException && error.name === 'AbortError')) feedback.error('无法读取 AI 配置，请重试');
            return false;
        }
        finally {
            setLoadingConfig(false);
        }
    }, [authHeaders, feedback, settingsFetch]);
    const checkLoginStatus = useCallback(async () => {
        setLoginStatus(prev => ({ ...prev, checking: true }));
        try {
            const res = await settingsFetch('/api/check-login', {
                headers: authHeaders(),
                signal: AbortSignal.timeout(5000),
            });
            if (res.ok) {
                const data = await res.json();
                setLoginStatus({
                    isLoggedIn: data.isLoggedIn ?? false,
                    checking: false,
                    hasApiKey: data.hasApiKey,
                    usingSharedApi: data.usingSharedApi,
                    apiKey: data.apiKey,
                    error: data.error,
                });
            }
            else {
                setLoginStatus({ isLoggedIn: false, checking: false });
            }
        }
        catch (e: any) {
            if (e.name === 'AbortError') return;
            if (e.name === 'TimeoutError') {
                setLoginStatus({ isLoggedIn: false, checking: false, error: '检查超时，请重试' });
            }
            else {
                setLoginStatus({ isLoggedIn: false, checking: false, error: '无法连接服务器' });
            }
        }
    }, [authHeaders, settingsFetch]);
    // 验证 API Key 可用性
    const [verifying, setVerifying] = useState(false);
    const verifyApiKey = useCallback(async () => {
        setVerifying(true);
        try {
            const res = await settingsFetch('/api/verify-api-key', {
                method: 'POST',
                headers: authHeaders(),
                signal: AbortSignal.timeout(90000)
            });
            const data = await res.json();
            if (data.verification==='generation'&&data.authenticationVerified===true&&data.valid) {
                feedback.success('WorkBuddy 对话连接验证通过，模型：'+data.model);
            }
            else if (data.valid) {
                if (data.quotaExhausted) {
                    // Key 有效但额度用完
                    feedback.warning('API Key 有效，但额度已用完。请前往 CodeBuddy 控制台购买额度。');
                }
                else {
                    feedback.warning('已读取模型目录，尚未验证对话连接；请刷新页面后重试。');
                }
            }
            else {
                feedback.error(data.error || 'API Key 验证失败');
            }
        }
        catch (e: any) {
            if (e.name === 'TimeoutError') {
                feedback.error('验证超时，请检查网络连接后重试');
            }
            else {
                feedback.error('验证失败：' + (e.message || '未知错误'));
            }
        }
        finally {
            setVerifying(false);
        }
    }, [authHeaders]);
    const saveEnvConfig = async () => {
        if (!envConfig.apiKey.trim()) {
            feedback.warning('请输入 API Key');
            return;
        }
        if(invalidKey){feedback.error('粘贴内容包含中文、空白或控制字符，请核对原始 Key。');return;}
        setSavingEnv(true);
        try {
            const response = await settingsFetch('/api/user-api-key', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders() },
                body: JSON.stringify({
                    apiKey: envConfig.apiKey.trim(),
                    baseUrl: envConfig.baseUrl.trim() || undefined,
                }),
            });
            const data = await response.json();
            if (data.success) {
                feedback.success('API Key 保存成功！');
                setShowEnvConfig(false);
                setEnvConfig({ apiKey: '', baseUrl: '' });
                await checkLoginStatus();
            }
            else {
                feedback.error(data.error || '保存失败');
            }
        }
        catch (error: any) {
            feedback.error(error?.message || '保存失败');
        }
        finally {
            setSavingEnv(false);
        }
    };
    useEffect(() => { if (active) void checkLoginStatus(); }, [active, checkLoginStatus]);
    return (<SettingSection id="ai" bare title="AI 设置" description="选择对话、首页推荐和日程使用的模型。">
      <div className="settings-group-stack">
        <SettingsGroup title="模型选择">
          <ConversationModelSettings eligible={eligible} authHeaders={authHeaders} setup={setup} setSetup={setSetup} />
          <AiRoutingSettings authHeaders={authHeaders} />
        </SettingsGroup>
        <SettingsGroup title="账号与连接">
          <SettingsDetail label="WorkBuddy" value={loginStatus.checking ? '检查中…' : loginStatus.isLoggedIn ? '已配置' : '未连接'}>
            <SettingRow compact label="AI 连接状态" description={loginStatus.checking ? undefined :
              loginStatus.error || (loginStatus.usingSharedApi ? '使用管理员提供的连接。' : loginStatus.hasApiKey ? '使用个人密钥。' : undefined)}>
              <div className="settings-connection-actions">
                <Button variant="secondary" loading={verifying} disabled={loginStatus.checking || savingEnv} onClick={verifyApiKey}>测试连接</Button>
                <Tooltip content="刷新状态">
                  <IconButton variant="quiet" label="刷新状态" disabled={loginStatus.checking || verifying || savingEnv}
                    onClick={() => void checkLoginStatus()}><RefreshCw size={16}/></IconButton>
                </Tooltip>
              </div>
            </SettingRow>
            <ModelSettings authHeaders={authHeaders}/>
            <div id="setting-ai-8qd2c6" tabIndex={-1}>
              {!showEnvConfig ? <SettingRow label="个人 API Key" id="settings-workbuddy-edit"
                description="从 WorkBuddy 复制你的密钥，用于连接当前账号。"
                aria-label={loginStatus.hasApiKey && !loginStatus.usingSharedApi ? '修改 API Key' : '配置 API Key'}
                value={loginStatus.hasApiKey && !loginStatus.usingSharedApi ? '修改' : '配置'}
                loading={loadingConfig} disabled={savingEnv}
                onPress={async () => { if (await loadUserApiKey()) setShowEnvConfig(true); }}/>
              : <div className="settings-credential-form">
                <label className="settings-field-label" htmlFor="settings-api-key">API Key（必填）</label>
                <PasswordInput id="settings-api-key" className="settings-monospace" value={envConfig.apiKey} onChange={(event) => setEnvConfig(prev => ({ ...prev, apiKey: String(event.target.value) }))} placeholder={loginStatus.hasApiKey ? '输入新的 API Key 以覆盖当前配置' : '输入 API Key'} autoComplete="new-password" disabled={savingEnv} aria-invalid={invalidKey||undefined} aria-describedby={invalidKey?'settings-api-key-error':undefined}/>
                {invalidKey&&<p id="settings-api-key-error" role="alert">粘贴内容包含中文、空白或控制字符，请核对原始 Key。</p>}
                <label className="settings-field-label" htmlFor="settings-base-url">Base URL（可选）</label>
                <Input id="settings-base-url" value={envConfig.baseUrl} onChange={(event) => setEnvConfig(prev => ({ ...prev, baseUrl: String(event.target.value) }))} placeholder="https://api.codebuddy.cn" disabled={savingEnv}/>
                <div className="settings-actions">
                  <Button onClick={saveEnvConfig} loading={savingEnv} disabled={invalidKey} variant="primary">保存 API Key</Button>
                  <Button variant="quiet" disabled={savingEnv} onClick={() => { setShowEnvConfig(false); setEnvConfig({ apiKey: '', baseUrl: '' }); }}>取消</Button>
                </div>
              </div>}
            </div>
            <ExternalLink className="settings-external-row" href="https://www.workbuddy.cn/profile/keys" target="_blank" rel="noopener noreferrer">
              打开 WorkBuddy API 管理 <ArrowUpRight size={16} aria-hidden="true"/>
            </ExternalLink>
        </SettingsDetail>
          <ChatGPTSettings onEligibility={setEligible} authHeaders={authHeaders} setup={setup} setSetup={setSetup}/>
          <ByokSettings authHeaders={authHeaders} />
        </SettingsGroup>
        <SettingsGroup title="功能">
          <HomeAiSettings authHeaders={authHeaders}/>
          <SearchSettings authHeaders={authHeaders} isAdmin={isAdmin}/>
          <SettingsDetail label="模型能力测试" value="图片与工具">
            <CapabilitySettings authHeaders={authHeaders}/>
          </SettingsDetail>
        </SettingsGroup>
        <SettingsGroup id="ai-usage-pricing" title="用量与定价">
          <AiUsagePricingSettings authHeaders={authHeaders}/>
        </SettingsGroup>
      </div>
    </SettingSection>);
}
