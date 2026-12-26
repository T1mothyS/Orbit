import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { downloadResponse, readError } from '../../../components/library/library-shared';
import { Button, CodeBlock, StatusIndicator } from '../../../ui';
import { SettingRow, SettingSection, SettingsGroup } from '../SettingFields';
import { useSettingsConfirm } from '../SettingsConfirm';
import { useClearSensitive, useSettingsActive, useSettingsFeedback, useSettingsRequest } from '../SettingsState';

interface LibraryTokenStatus {
  exists: boolean;
  active: boolean;
  prefix: string | null;
  lastUsedAt: string | null;
}

function LibraryTokenOnce({ token }: { token: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return <div className="settings-token-once">
    <strong>只显示一次 <span aria-live="polite">{copied && '令牌已复制'}</span></strong>
    <span>离开此页后无法再次查看明文。请复制并安全保存。</span>
    <CodeBlock label="知识库发布令牌" code={token} selectable copyLabel="复制令牌" copyTooltip="复制令牌"
      onCopied={setCopied} />
    {copied === false && <p className="orbit-inline-error" role="alert">自动复制失败，请手动选择令牌</p>}
  </div>;
}

export function LibraryIntegrationSettings() {
  const request = useSettingsRequest(), feedback = useSettingsFeedback('settings-library-token'), active = useSettingsActive();
  const confirm = useSettingsConfirm();
  const [status, setStatus] = useState<LibraryTokenStatus | null>(null);
  const [token, setToken] = useState<{ value: string; generation: number } | null>(null);
  useClearSensitive(() => setToken(null));
  const [busy, setBusy] = useState<'generate' | 'revoke' | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tokenError, setTokenError] = useState('');
  const visit = useRef<AbortSignal | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportStarted, setExportStarted] = useState(false);
  const [exportError, setExportError] = useState('');

  async function exportLibrary() {
    const signal = visit.current;
    if (!signal || signal.aborted || exportBusy) return;
    setExportBusy(true);
    setExportStarted(false);
    setExportError('');
    try {
      const response = await request('/api/library/export');
      if (!response.ok) throw await readError(response, '全库导出失败');
      await downloadResponse(response, 'library-export.json');
      if (!signal.aborted) setExportStarted(true);
    } catch (error) {
      if (!signal.aborted) setExportError(error instanceof Error ? error.message : '全库导出失败');
    } finally {
      setExportBusy(false);
    }
  }

  const loadStatus = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    try {
      const response = await request('/api/integrations/library-token', { signal });
      if (!response.ok) throw await readError(response, '读取知识库令牌状态失败');
      const result = await response.json();
      if (!signal?.aborted) setStatus(result.status);
    } catch (error) {
      if (!signal?.aborted) setLoadError(error instanceof Error ? error.message : '读取知识库令牌状态失败');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [request]);
  useEffect(() => {
    if (!active) {
      setExportStarted(false);
      setExportError('');
      setTokenError('');
      return;
    }
    const controller = new AbortController();
    visit.current = controller.signal;
    void loadStatus(controller.signal);
    return () => { controller.abort(); feedback.dismissSuccess(); };
  }, [active, feedback, loadStatus]);

  async function updateToken(action: 'generate' | 'revoke') {
    const signal = visit.current;
    if (!signal || signal.aborted || busy || loading || loadError || !status) return;
    if (action === 'revoke' || status.active) {
      const approved = await confirm(action === 'revoke' ? {
        title: '撤销知识库发布令牌？',
        description: '使用当前令牌的外部工具将无法继续发布或更新知识库。',
        confirmLabel: '撤销令牌',
      } : {
        title: '轮换知识库发布令牌？',
        description: '生成新令牌后，旧令牌会立即失效。已接入的外部工具需要更新令牌。',
        confirmLabel: '轮换令牌',
      });
      if (!approved || signal.aborted) return;
    }
    setTokenError('');
    setBusy(action);
    const fallback = action === 'revoke' ? '撤销知识库令牌失败' : '生成知识库令牌失败';
    try {
      const response = await request('/api/integrations/library-token', { method: action === 'revoke' ? 'DELETE' : 'POST' });
      if (!response.ok) throw await readError(response, fallback);
      const result = await response.json();
      if (signal.aborted) return;
      setToken(current => result.token ? { value: result.token, generation: (current?.generation ?? 0) + 1 } : null);
      setStatus(result.status);
      feedback.success(action === 'revoke' ? '知识库发布令牌已撤销' : '知识库发布令牌已生成，请立即复制保存');
    } catch (error) {
      if (signal.aborted) return;
      feedback.dismissSuccess();
      setTokenError(error instanceof Error ? error.message : fallback);
    } finally {
      setBusy(null);
    }
  }

  const ready = !loading && !loadError && status;
  return <SettingSection id="library" bare title="知识库" description="导出知识库，或授权外部工具发布内容。">
    <div className="settings-group-stack">
      <SettingsGroup title="数据导出">
        <SettingRow id="library-full-export" label="导出全库"
          description={<span aria-live="polite">{exportStarted ? '已开始下载完整知识库' : '下载当前账号的完整知识库'}</span>}
          trailingIcon={<Download size={18} />} loading={exportBusy} onPress={() => void exportLibrary()} />
        {exportError && <p role="alert" className="settings-card-body orbit-inline-error">{exportError}</p>}
      </SettingsGroup>
      <SettingsGroup id="setting-library-16152wn" title="外部发布" footer="轮换或撤销令牌可能导致已接入的外部工具失去访问权限。">
        <div className="settings-card-body settings-card-summary">
          <div className="settings-card-copy">
            <h3>知识库发布令牌</h3>
            <p className="settings-help">用于外部工具发布和更新知识库</p>
          </div>
          <StatusIndicator role="status" tone={loadError ? 'danger' : ready && status.active ? 'success' : 'neutral'}
            label={loading ? '加载中…' : loadError ? '读取失败' : status?.active ? '已启用' : status?.exists ? '已撤销' : '尚未生成'} />
        </div>
        {loadError && <div className="settings-card-body settings-card-summary settings-card-divider">
          <p className="orbit-inline-error" role="alert">{loadError}</p>
          <Button variant="quiet" tone="brand" onClick={() => void loadStatus()}>重试令牌状态</Button>
        </div>}
        {ready && <>
          {status.prefix && <SettingRow label="令牌前缀" mono value={`${status.prefix}…`} />}
          {(status.lastUsedAt || status.active) && <SettingRow label="最近使用"
            value={status.lastUsedAt ? new Date(status.lastUsedAt).toLocaleString('zh-CN') : '尚未使用'} />}
          {active && token && <div className="settings-card-body settings-card-divider">
            <LibraryTokenOnce key={token.generation} token={token.value} />
          </div>}
          {tokenError && <p className="settings-card-body orbit-inline-error" role="alert">{tokenError}</p>}
          <SettingRow label={status.active ? '轮换令牌' : '生成令牌'} tone={status.active ? 'default' : 'brand'}
            trailingIcon={status.active ? <RefreshCw size={18} /> : undefined} loading={busy === 'generate'} disabled={Boolean(busy)}
            onPress={() => void updateToken('generate')} />
          {status.active && <SettingRow label="撤销令牌" tone="danger" chevron={false} loading={busy === 'revoke'} disabled={Boolean(busy)}
            onPress={() => void updateToken('revoke')} />}
        </>}
      </SettingsGroup>
    </div>
  </SettingSection>;
}
