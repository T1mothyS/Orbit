import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clipboard, Mail, RefreshCw, Trash2 } from 'lucide-react';
import { ActionRow, Button, DatePicker, InlineNotice, Input, ReadFailure, Select, TimePicker, isCalendarDate, isClockTime, useActionConfirmation } from '../ui';
import { useAuth } from '../hooks/useAuth';
import { requestError } from '../utils/request-error';
import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { useUnsavedContext } from '../hooks/useUnsavedContext';
import { confirmImportDraft, readImportDrafts, type Draft, type ImportRecord } from '../services/import-drafts';
import { parseScheduleDate } from '../utils/schedule-time';

function initialOffsets(draft: Draft) {
  return draft.kind === 'schedule' && !draft.dueTime ? '' : draft.reminderOffsets.join(',');
}

function editable(draft: Draft, offsets: string) {
  return JSON.stringify([draft.title, draft.kind, draft.dueDate, draft.dueTime || null, draft.actionGuide ?? '',
    draft.templateKey ?? 'custom', draft.recurrence?.frequency ?? 'once', offsets]);
}

interface EmailSetting { enabled: boolean; importToken: string }

function focusCreatedNotice(element: HTMLDivElement | null) {
  if (element && document.activeElement === document.body) element.focus();
}

async function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const input = document.createElement('textarea');
  input.value = value;
  input.setAttribute('readonly', 'true');
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.appendChild(input);
  input.select();
  const copied = document.execCommand('copy');
  input.remove();
  if (!copied) throw new Error('当前浏览器不支持复制，请手动选择令牌');
}

