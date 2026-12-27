import { RefreshCw } from 'lucide-react';
import {SettingsDetail} from '../SettingsDetail';
import { useCallback,useEffect,useState } from 'react';
import { Accordion,AccordionItem,Button,Checkbox,IconButton,Switch,Tooltip } from '../../../ui';
import { SettingRow,SettingSection } from "../SettingFields";
import { useSettingsConfirm } from '../SettingsConfirm';
import { useClearSensitive,useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';
interface Summary {
    breakdown?: Record<string, number>;
    counts?: Record<string, number>;
    exclusions?: Record<string, number>;
    issues: Array<{
        sourceId: string;
        code: string;
    }>;
    complete?: boolean;
}
interface Plan extends Summary {
    sourceMappings?: Array<{
        sourceId: string;
        cycleId: string;
        taskId: string;
        derivedSourceIds: string[];
        current: boolean;
        status: string;
        enabled: boolean;
        included: boolean;
    }>;
    planToken: string;
    scopeVersion: string;
    migrationRequired: boolean;
    requiresDeleteConfirmation: boolean;
    operations: Array<{
        sourceId: string;
        action: string;
    }>;
}
interface Status {
    lockStatus?: 'free' | 'active' | 'stale' | 'unknown' | 'maintenance' | 'io-error';
    includeCompleted?: boolean;
    enabled: boolean;
    mode: string;
    confirmedScope?: string;
    verifiedScope?: string;
    scopeVersion: string;
    automationAvailable: boolean;
    writeEnabled: boolean;
    busy: boolean;
    lastSuccess?: string;
    lastError?: string;
    nextAttempt?: number;
    summary?: Summary;
}
const labels: Record<string, string> = { event: '日程', todo: '已排期待办', cycle: '周期实例', pending: '未完成', current_cycle: '当前周期', historical_cycle: '历史周期', cancelled_cycle: '已取消周期', merged_copy: '已归并副本', completed: '已完成', unscheduled: '未排期', derived_cycle: '周期派生副本（去重）', disabled_cycle: '已停用周期', completed_cycle: '已结束周期', outside_scope: '范围外日历', unsupported_type: '不支持的类型', create: '新增', update: '更新', delete: '撤回', unchanged: '无变化', recover: '恢复确认', held: '保留待处理' };
const errors: Record<string, string> = {
    CALDAV_BRIDGE_DISABLED: '服务器尚未开启荣耀日历桥接。', CALDAV_BRIDGE_FORBIDDEN: '此账号未绑定荣耀日历桥接。',
    CALDAV_NETWORK_ERROR: '未收到日历服务的完整响应，请重新预览并核对同步状态。',
    CALDAV_BODY_FAILED: '未能读取完整的日历内容，请稍后重新预览。',
    BRIDGE_MAINTENANCE_MODE: '同步因备份或维护中断，请稍后重新预览，核对已完成的变更。',
    PENDING_RESOURCE_REVIEW: '上次写入的归属或结果仍需核实。本项已暂停，请联系管理员核对日历服务和本地记录。',
    EVENT_TOO_LARGE: '内容过长，请缩短日程说明后重新预览。',
    PENDING_RESOURCE_MISSING: '上次写入结果未确认，暂时查不到该日历项。系统会保留记录，不会重复创建。请稍后重新预览，若仍未恢复，请联系管理员核对。',
    CALDAV_AUTH_FAILED: '日历服务认证失败，请检查服务器凭据。',
    REMOTE_CHANGED: '手机目标资源被外部修改，同步已停止，请检查冲突。', MANUAL_CONFIRMATION_REQUIRED: '本次涉及大量撤回或账本升级，请重新预览并确认。',
    SCOPE_CONFIRMATION_REQUIRED: '同步范围有变化，请先预览并完成一次同步。', PHONE_VERIFICATION_REQUIRED: '请先完成手机核心验证。',
    RESTORE_REVIEW_REQUIRED: '备份恢复后同步已暂停，请重新预览核对。', INCOMPLETE_PROJECTION: '部分项目待处理，尚未完成全量同步。',
    ORPHANED_CYCLE_COPY: '发现缺少权威周期的派生副本，已停止同步；请检查来源映射。',
    SOURCE_SNAPSHOT_INCOMPLETE: '来源读取不完整，已停止同步以保护手机数据。', BRIDGE_BUSY: '同步正在执行，请稍后重试。',
    PREVIEW_CHANGED_OR_BLOCKED: '数据已变化，请重新预览。', BRIDGE_CONTROL_INVALID: '同步控制状态异常，请联系维护者。',
    AMBIGUOUS_ALL_DAY_RANGE: '全天日期范围需要在日程中确认', UNSUPPORTED_RECURRENCE: '暂不支持的重复规则',
    ALARMS_DISABLED: '该项目仅同步显示，手机提醒未启用', PILOT_LIMIT_EXCEEDED: '同步范围超过 500 条安全上限',
};
const explain = (code: string) => errors[code] || `需要检查：${code}`;
export function CaldavSettings({ authHeaders }: {
    authHeaders: SettingsAuthHeaders;
}) {
    const settingsFetch = useSettingsRequest();
    const confirm = useSettingsConfirm();
    const [status, setStatus] = useState<Status | null>(null);
    const [plan, setPlan] = useState<Plan | null>(null);
    const [operation, setOperation] = useState<'preview' | 'sync' | 'automation' | null>(null);
    const busy = Boolean(operation);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [phoneVerified, setPhoneVerified] = useState(false);
    const request = useCallback(async (action: string, body?: object) => {
        const response = await settingsFetch(`/api/integrations/caldav/${action}`, { method: body ? 'POST' : 'GET', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const result = await response.json();
        if (!response.ok)
            throw new Error(explain(result.error || 'CALDAV_BRIDGE_FAILED'));
        return result;
    }, [authHeaders, settingsFetch]);
    const load = useCallback(async () => { try {
        setStatus(await request('status'));
        setError('');
    }
    catch (e) {
        setError((e as Error).message);
        setStatus(null);
    } }, [request]);
    useEffect(() => { void load(); }, [load]);
    const act = async (action: 'preview' | 'sync' | 'automation', body: object) => {
        if (busy) return;
        setOperation(action);
        setError('');
        setMessage('');
        try {
            const result = await request(action, body);
            if (action === 'preview')
                setPlan(result);
            else {
                setPlan(null);
                setMessage(action === 'sync' ? (result.complete ? '本批次已写入 CalDAV，请在手机刷新后检查。' : '有效项目已同步，仍有待处理项目，尚非全量完成。') : '自动同步设置已保存。');
            }
            await load();
        }
        catch (e) {
            setError((e as Error).message);
            setPlan(null);
        }
        finally {
            setOperation(null);
        }
    };
    useClearSensitive(() => setPlan(null));
    const summary = plan || status?.summary;
    const actions: Record<string, number> = {};
    plan?.operations.forEach(op => { actions[op.action] = (actions[op.action] || 0) + 1; });
    return <SettingSection id="caldav" title="荣耀日历同步" description="在荣耀日历查看 Orbit 的安排，编辑仍在 Orbit 进行。">
    {status && <SettingRow compact label="自动同步" description={!status.automationAvailable ? '自动任务尚未获服务器启用。' : !status.enabled && status.verifiedScope !== status.scopeVersion ? '先在同步状态中核对手机显示。' : undefined}>
      <Switch label="自动同步" checked={status.enabled} disabled={busy || (!status.enabled && (!status.automationAvailable || status.confirmedScope !== status.scopeVersion || (!phoneVerified && status.verifiedScope !== status.scopeVersion)))}
        onCheckedChange={enabled => void act('automation', { enabled, scopeVersion: status.scopeVersion, phoneVerified })}/>
    </SettingRow>}
    <SettingsDetail label="同步状态" description="预览变更、刷新状态与核对失败记录"
      value={error || status?.lastError ? '需检查' : !status ? '读取中…' : status.busy ? '同步中' : status.enabled ? '已开启' : '已暂停'}>
      <div id="setting-caldav-ezvd0v" tabIndex={-1}>
      {status && !status.enabled && status.verifiedScope !== status.scopeVersion && <label className="settings-help"><Checkbox checked={phoneVerified} onCheckedChange={setPhoneVerified} label="我已完成手机核心验证"/> 我已完成手机核心验证</label>}
      <div className="settings-status" role="status">
        {status && <span>{status.mode === 'full-one-way' ? '同步所有日历中已排期的事项和周期事务。' : '目前仅同步选定日历。'}</span>}
        <span>{status?.includeCompleted ? '已完成事项可见，不发提醒。' : '已完成事项暂不同步。'}</span>
        {status?.lastSuccess && <span>最近同步：{new Date(status.lastSuccess).toLocaleString('zh-CN')}</span>}
        {status?.nextAttempt && <span>下次重试：{new Date(status.nextAttempt).toLocaleString('zh-CN')}</span>}
        {!status?.busy && (status?.lastError === 'BRIDGE_LOCKED' ? <span>
          {status.lockStatus === 'unknown' || status.lockStatus === 'maintenance' ? '锁归属无法判断，需要维护；当前同步写入被阻塞。' : '本次同步被锁阻塞。'}
          {status.enabled ? '自动同步仍开启，将按下次重试时间检查。' : '自动同步已停用。'}
        </span> : status?.lastError && <span>{status.lastError === 'BRIDGE_LOCK_IO_ERROR' ? '同步锁读写失败，请检查文件权限和磁盘；自动同步已停用。' : explain(status.lastError)}</span>)}
        {error && <span role="alert">{error}</span>}{message && <span>{message}</span>}
      </div>
      <div className="settings-sync-preview">
        <SettingRow label="预览变更" aria-label="预览变更" disabled={!status || busy}
          loading={operation === 'preview'} onPress={() => void act('preview', {})}/>
        <Tooltip content="刷新状态"><IconButton label="刷新状态" variant="quiet" disabled={busy}
          onClick={() => void load()}><RefreshCw size={16}/></IconButton></Tooltip>
      </div>
      {plan && <div className="settings-actions">
        <Button loading={operation === 'sync'} disabled={busy || !status?.writeEnabled} onClick={async () => {
                const count = actions.delete || 0;
                if (await confirm({
                    title: '执行本次同步？',
                    description: `将按预览范围写入荣耀日历，并撤回 ${count} 条手机投影。网页源数据会保留。${plan.migrationRequired ? '本次还会备份并升级同步账本。' : ''}`,
                    confirmLabel: '执行同步',
                }))
                    void act('sync', { planToken: plan.planToken });
            }} variant="primary">确认同步</Button>
      </div>}
      {status && !status.writeEnabled && <p className="settings-help">服务器写入开关尚未开启，目前仅可预览。</p>}
      {summary && <div className="settings-status">
        <strong>{summary.complete ? '内容范围无待处理项' : '存在待处理项，尚未完成全量'}</strong>
        <span>{Object.entries(summary.counts || {}).map(([key, count]) => `${labels[key] || key} ${count}`).join(' · ')}</span>
        <span>状态分布（可重叠）：{Object.entries(summary.breakdown || {}).map(([key, count]) => `${labels[key] || key} ${count}`).join(' · ') || '暂无'}</span>
        <span>排除：{Object.entries(summary.exclusions || {}).map(([key, count]) => `${labels[key] || key} ${count}`).join(' · ') || '无'}</span>
        {plan && <span>本次变更：{Object.entries(actions).map(([key, count]) => `${labels[key] || key} ${count}`).join(' · ') || '无'}</span>}
        {plan?.requiresDeleteConfirmation && <strong>大量撤回已拦截自动执行，请核对预览后手动确认。</strong>}
        {!!(plan?.operations.length || plan?.sourceMappings?.length || summary.issues.length) && <Accordion>
          {!!plan?.operations.length && <AccordionItem title={`查看逐项变更（${plan.operations.length}）`}><ul>{plan.operations.map((op, i) => <li key={i}>{labels[op.action] || op.action} · {op.sourceId}</li>)}</ul></AccordionItem>}
          {!!plan?.sourceMappings?.length && <AccordionItem title={`周期来源映射（${plan.sourceMappings.length}）`}><ul>{plan.sourceMappings.map(item => <li key={item.cycleId}>{item.current ? '当前' : '历史'} · {item.status === 'completed' ? '已完成' : item.status === 'cancelled' ? '已取消' : item.status === 'expired' ? '逾期' : '待完成'}{!item.enabled ? ' · 已停用' : ''}{item.included === false ? ' · 当前策略排除' : ''} · {item.taskId} / {item.cycleId} → {item.sourceId}；归并：{item.derivedSourceIds.join('、') || '无'}</li>)}</ul></AccordionItem>}
          {!!summary.issues.length && <AccordionItem title={`查看 ${summary.issues.length} 个提示或待处理项`}><ul>{summary.issues.map((issue, i) => <li key={i}>{explain(issue.code)} · {issue.sourceId}</li>)}</ul></AccordionItem>}
        </Accordion>}
      </div>}
      </div>
    </SettingsDetail>
  </SettingSection>;
}
