import { useEffect, useRef, useState, type RefObject } from 'react';
import { Download } from 'lucide-react';
import { downloadResponse, readError } from '../../../components/library/library-shared';
import { useMobileLayout } from '../../../hooks/useVisualViewport';
import { Button, ConfirmDialog, Dialog, FilePicker, FormField, PasswordInput, Sheet, type DialogProps } from '../../../ui';
import { SettingRow, SettingSection, SettingsGroup } from '../SettingFields';
import { useClearSensitive, useSettingsActive, useSettingsFeedback, useSettingsRequest } from '../SettingsState';

interface BackupPreview {
  exportedAt: string;
  sourceEmail?: string;
  counts: {
    schedules: number;
    reminderTasks: number;
    completions: number;
    attachments: number;
  };
}
interface RestoreResult {
  partial?: boolean;
  attachmentFailures?: { originalName: string; error: string }[];
  missingMedia?: string[];
  missingNoteImages?: string[];
  cleanupFailures?: unknown[];
  historicalReferencesUnavailable?: boolean;
}

const dateStamp = () => new Date().toISOString().slice(0, 10);
const message = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

function BackupDialog(props: DialogProps) {
  const mobile = useMobileLayout();
  return mobile ? <Sheet {...props} position="bottom" /> : <Dialog {...props} />;
}

type BackupFlowProps = { open: boolean; onClose: () => void; returnFocus: RefObject<HTMLElement> };

function CreateBackup({ open, onClose, returnFocus }: BackupFlowProps) {
  const request = useSettingsRequest(), feedback = useSettingsFeedback();
  const passwordInput = useRef<HTMLInputElement>(null);
  const [exportPassword, setExportPassword] = useState('');
  const [exportError, setExportError] = useState('');
  const [exportBackupBusy, setExportBackupBusy] = useState(false);
  const clear = () => { setExportPassword(''); setExportError(''); };
  const close = () => { clear(); onClose(); };
  useClearSensitive(clear);

  async function exportBackup() {
    if (exportBackupBusy || exportPassword.length < 8) return;
    setExportBackupBusy(true);
    setExportError('');
    try {
      const response = await request('/api/backups/export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: exportPassword }),
      });
      if (!response.ok) throw await readError(response, '导出失败');
      await downloadResponse(response, `ai-calendar-${dateStamp()}.aicalendar-backup`);
      close();
      feedback.success('加密备份已生成');
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setExportError(message(error, '导出失败'));
    } finally {
      setExportBackupBusy(false);
    }
  }

  return <BackupDialog open={open} title="创建加密备份" description="请设置至少 8 位的备份密码。密码遗失后将无法恢复数据。"
    busy={exportBackupBusy} initialFocus={passwordInput} returnFocus={returnFocus} onOpenChange={next => { if (!next) close(); }}
    footer={<>
      <Button variant="primary" fullWidth type="submit" form="settings-backup-create" disabled={exportPassword.length < 8} loading={exportBackupBusy}>导出加密备份</Button>
      <Button variant="quiet" fullWidth disabled={exportBackupBusy} onClick={close}>取消</Button>
    </>}>
    <form id="settings-backup-create" onSubmit={event => { event.preventDefault(); void exportBackup(); }}>
      <FormField id="settings-backup-password" label="备份密码" error={exportError || undefined}>
        <PasswordInput ref={passwordInput} id="settings-backup-password" value={exportPassword} autoComplete="new-password" placeholder="输入至少 8 位的备份密码"
          disabled={exportBackupBusy} aria-invalid={Boolean(exportError) || undefined}
          aria-describedby={exportError ? 'settings-backup-password-description' : undefined}
          onChange={event => { setExportPassword(event.target.value); setExportError(''); }} />
      </FormField>
    </form>
  </BackupDialog>;
}

