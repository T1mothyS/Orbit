import { DatePicker, TimePicker, isCalendarDate, isClockTime } from '../ui';
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clipboard, Mail, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { ActionRow, Button, Input, Select, useActionConfirmation } from '../ui';
import { useAuth } from '../hooks/useAuth';
import { requestError } from '../utils/request-error';

interface Draft {
  kind: 'schedule' | 'recurring';
  title: string;
  dueDate: string;
  dueTime: string | null;
  templateKey: string;
  recurrence: { frequency: string; interval: number; unit: string; advancePolicy: string };
  reminderOffsets: number[];
  actionGuide: string;
  notes: string;
  confidence: Record<string, number>;
  warnings: string[];
}

interface ImportRecord { id: string; status: string; draft: Draft; expiresAt: string }
interface EmailSetting { enabled: boolean; importToken: string }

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
  const [settingBusy, setSettingBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [emailSetting, setEmailSetting] = useState<EmailSetting | null>(null);
  const [pendingImports, setPendingImports] = useState<ImportRecord[]>([]);
  const [imapConfigured, setImapConfigured] = useState(false);
  const [checkingEmail, setCheckingEmail] = useState(false);
  const [importsLoading, setImportsLoading] = useState(true);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [importsError, setImportsError] = useState('');
  const [settingsError, setSettingsError] = useState('');

  const loadPendingImports = useCallback(() => {
    setImportsLoading(true); setImportsError('');
    return fetch('/api/ai/imports?status=draft', { headers: authHeaders(), signal: AbortSignal.timeout(20000) })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error || '导入草稿读取失败'); return data; })
      .then(data => setPendingImports(data.imports || []))
      .catch(error => setImportsError('导入草稿：' + requestError(error, '暂时无法读取')))
      .finally(() => setImportsLoading(false));
  }, [authHeaders]);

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

  useEffect(() => {
    void loadEmailSettings();
    void loadPendingImports();
  }, [loadEmailSettings, loadPendingImports]);

  const update = (key: keyof Draft, value: any) => setDraft(current => current ? { ...current, [key]: value } : current);

  const confirm = async () => {
    if (draft?.dueTime && !isClockTime(draft.dueTime)) { setNotice({type:'error', message:'请输入有效的提醒时间（00:00–23:59）'}); return; }
    if (!record || !draft) return;
    if (!isCalendarDate(draft.dueDate)) { setNotice({ type: 'error', message: '请选择有效的到期日期' }); return; }
    const limit = draft.kind === 'schedule' ? 7 : 365;
    const offsets = offsetText.trim() ? offsetText.trim().split(/\s*[,，]\s*|\s+/) : [];
    if (offsets.some(value => !/^\d+$/.test(value) || Number(value) > limit)) {
      setNotice({ type: 'error', message: `提醒提前天数须为 0–${limit} 的整数，用逗号分隔` });
      return;
    }
    const reminderOffsets = [...new Set(offsets.map(Number))];
    setBusy(true);
    try {
      const response = await fetch('/api/ai/imports/' + record.id + '/confirm', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ draft: { ...draft, reminderOffsets } }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '确认失败');
      setNotice({ type: 'success', message: draft.kind === 'recurring' ? '周期事务已创建' : '待办日程已创建' });
      setPendingImports(current => current.filter(item => item.id !== record.id));
      setRecord(null);
      setDraft(null);
    } catch (error) {
      setNotice({ type: 'error', message: error instanceof Error ? error.message : '确认失败' });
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
  const tokenMarker = emailSetting ? `[AI-IMPORT ${emailSetting.importToken}]` : '';

  return <div className="oui-root ai-import-page">
    {confirmation.dialog}
    <header className="ai-import-header">
      <div>
        <h1>邮箱导入</h1>
        <p>把邮箱里收到的账单、通知和待办内容交给 AI，生成待确认草稿。</p>
      </div>
    </header>

    {(importsError || settingsError) && <div className="notice error" role="alert">
      <AlertTriangle size={17} /><span>{[settingsError, importsError].filter(Boolean).join('；')}</span>
      <Button type="button"  disabled={settingsLoading || importsLoading} onClick={() => { void loadEmailSettings(); void loadPendingImports(); }}>重新读取</Button>
    </div>}
    {importsLoading && <p role="status">正在读取导入草稿…</p>}
    {notice && <div className={'notice ' + notice.type} role={notice.type === 'error' ? 'alert' : 'status'}>
      {notice.type === 'success' ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
      <span>{notice.message}</span>
    </div>}

    <details className="ai-import-card ai-import-tutorial" open={!emailSetting?.enabled || !imapConfigured}>
      <summary>四步开始使用<span> · 确认前不会写入正式日历</span></summary>
      <ol className="ai-import-steps">
        <li><b>开启</b><span>打开下方的邮箱导入开关。</span></li>
        <li><b>复制</b><span>复制专属主题标记，放进转发邮件主题。</span></li>
        <li><b>发送</b><span>把原邮件或需要识别的内容发送到已配置邮箱。</span></li>
        <li><b>确认</b><span>AI 生成草稿后，核对字段并确认或丢弃。</span></li>
      </ol>
      <div className="ai-import-safety-note"><Mail size={15} />邮箱只负责收集带有专属标记的邮件；服务端会按账号隔离，草稿默认保留有限时间。</div>
    </details>

    <section className="email-import-card ai-import-token-card">
      <div className="ai-card-title"><Mail size={18} /><div><h2>邮箱导入设置</h2><span>主题中包含专属标记，系统才会收集并交给 AI。</span></div></div>
      {!emailSetting ? <div className="ai-import-loading" role="status">{settingsLoading ? '正在读取邮箱导入设置…' : settingsError ? '请重新读取邮箱导入设置。' : '当前没有可用的邮箱导入设置。'}</div> : <>
        <div className="email-import-status-row">
          <span className={`email-import-status${emailSetting.enabled ? ' enabled' : ''}`}><i aria-hidden="true" />{emailSetting.enabled ? '邮箱导入已开启' : '邮箱导入未开启'}</span>
          <span className={imapConfigured ? 'email-import-configured' : 'email-import-unconfigured'}>{imapConfigured ? 'IMAP 已配置' : '服务端尚未配置 IMAP'}</span>
        </div>
        <div className="email-import-token-row">
          <code>{tokenMarker}</code>
          <Button type="button"  onClick={() => void copyToken()} disabled={settingBusy}>
            <Clipboard size={15} />复制主题标记
          </Button>
        </div>
        <p className="email-import-token-hint">{imapConfigured ? '定时任务每 5 分钟检查一次；也可以点击“立即检查邮箱”。' : '需要管理员先配置 IMAP，当前页面无法读取邮箱内容。'}</p>
        <div className="email-import-actions">
          <Button variant="primary" onClick={() => void checkEmailNow()} disabled={!emailSetting.enabled || !imapConfigured || checkingEmail}>
            <RefreshCw size={15} className={checkingEmail ? 'spin' : undefined} />{checkingEmail ? '正在检查…' : '立即检查邮箱'}
          </Button>
          <Button variant={emailSetting.enabled ? 'secondary' : 'primary'} onClick={() => void updateEmailSetting(!emailSetting.enabled)} disabled={settingBusy}>
            {emailSetting.enabled ? '关闭邮箱导入' : '开启邮箱导入'}
          </Button>
          <Button  onClick={() => void updateEmailSetting(emailSetting.enabled, true)} disabled={settingBusy}>重新生成令牌</Button>
        </div>
      </>}
    </section>

    {pendingImports.length > 0 && <section className="email-import-card">
      <div className="ai-card-title"><CheckCircle2 size={18} /><div><h2>待确认草稿</h2><span>来自邮箱的识别结果不会自动创建事项。</span></div></div>
      <div className="pending-imports">{pendingImports.map(item => <ActionRow key={item.id} title={item.draft.title} description={<>{item.draft.dueDate} · {item.draft.kind === 'recurring' ? '周期事务' : '待办日程'}<br/>{new Date(item.expiresAt).toLocaleString('zh-CN')} 前有效</>} onClick={() => { setRecord(item); setDraft(item.draft); setOffsetText(item.draft.kind === 'schedule' && !item.draft.dueTime ? '' : item.draft.reminderOffsets.join(',')); }} />)}</div>
    </section>}

    <section className="ai-import-card draft-card">
      <div className="ai-card-title"><CheckCircle2 size={18} /><div><h2>草稿确认</h2><span>{draft ? '请核对高亮字段后确认' : '检查邮箱后，识别草稿会显示在这里'}</span></div></div>
      {!draft ? <div className="ai-draft-empty"><Sparkles size={28} /><p>确认前不会创建事项。<br />识别完成后，你可以逐项修改。</p></div> : <>
        {draft.warnings.length > 0 && <div className="ai-warnings">{draft.warnings.map(item => <span key={item}><AlertTriangle size={13} />{item}</span>)}</div>}
        <div className="ai-draft-form">
          <label className={lowConfidence('title') ? 'low-confidence' : ''}>标题<Input value={draft.title} onChange={event => update('title', event.target.value)} /></label>
          <label>创建为<Select label="创建为" value={draft.kind} options={[{ value: 'schedule', label: '待办日程' }, { value: 'recurring', label: '周期事务' }]} onValueChange={value => { if (value) update('kind', value); }} /></label>
          <div className={lowConfidence('dueDate') ? 'ai-draft-date low-confidence' : 'ai-draft-date'}><span>到期日期</span>
            <DatePicker label="到期日期" value={draft.dueDate} required disabled={busy}
              onChange={value => update('dueDate', value)} onDraftChange={value => update('dueDate', value)} />
          </div>
          <label>时间<TimePicker label="导入提醒时间" required={false} value={draft.dueTime || ''} onChange={value => { if (!value && draft.kind === 'schedule') setOffsetText(''); update('dueTime', value || null); }} /></label>
          {draft.kind === 'recurring' && <><label>事务类型<Select label="事务类型" value={draft.templateKey} options={[{ value: 'subscription', label: '订阅续费' }, { value: 'insurance', label: '保险' }, { value: 'document', label: '证件' }, { value: 'membership', label: '会员' }, { value: 'rent', label: '房租' }, { value: 'utilities', label: '水电账单' }, { value: 'vehicle_inspection', label: '车辆年检' }, { value: 'custom', label: '自定义' }]} onValueChange={value => { if (value) update('templateKey', value); }} /></label><label>周期<Select label="周期" value={draft.recurrence.frequency} options={[{ value: 'once', label: '单次' }, { value: 'monthly', label: '每月' }, { value: 'yearly', label: '每年' }, { value: 'interval', label: '固定间隔' }]} onValueChange={value => { if (value) update('recurrence', { ...draft.recurrence, frequency: value }); }} /></label></>}
          <label className="full">提醒提前天数<Input value={offsetText} onChange={event => setOffsetText(event.target.value)} /></label>
          <label className="full">下一步操作<Input value={draft.actionGuide} onChange={event => update('actionGuide', event.target.value)} /></label>
        </div>
        <div className="ai-draft-actions"><Button variant="danger" disabled={busy} onClick={() => void confirmation.run({
          title: '丢弃草稿？', description: '丢弃后无法恢复这份草稿。', confirmLabel: '丢弃草稿',
        }, discard)}><Trash2 size={15} />丢弃草稿</Button><Button variant="primary" onClick={() => void confirm()} disabled={busy}>{busy ? '正在创建…' : '确认并创建'}</Button></div>
      </>}
    </section>
  </div>;
}
