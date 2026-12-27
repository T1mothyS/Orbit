import { localMinute } from '../display';
import {SettingsDetail} from '../SettingsDetail';
import { useCallback,useEffect,useRef,useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { AccordionItem,Button,CodeBlock,CopyButton,InlineNotice,StatusIndicator,Switch } from '../../../ui';
import { SettingRow,SettingSection,SettingsGroup } from "../SettingFields";
import { useSettingsConfirm } from '../SettingsConfirm';
import { useClearSensitive,useSettingsActive,useSettingsFeedback,useSettingsRequest,useSettingsState } from '../SettingsState';
import type { DailyReportTokenStatus,SettingsAuthHeaders } from '../types';
interface DailyReportCloudContextEnvelope {
    version: number;
    context: Record<string, unknown>;
    createdAt: string | null;
    updatedAt: string | null;
    readFailed: boolean;
}
type DailyReportSource = 'local' | 'cloud';
interface DailyReportDeliveryPolicy {
    sources: DailyReportSource[];
    updatedAt: string | null;
}
export function DailyReportSettings({authHeaders}:{authHeaders:SettingsAuthHeaders}) {
    const settingsFetch = useSettingsRequest();
    const { request: write } = useSettingsState();
    const feedback = useSettingsFeedback();
    const confirm = useSettingsConfirm(), active = useSettingsActive();
    const [dailyReportStatus, setDailyReportStatus] = useState<DailyReportTokenStatus | null>(null);
    const [dailyReportToken, setDailyReportToken] = useState('');
    useClearSensitive(() => setDailyReportToken(''));
    const [dailyReportBusy, setDailyReportBusy] = useState<'generate' | 'revoke' | null>(null);
    const [loadingToken, setLoadingToken] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [dot, setDot] = useState(false);
    const [deliveryPolicy, setDeliveryPolicy] = useState<DailyReportDeliveryPolicy | null>(null);
    const [deliverySources, setDeliverySources] = useState<DailyReportSource[]>(['local']);
    const [deliveryPolicyBusy, setDeliveryPolicyBusy] = useState(false);
    const [deliveryPolicyError, setDeliveryPolicyError] = useState('');
    const [deliverySaveError, setDeliverySaveError] = useState('');
    const deliveryLock = useRef(false);
    const loadDailyReportStatus = useCallback(async () => {
        setLoadingToken(true);
        setLoadError('');
        try {
            const response = await settingsFetch('/api/integrations/daily-report-token', { headers: authHeaders() });
            if (!response.ok)
                throw new Error('读取令牌状态失败');
            const result = await response.json();
            setDailyReportStatus(result.status);
        }
        catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") return;
            setLoadError('日报令牌状态加载失败，请重试。');
        } finally {
            setLoadingToken(false);
        }
    }, [authHeaders, settingsFetch]);
    const loadDeliveryPolicy = useCallback(async () => {
        setDeliveryPolicyError('');
        try {
            const response = await settingsFetch('/api/daily-report/delivery-policy', { headers: authHeaders() });
            const result = await response.json();
            if (!response.ok)
                throw new Error(result?.error || '读取日报来源设置失败');
            const sources = Array.isArray(result.sources)
                ? result.sources.filter((source: unknown): source is DailyReportSource => source === 'local' || source === 'cloud')
                : ['local'];
            setDot(result.dot === true);
            setDeliveryPolicy({ sources, updatedAt: result.updatedAt || null });
            setDeliverySources(sources);
        }
        catch (error: any) {
            if (error?.name === "AbortError") return;
            setDeliveryPolicyError(error?.message || '日报来源设置加载失败，请重试。');
        }
    }, [authHeaders, settingsFetch]);
    const updateReportToken = async (action: 'generate' | 'revoke') => {
        if (dailyReportBusy || loadingToken || loadError || !dailyReportStatus) return;
        if (action === 'revoke' || dailyReportStatus.active) {
            const approved = await confirm(action === 'revoke' ? {
                title: '撤销日报令牌？',
                description: '使用当前令牌的外部工具将无法读取日程、邮箱摘要或发布日报。',
                confirmLabel: '撤销令牌',
            } : {
                title: '轮换日报令牌？',
                description: '生成新令牌后，旧令牌会立即失效。已接入的外部工具需要更新令牌。',
                confirmLabel: '轮换令牌',
            });
            if (!approved) return;
        }
        setDailyReportBusy(action);
        const fallback = action === 'revoke' ? '撤销令牌失败' : '生成令牌失败';
        try {
            const response = await settingsFetch('/api/integrations/daily-report-token', {
                method: action === 'revoke' ? 'DELETE' : 'POST',
                headers: authHeaders(),
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || fallback);
            setDailyReportToken(result.token || '');
            setDailyReportStatus(result.status);
            feedback.success(action === 'revoke' ? '日报令牌已撤销' : '日报令牌已生成，请立即复制保存');
        } catch (error) {
            feedback.error(error instanceof Error ? error.message : fallback);
        } finally {
            setDailyReportBusy(null);
        }
    };
    const toggleDeliverySource = async (source: DailyReportSource, enabled: boolean) => {
        if (!deliveryPolicy || deliveryLock.current || enabled === deliveryPolicy.sources.includes(source)) return;
        deliveryLock.current = true;
        const next = (['local', 'cloud'] as const).filter(item => item === source ? enabled : deliveryPolicy.sources.includes(item));
        setDeliverySources(next);
        setDeliveryPolicyBusy(true);
        setDeliverySaveError('');
        try {
            const response = await write('/api/daily-report/delivery-policy', {
                method: 'PUT',
                headers: { ...authHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ sources: next }),
            });
            const result = await response.json();
            if (!response.ok)
                throw new Error(result?.error || '保存日报来源设置失败');
            const sources = Array.isArray(result.sources)
                ? result.sources.filter((source: unknown): source is DailyReportSource => source === 'local' || source === 'cloud')
                : [];
            setDeliveryPolicy({ sources, updatedAt: result.updatedAt || null });
            setDeliverySources(sources);
            feedback.success('日报来源接收设置已保存');
        }
        catch (error: any) {
            setDeliverySources(deliveryPolicy.sources);
            setDeliverySaveError(error?.message || '保存日报来源设置失败，请重试。');
        }
        finally {
            deliveryLock.current = false;
            setDeliveryPolicyBusy(false);
        }
    };
    useEffect(() => {
        if (active) { void loadDailyReportStatus(); void loadDeliveryPolicy(); }
    }, [active, loadDailyReportStatus, loadDeliveryPolicy]);
    const tokenReady = !loadingToken && !loadError && dailyReportStatus;
    return (<SettingSection id="daily-report" bare title="日报集成" hideTitle>
      <div className="settings-group-stack settings-report-integration-groups" data-delivery-active={active || undefined}>
      <SettingsGroup id="setting-daily-report-16vp9eg" title="接收与转发">
          {deliveryPolicyError && <div className="settings-status settings-card-body" role="alert"><strong className="settings-error-text">{deliveryPolicyError}</strong><Button variant="secondary" onClick={() => void loadDeliveryPolicy()}>重试来源设置</Button></div>}
          {!deliveryPolicy && !deliveryPolicyError && <p className="settings-help" role="status">加载来源接收设置中…</p>}
      {!dot && <SettingRow compact label="接收并转发本地日报">
        <Switch label="接收并转发本地日报" checked={deliverySources.includes('local')} disabled={!deliveryPolicy || deliveryPolicyBusy} onCheckedChange={value => toggleDeliverySource('local', Boolean(value))}/>
      </SettingRow>}
      <SettingRow compact label={dot ? '接收日报' : '接收并转发 Cloud 日报'}>
        <Switch label={dot ? '接收日报' : '接收并转发 Cloud 日报'} checked={deliverySources.includes('cloud')} disabled={!deliveryPolicy || deliveryPolicyBusy} onCheckedChange={value => toggleDeliverySource('cloud', Boolean(value))}/>
      </SettingRow>
      <div className="settings-stack">
          {(deliverySaveError || deliveryPolicy) && <div className="settings-delivery-status">
            {deliverySaveError && <InlineNotice tone="danger" title={deliverySaveError} />}
            {!dot && deliveryPolicy && <p className="settings-note">当前选择：{deliveryPolicy.sources.length ? deliveryPolicy.sources.map(source => source === 'local' ? '本地' : 'Cloud').join('、') : '不接收任何来源'}。<br/>最近保存　{deliveryPolicy.updatedAt ? localMinute(deliveryPolicy.updatedAt) : '尚未保存'}。</p>}
          </div>}
      </div>
      {dot && deliverySources.includes('local') && <SettingRow label="本地日报">
        <Switch label="本地日报" checked disabled={deliveryPolicyBusy} onCheckedChange={() => toggleDeliverySource('local', false)}/>
      </SettingRow>}
      {dot && dailyReportStatus?.active && <SettingRow label="撤销旧工具授权" tone="danger" disabled={Boolean(dailyReportBusy)} onPress={() => void updateReportToken('revoke')} />}
      {!dot && <SettingsDetail label="外部工具授权"  description="管理日报令牌与接入步骤"
        value={loadingToken ? '读取中…' : loadError ? '读取失败' : dailyReportStatus?.active ? '已启用' : dailyReportStatus?.exists ? '已撤销' : '未生成'}>
        <div id="setting-daily-report-mnulcn" tabIndex={-1}>
        <p className="settings-help">轮换或撤销令牌可能导致已接入的工具失去访问权限。</p>
        <div className="settings-card-body settings-card-summary">
          <div className="settings-card-copy">
            <h3>日报令牌</h3>
            <p className="settings-help">授权外部工具读取日报所需信息并发布日报</p>
          </div>
          <StatusIndicator role="status" tone={loadError ? 'danger' : tokenReady && tokenReady.active ? 'success' : 'neutral'}
            label={loadingToken ? '加载中…' : loadError ? '读取失败' : dailyReportStatus?.active ? '已启用' : dailyReportStatus?.exists ? '已撤销' : '尚未生成'} />
        </div>
        {loadError && <div className="settings-card-body settings-card-summary settings-card-divider">
          <p className="orbit-inline-error" role="alert">{loadError}</p>
          <Button variant="quiet" tone="brand" onClick={() => void loadDailyReportStatus()}>重试令牌状态</Button>
        </div>}
        {tokenReady && <>
          {tokenReady.prefix && <SettingRow label="令牌前缀" mono value={`${tokenReady.prefix}…`} />}
          {(tokenReady.lastUsedAt || tokenReady.active) && <SettingRow label="最近使用"
            value={tokenReady.lastUsedAt ? localMinute(tokenReady.lastUsedAt) : '尚未使用'} />}
          {active && dailyReportToken && <div className="settings-card-body settings-card-divider">
            <div className="settings-token-once">
              <strong>只显示一次</strong>
              <span>离开此页后无法再次查看明文。请复制并安全保存。</span>
              <CodeBlock label="日报发布令牌" code={dailyReportToken} selectable copyLabel="复制令牌" copyTooltip="复制令牌"
                onCopied={ok => ok ? feedback.success('令牌已复制') : feedback.error('自动复制失败，请手动选择令牌')} />
            </div>
          </div>}
          <SettingRow label={tokenReady.active ? '轮换令牌' : '生成令牌'} tone={tokenReady.active ? 'default' : 'brand'}
            trailingIcon={tokenReady.active ? <RefreshCw size={18} /> : undefined} loading={dailyReportBusy === 'generate'} disabled={Boolean(dailyReportBusy)}
            onPress={() => void updateReportToken('generate')} />
          {tokenReady.active && <SettingRow label="撤销令牌" tone="danger" chevron={false} loading={dailyReportBusy === 'revoke'} disabled={Boolean(dailyReportBusy)}
            onPress={() => void updateReportToken('revoke')} />}
        </>}
          <div className="settings-inline-accordion">
            <AccordionItem
              title="正式切换步骤"
              subtitle="Cloud 授权、Shadow 校验与正式启用流程"
              actions={<CopyButton
                text={`${window.location.origin}/mcp`}
                label="复制 MCP 地址"
                tooltip="复制 MCP 地址"
                onCopied={ok => ok ? feedback.success('MCP 地址已复制') : feedback.error('自动复制失败，请手动复制')}
              />}
            >
              <ol>
                <li>在 Work Cloud 中授权当前生产环境的 <code className="settings-guide-inline-code">{window.location.origin}/mcp</code>。</li>
                <li>先用 <code className="settings-guide-inline-code">dry_run:true</code> 完成至少三个日期的 Shadow，并确认媒体和结构通过。</li>
                <li>确认无误后，定时任务改用 <code className="settings-guide-inline-code">dry_run:false</code>；返回 <code className="settings-guide-inline-code">PUBLISHED</code> 才代表已写入生产服务器。</li>
                <li>回到这里开启 Cloud 接收，等待保存提示。需要双跑时保留本地接收。</li>
              </ol>
            </AccordionItem>
          </div>
      </div></SettingsDetail>}
      </SettingsGroup>
      </div>
    </SettingSection>);
}