function RestoreBackup({ open, onClose, onRestored, returnFocus }: BackupFlowProps & { onRestored: (result: RestoreResult) => void }) {
  const request = useSettingsRequest();
  const filePicker = useRef<HTMLInputElement>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [restorePreview, setRestorePreview] = useState<BackupPreview | null>(null);
  const [restoreError, setRestoreError] = useState('');
  const [restoreBusy, setRestoreBusy] = useState<'inspect' | 'merge' | 'replace' | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const replaceTrigger = useRef<HTMLButtonElement>(null);
  const previewHeading = useRef<HTMLElement>(null);
  const clear = () => {
    setRestoreFile(null); setRestorePassword(''); setRestorePreview(null); setRestoreError(''); setConfirmReplace(false);
  };
  const close = () => { clear(); onClose(); };
  useClearSensitive(clear);
  useEffect(() => { if (restorePreview) previewHeading.current?.focus(); }, [restorePreview]);

  async function submit(operation: 'inspect' | 'merge' | 'replace') {
    if (!restoreFile || restorePassword.length < 8 || restoreBusy || (operation !== 'inspect' && !restorePreview)) return;
    setRestoreBusy(operation);
    setRestoreError('');
    try {
      const password = btoa(Array.from(new TextEncoder().encode(restorePassword), value => String.fromCharCode(value)).join(''));
      const response = await request(operation === 'inspect' ? '/api/backups/inspect' : '/api/backups/restore?mode=' + operation, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Backup-Password': password },
        body: restoreFile,
      });
      if (!response.ok) throw await readError(response, operation === 'inspect' ? '检查备份失败' : '恢复失败');
      const data = await response.json();
      if (operation === 'inspect') {
        setRestorePreview(data.backup);
      } else {
        onRestored(data.result ?? {});
        close();
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        setRestoreError(message(error, operation === 'inspect' ? '检查备份失败' : '恢复失败'));
      }
    } finally {
      setRestoreBusy(null);
    }
  }

  const busy = restoreBusy !== null;
  return <BackupDialog open={open} title="从备份恢复" description={restorePreview ? '核对这份备份，再选择恢复方式。' : '选择加密备份文件，再用该备份的密码检查内容。'}
      busy={busy} initialFocus={filePicker} returnFocus={returnFocus} onOpenChange={next => { if (!next) close(); }}
      footer={restorePreview ? <>
        <Button variant="quiet" disabled={busy} onClick={() => { setRestorePreview(null); setRestoreError(''); }}>返回检查</Button>
        <Button disabled={busy} loading={restoreBusy === 'merge'} onClick={() => void submit('merge')}>合并恢复</Button>
        <Button ref={replaceTrigger} variant="danger" disabled={busy} loading={restoreBusy === 'replace'} onClick={() => setConfirmReplace(true)}>替换当前数据</Button>
      </> : <>
        <Button variant="primary" fullWidth type="submit" form="settings-backup-restore" disabled={!restoreFile || restorePassword.length < 8}
          loading={restoreBusy === 'inspect'}>检查备份内容</Button>
        <Button variant="quiet" fullWidth disabled={busy} onClick={close}>取消</Button>
      </>}>
      {restorePreview ? <div className="settings-backup-preview settings-backup-fields">
        <strong ref={previewHeading} tabIndex={-1}>备份预览</strong>
        <dl>
          <dt>备份时间</dt><dd>{new Date(restorePreview.exportedAt).toLocaleString('zh-CN')}</dd>
          <dt>来源账号</dt><dd>{restorePreview.sourceEmail || '未知'}</dd>
          <dt>日程</dt><dd>{restorePreview.counts.schedules}</dd>
          <dt>周期事务</dt><dd>{restorePreview.counts.reminderTasks}</dd>
          <dt>完成记录</dt><dd>{restorePreview.counts.completions}</dd>
          <dt>附件</dt><dd>{restorePreview.counts.attachments}</dd>
        </dl>
        {restoreError && <p role="alert" className="orbit-inline-error">{restoreError}</p>}
      </div> : <form id="settings-backup-restore" className="settings-backup-fields" onSubmit={event => { event.preventDefault(); void submit('inspect'); }}>
        <FilePicker inputRef={filePicker} id="settings-backup-file" label={restoreFile ? '重新选择备份文件' : '选择备份文件'} disabled={busy} accept=".aicalendar-backup,application/octet-stream"
          onFile={file => {
            setRestoreFile(file); setRestorePassword(''); setRestorePreview(null); setRestoreError('');
          }} />
        {restoreFile && <>
          <p className="oui-help" role="status">{restoreFile.name}</p>
          <FormField id="settings-restore-password" label="恢复密码">
            <PasswordInput id="settings-restore-password" value={restorePassword} autoComplete="off" disabled={busy} placeholder="输入此文件的备份密码"
              aria-describedby={restoreError ? 'settings-backup-inspect-error' : undefined}
              onChange={event => { setRestorePassword(event.target.value); setRestoreError(''); }} />
          </FormField>
        </>}
        {restoreError && <p id="settings-backup-inspect-error" role="alert" className="orbit-inline-error">{restoreError}</p>}
      </form>}
    <ConfirmDialog open={open && confirmReplace} title="替换当前数据？"
      description="会先备份当前数据，再替换当前账号的日历、周期事务和历史。"
      confirmLabel="替换当前数据" returnFocus={replaceTrigger} onOpenChange={setConfirmReplace}
      onConfirm={() => { setConfirmReplace(false); void submit('replace'); }} />
  </BackupDialog>;
}

