import {SettingsDetail} from '../SettingsDetail';
import { useEffect, useState } from 'react';
import { Button, PasswordInput } from '../../../ui';
import { SettingRow } from '../SettingFields';
import { useSettingsConfirm } from '../SettingsConfirm';
import { useClearSensitive, useSettingsActive, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

interface SearchStatus {
    configured: boolean;
    used: number;
    limit: number;
    stopped: boolean;
}

export function SearchSettings({ authHeaders, isAdmin }: { authHeaders: SettingsAuthHeaders; isAdmin: boolean }) {
    const settingsFetch = useSettingsRequest(), confirm = useSettingsConfirm(), active = useSettingsActive();
    const [status, setStatus] = useState<SearchStatus>();
    const [key, setKey] = useState('');
    const [error, setError] = useState('');
    const [action, setAction] = useState<'save' | 'remove' | null>(null);

    useEffect(() => {
        if (!active) return;
        let live = true;
        void settingsFetch('/api/orbit/search', { headers: authHeaders() }).then(async response => {
            if (!response.ok) throw new Error('无法读取搜索配置');
            const next = await response.json();
            if (live) setStatus(next);
        }).catch(error => { if (live) setError(error.message); });
        return () => { live = false; };
    }, [active, authHeaders, settingsFetch]);
    useClearSensitive(() => setKey(''));

    async function update(next: 'save' | 'remove') {
        if (action) return;
        if (next === 'remove' && !await confirm({
            title: '移除服务端 Tavily Key？',
            description: '移除后，所有账号的联网搜索将暂时不可用。',
            confirmLabel: '移除服务端 Key',
        })) return;
        setAction(next);
        setError('');
        if (next === 'remove') setKey('');
        try {
            const response = await settingsFetch('/api/orbit/search', {
                method: 'PUT',
                headers: { ...authHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ key: next === 'save' ? key : '' }),
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || '保存失败');
            setStatus(result);
            setKey('');
        } catch (error) {
            setError(error instanceof Error ? error.message : '保存失败');
        } finally {
            setAction(null);
        }
    }

    return <SettingsDetail label="联网搜索" value={error ? '需检查' : status ? status.configured ? '已配置' : '未配置' : '读取中…'}>
<SettingRow label="联网搜索" htmlFor="settings-search-key" description="使用 Tavily 搜索，每轮对话最多两次，达到额度后暂停。">
        <div className="settings-stack">
            <p role="status" className="settings-help">{status ? `${status.configured ? '已配置' : '未配置'} · 本月请求 ${status.used}/${status.limit}${status.stopped ? ' · 已停止' : ''}` : error ? '配置状态未知' : '正在读取…'}</p>
            {isAdmin && <div className="settings-inline-save settings-inline-save--credential">
                <PasswordInput id="settings-search-key" value={key} onChange={event => setKey(event.target.value)}
                    placeholder="管理员填写服务端 Tavily Key" autoComplete="new-password" disabled={Boolean(action)} />
                <div className="settings-actions">
                    <Button variant="primary" loading={action === 'save'} disabled={!!action || !key.trim()} onClick={() => void update('save')}>保存 Key</Button>
                    <Button variant="danger" loading={action === 'remove'} disabled={!!action || !status?.configured} onClick={() => void update('remove')}>移除服务端 Key</Button>
                </div>
            </div>}
            {error && <p role="alert" className="orbit-inline-error">{error}</p>}
        </div>
    </SettingRow>
</SettingsDetail>;
}