export function AiImportPage() {
  const confirmation = useActionConfirmation();
  const { authHeaders } = useAuth();
  const [record, setRecord] = useState<ImportRecord | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [offsetText, setOffsetText] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [createdNotice, setCreatedNotice] = useState('');
  const [settingBusy, setSettingBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [emailSetting, setEmailSetting] = useState<EmailSetting | null>(null);
  const request = usePageRequest();
  const read = useCallback((signal: AbortSignal) => readImportDrafts(request, signal), [request]);
  const { data: pendingImports = [], load: loadPendingImports, update: setPendingImports,
    loading: importsLoading, error: importsError, lastRead } = useSnapshotRead(read);
  const listTitle = useRef<HTMLHeadingElement>(null);
  const settingsTitle = useRef<HTMLHeadingElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const returning = useRef<{ list: boolean; settings: boolean } | null>(null);
  const [imapConfigured, setImapConfigured] = useState(false);
  const [checkingEmail, setCheckingEmail] = useState(false);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState('');

  useEffect(() => {
    const retry = returning.current;
    if (!retry || (retry.list && importsLoading) || (retry.settings && settingsLoading)) return;
    const heading = retry.list ? listTitle : settingsTitle;
    returning.current = null;
    if (document.activeElement === document.body) (retryButton.current ?? heading.current)?.focus();
  }, [importsLoading, settingsLoading, importsError, settingsError]);

  const loadEmailSettings = useCallback(() => {
    setSettingsLoading(true); setSettingsError('');
    return fetch('/api/email-import/settings', { headers: authHeaders(), signal: AbortSignal.timeout(20000) })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error || '邮箱导入设置读取失败'); return data; })
      .then(data => {
        setEmailSetting(data.setting || null);
        setImapConfigured(!!data.imapConfigured);
      })
      .catch(error => setSettingsError('邮箱设置：' + requestError(error, '暂时无法读取')))
      .finally(() => setSettingsLoading(false));
  }, [authHeaders]);

  useEffect(() => { void loadEmailSettings(); }, [loadEmailSettings]);

  const dirty = !!record && !!draft && editable(draft, offsetText) !== editable(record.draft, initialOffsets(record.draft));
  useUnsavedContext(dirty, () => false, (_path, proceed) => {
    if (confirmation.discard(dirty, proceed, '离开后，当前草稿中未保存的编辑将丢失。')) proceed();
  });

  const selectDraft = (item: ImportRecord) => {
    if (record?.id === item.id || busy) return;
    const open = () => {
      setRecord(item);
      setDraft(item.draft);
      setOffsetText(initialOffsets(item.draft));
      setConfirmError('');
      setCreatedNotice('');
      setNotice(null);
    };
    if (confirmation.discard(dirty, open, '切换后将放弃当前编辑，不会删除原草稿。')) open();
  };

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(current => current ? { ...current, [key]: value } : current);

  const confirm = async () => {
    if (!record || !draft || busy) return;
    setNotice(null);
    if (draft.dueTime && !isClockTime(draft.dueTime)) { setConfirmError('请输入有效的提醒时间（00:00–23:59）'); return; }
    if (!isCalendarDate(draft.dueDate)) { setConfirmError('请选择有效的到期日期'); return; }
    const limit = draft.kind === 'schedule' ? 7 : 365;
    const offsets = offsetText.trim() ? offsetText.trim().split(/\s*[,，]\s*|\s+/) : [];
    if (offsets.some(value => !/^\d+$/.test(value) || Number(value) > limit)) {
      setConfirmError(`提醒提前天数须为 0–${limit} 的整数，用逗号分隔`);
      return;
    }
    const reminderOffsets = [...new Set(offsets.map(Number))];
    setConfirmError('');
    setBusy(true);
    try {
      await confirmImportDraft(request, record.id, { ...draft, reminderOffsets });
      setCreatedNotice(draft.kind === 'recurring' ? '周期事务已创建' : '待办日程已创建');
      setPendingImports(current => current.filter(item => item.id !== record.id));
      setRecord(null);
      setDraft(null);
    } catch (error) {
      setConfirmError(requestError(error, '确认失败', true));
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    if (!record) return false;
    const response = await fetch('/api/ai/imports/' + record.id, { method: 'DELETE', headers: authHeaders() });
    if (!response.ok) throw new Error('丢弃草稿失败');
    setPendingImports(current => current.filter(item => item.id !== record.id));
    setNotice({ type: 'success', message: '草稿已丢弃' });
    setRecord(null);
    setDraft(null);
  };

  const updateEmailSetting = async (enabled: boolean, regenerate = false) => {
    setSettingBusy(true);
    try {
      const response = await fetch('/api/email-import/settings', {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, regenerate }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '邮箱设置保存失败');
      setEmailSetting(data.setting);
      setNotice({ type: 'success', message: regenerate ? '令牌已重新生成' : enabled ? '邮箱导入已开启' : '邮箱导入已关闭' });
    } catch (error) {
      setNotice({ type: 'error', message: error instanceof Error ? error.message : '邮箱设置保存失败' });
    } finally {
      setSettingBusy(false);
    }
  };

  const copyToken = async () => {
    if (!emailSetting) return;
    try {
      await copyText(`[AI-IMPORT ${emailSetting.importToken}]`);
      setNotice({ type: 'success', message: '主题标记已复制，可直接粘贴到邮件主题' });
    } catch (error) {
      setNotice({ type: 'error', message: error instanceof Error ? error.message : '复制失败' });
    }
  };

  const checkEmailNow = async () => {
    setCheckingEmail(true);
    setNotice(null);
    try {
      const response = await fetch('/api/email-import/check', { method: 'POST', headers: authHeaders() });
      const data = await response.json();
      const message = data.result?.message || data.error || '邮箱检查失败';
      if (!response.ok) throw new Error(message);
      await loadPendingImports();
      setNotice({ type: 'success', message });
    } catch (error) {
      setNotice({ type: 'error', message: error instanceof Error ? error.message : '邮箱检查失败' });
    } finally {
      setCheckingEmail(false);
    }
  };

  const lowConfidence = (field: string) => (draft?.confidence?.[field] ?? 0) < .7;
  const draftError = importsError && (importsError.startsWith('导入草稿') ? importsError : '未能读取导入草稿。' + importsError);
  const snapshot = importsError && lastRead ? ' 上次读取于' + lastRead.toLocaleString('zh-CN', { hour12: false }) + '。' : '';

  return <div className="oui-root ai-import-page">
    {confirmation.dialog}
    {(importsError || settingsError) && <ReadFailure message={[settingsError, draftError].filter(Boolean).join(' ') + snapshot}
      retryLabel="重新读取" retryRef={retryButton} onRetry={() => {
        returning.current = { list: !!importsError, settings: !!settingsError };
        if (settingsError) void loadEmailSettings();
        if (importsError) void loadPendingImports();
      }}/>}
    {importsLoading && <p role="status">正在读取导入草稿…</p>}
    {notice && <div className={'notice ' + notice.type} role={notice.type === 'error' ? 'alert' : 'status'}>
      {notice.type === 'success' ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
      <span>{notice.message}</span>
    </div>}

    <section className="email-import-card ai-import-token-card">
      <div className="ai-card-title"><Mail size={18} /><div><h2 ref={settingsTitle} tabIndex={-1}>邮箱导入设置</h2><span>主题中包含专属标记，系统才会收集并交给 AI。</span></div></div>
      {!emailSetting ? <div className="ai-import-loading" role="status">{settingsLoading ? '正在读取邮箱导入设置…' : settingsError ? '请重新读取邮箱导入设置。' : '当前没有可用的邮箱导入设置。'}</div> : <>
        <div className="email-import-status-row">
          <span className={`email-import-status${emailSetting.enabled ? ' enabled' : ''}`}><i aria-hidden="true" />{emailSetting.enabled ? '邮箱导入已开启' : '邮箱导入未开启'}</span>
          <span className={imapConfigured ? 'email-import-configured' : 'email-import-unconfigured'}>{imapConfigured ? 'IMAP 已配置' : '服务端尚未配置 IMAP'}</span>
        </div>
        <div className="email-import-actions">
          <Button variant="quiet" tone="brand" onClick={() => void updateEmailSetting(!emailSetting.enabled)} disabled={settingBusy}>
            {emailSetting.enabled ? '关闭邮箱导入' : '开启邮箱导入'}
          </Button>
          <Button variant="quiet" tone="brand" leadingIcon={<RefreshCw size={15} className={checkingEmail ? 'spin' : undefined} />}
            onClick={() => void checkEmailNow()} disabled={!emailSetting.enabled || !imapConfigured || checkingEmail}>
            {checkingEmail ? '正在检查…' : '立即检查邮箱'}
          </Button>
        </div>
        <div className="email-import-actions">
          <Button variant="quiet" tone="brand" leadingIcon={<Clipboard size={15} />} onClick={() => void copyToken()} disabled={settingBusy}>复制主题标记</Button>
          <Button variant="quiet" onClick={() => void updateEmailSetting(emailSetting.enabled, true)} disabled={settingBusy}>重新生成令牌</Button>
        </div>
        <p className="email-import-token-hint">{imapConfigured ? '每 5 分钟自动检查一次。' : '需要管理员先配置 IMAP，当前页面无法读取邮箱内容。'}</p>
      </>}
    </section>

    {pendingImports.length > 0 && <section className="email-import-card">
      <div className="ai-card-title"><CheckCircle2 size={18} /><div><h2 ref={listTitle} tabIndex={-1}>待确认草稿</h2><span>来自邮箱的识别结果不会自动创建事项。</span></div></div>
      <div className="pending-imports">{pendingImports.map(item => <ActionRow key={item.id} title={item.draft.title}
        aria-current={record?.id === item.id ? 'true' : undefined} disabled={busy || importsLoading || !!importsError}
        description={<>{item.draft.dueDate} · {item.draft.kind === 'recurring' ? '周期事务' : '待办日程'}<br/>
          {parseScheduleDate(item.expiresAt).toLocaleString('zh-CN')} 前有效</>} onClick={() => selectDraft(item)}/>)}</div>
    </section>}

    {draft ? <section className="ai-import-card draft-card">
      <div className="ai-card-title"><CheckCircle2 size={18} /><div><h2>草稿确认</h2><span>请核对高亮字段后确认</span></div></div>
        {draft.warnings.length > 0 && <div className="ai-warnings">{draft.warnings.map(item => <span key={item}><AlertTriangle size={13} />{item}</span>)}</div>}
        <div className="ai-draft-form" aria-busy={busy || undefined}>
          <label className={lowConfidence('title') ? 'low-confidence' : ''}>标题<Input disabled={busy} value={draft.title} onChange={event => update('title', event.target.value)} /></label>
          <label>创建为<Select disabled={busy} label="创建为" value={draft.kind} options={[{ value: 'schedule', label: '待办日程' }, { value: 'recurring', label: '周期事务' }]} onValueChange={value => { if (value === 'schedule' || value === 'recurring') update('kind', value); }} /></label>
          <div className={lowConfidence('dueDate') ? 'ai-draft-date low-confidence' : 'ai-draft-date'}><span>到期日期</span>
            <DatePicker label="到期日期" value={draft.dueDate} required disabled={busy}
              onChange={value => update('dueDate', value)} onDraftChange={value => update('dueDate', value)} />
          </div>
          <label>时间<TimePicker disabled={busy} label="导入提醒时间" required={false} value={draft.dueTime || ''} onChange={value => { if (!value && draft.kind === 'schedule') setOffsetText(''); update('dueTime', value || null); }} /></label>
          {draft.kind === 'recurring' && <><label>事务类型<Select disabled={busy} label="事务类型" value={draft.templateKey ?? 'custom'} options={[{ value: 'subscription', label: '订阅续费' }, { value: 'insurance', label: '保险' }, { value: 'document', label: '证件' }, { value: 'membership', label: '会员' }, { value: 'rent', label: '房租' }, { value: 'utilities', label: '水电账单' }, { value: 'vehicle_inspection', label: '车辆年检' }, { value: 'custom', label: '自定义' }]} onValueChange={value => { if (value) update('templateKey', value); }} /></label><label>周期<Select disabled={busy} label="周期" value={draft.recurrence?.frequency ?? 'once'} options={[{ value: 'once', label: '单次' }, { value: 'monthly', label: '每月' }, { value: 'yearly', label: '每年' }, { value: 'interval', label: '固定间隔' }]} onValueChange={value => { if (value) update('recurrence', { ...draft.recurrence, frequency: value }); }} /></label></>}
          <label className="full">提醒提前天数<Input disabled={busy} value={offsetText} onChange={event => setOffsetText(event.target.value)} /></label>
          <label className="full">下一步操作<Input disabled={busy} value={draft.actionGuide ?? ''} onChange={event => update('actionGuide', event.target.value)} /></label>
        </div>
        {confirmError && <InlineNotice tone="danger" title={confirmError} />}
        <div className="ai-draft-actions"><Button variant="danger" disabled={busy} onClick={() => void confirmation.run({
          title: '丢弃草稿？', description: '丢弃后无法恢复这份草稿。', confirmLabel: '丢弃草稿',
        }, discard)}><Trash2 size={15} />丢弃草稿</Button><Button variant="primary" onClick={() => void confirm()} disabled={busy}>{busy ? '正在创建…' : '确认并创建'}</Button></div>
      </section> : !pendingImports.length && !importsLoading && !importsError &&
      <section className="ai-import-card"><div className="ai-card-title"><CheckCircle2 size={18}/><div><h2 ref={listTitle} tabIndex={-1}>待确认草稿</h2><span>还没有待处理的邮件</span></div></div></section>}

    {createdNotice && <div className="ai-created-notice" ref={focusCreatedNotice} tabIndex={-1}>
      <InlineNotice title={createdNotice} />
    </div>}
    <details className="ai-import-card ai-import-tutorial">
      <summary>四步开始使用</summary>
      <ol className="ai-import-steps">
        <li><b>开启</b><span>在邮箱设置中开启导入。</span></li>
        <li><b>复制</b><span>复制专属主题标记，放进转发邮件主题。</span></li>
        <li><b>发送</b><span>把原邮件或需要识别的内容发送到已配置邮箱。</span></li>
        <li><b>确认</b><span>核对草稿后确认或丢弃。确认后才会写入日历。</span></li>
      </ol>
      {emailSetting && <details><summary>查看专属主题标记</summary><code>[AI-IMPORT {emailSetting.importToken}]</code></details>}
      <div className="ai-import-safety-note"><Mail size={15} />邮箱只负责收集带有专属标记的邮件；服务端会按账号隔离，草稿默认保留有限时间。</div>
    </details>
  </div>;
}