export function DataSettings() {
  const request = useSettingsRequest(), feedback = useSettingsFeedback(), active = useSettingsActive();
  const [flow, setFlow] = useState<'create' | 'restore' | null>(null);
  const createTrigger = useRef<HTMLElement>(null), restoreTrigger = useRef<HTMLElement>(null);
  const [exportBusy, setExportBusy] = useState<'json' | 'csv' | null>(null);
  const [restoreIssues, setRestoreIssues] = useState<string[]>([]);
  const close = () => setFlow(null);
  useClearSensitive(close);

  function showRestoreResult(result: RestoreResult) {
    const issues: string[] = [];
    if (result.partial) {
      issues.push(
        ...(result.attachmentFailures || []).map(item => `${item.originalName}：${item.error}`),
        ...(result.missingMedia || []).map(name => `日报图片缺失：${name}`),
        ...(result.missingNoteImages || []).map(id => `记事图片缺失：${id}`),
        ...(result.cleanupFailures || []).map(() => '旧附件清理失败，已保留文件。'),
      );
      if (!issues.length) issues.push('部分内容未恢复，请核对备份。');
      feedback.warning('数据已恢复，但部分文件未完成，请查看恢复明细');
    } else {
      feedback.success('数据恢复完成，刷新页面后生效');
    }
    if (result.historicalReferencesUnavailable) issues.push('跨账号恢复已保留活动事件和报告快照；原账号对象链接已停用，请从恢复后的事项重新生成报告。');
    setRestoreIssues(issues);
  }

  async function downloadReadableExport(format: 'json' | 'csv') {
    if (exportBusy) return;
    setExportBusy(format);
    try {
      const response = await request(format === 'json' ? '/api/exports/user-data.json' : '/api/exports/schedules.csv');
      if (!response.ok) throw await readError(response, '导出失败');
      await downloadResponse(response, format === 'json' ? `ai-calendar-data-${dateStamp()}.json` : `ai-calendar-schedules-${dateStamp()}.csv`);
      feedback.success(format === 'json' ? 'JSON 数据已导出' : 'CSV 日程表已导出');
    } catch (error) {
      feedback.error(message(error, '导出失败'));
    } finally {
      setExportBusy(null);
    }
  }

  return <SettingSection id="data" bare title="数据与备份" description="导出或恢复当前账号的数据。">
    <div className="settings-group-stack">
      {restoreIssues.length > 0 && <SettingsGroup title="恢复明细">
        <div className="settings-card-body settings-status" role="alert">
          <strong>请核对恢复结果</strong><ul>{restoreIssues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
        </div>
      </SettingsGroup>}
      <SettingsGroup title="可读数据导出" id="setting-data-vbr49b">
        <SettingRow label="JSON 格式" description="结构化数据，适合程序处理" disabled={Boolean(exportBusy)} loading={exportBusy === 'json'}
          trailingIcon={<Download size={18} />} onPress={() => void downloadReadableExport('json')} />
        <SettingRow label="CSV 格式" description="日程表，适合 Excel 查看" disabled={Boolean(exportBusy)} loading={exportBusy === 'csv'}
          trailingIcon={<Download size={18} />} onPress={() => void downloadReadableExport('csv')} />
      </SettingsGroup>
      <SettingsGroup title="完整备份" footer="登录密码及服务密钥不包含在备份中。">
        <SettingRow ref={createTrigger} id="setting-data-nx5ki4" label="创建加密备份" description="包含账号数据与附件" onPress={() => setFlow('create')} />
        <SettingRow ref={restoreTrigger} id="setting-data-wo8caa" label="从备份恢复" description="选择文件并检查备份内容" onPress={() => setFlow('restore')} />
      </SettingsGroup>
    </div>
    <CreateBackup open={active && flow === 'create'} onClose={close} returnFocus={createTrigger} />
    <RestoreBackup open={active && flow === 'restore'} onClose={close} onRestored={showRestoreResult} returnFocus={restoreTrigger} />
  </SettingSection>;
}
