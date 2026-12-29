import { useInlineDraft } from '../../hooks/useInlineDraft';
import { type FormEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { OrbitDialog } from '../../components/OrbitDialog';
import type { ReminderTask, ReminderTaskType } from '../../reminder-types';
import { definiteRejection } from '../../utils/writeRecovery';
import { JsonRequestError } from '../../services/json-client';
import { Button, DatePicker, SurfaceButton, InlineNotice, Input, RequiredMark, Select, TimePicker } from '../../ui';
import { requestError } from '../../utils/request-error';
import { ReminderComparison } from './ReminderComparison';
import {
  configToForm, cycleDay, editableTask, initialForm, maxOffset, openPeriod, reminderChanges,
  reminderOffsets, templates, type FormState,
} from './reminderForm';
import type { useReminderTasks } from './useReminderTasks';

type Props = Pick<ReturnType<typeof useReminderTasks>, 'api' | 'load'> & {
  now: Date; task: ReminderTask | null; initialType: ReminderTaskType; initialName?: string;
  inCard?: boolean; onClose: () => void; onSaved: (task: ReminderTask, checked: boolean) => void;
};

export function ReminderEditor({ now, api, load, task, initialType, initialName, inCard, onClose, onSaved }: Props) {
  const dateId = useId();
  const [editing, setEditing] = useState(task);
  const today = cycleDay(editing?.timezone, now);
  const [formContainer, setFormContainer] = useState<HTMLFormElement | null>(null);
  const [form, setForm] = useState<FormState>(() => task ? configToForm(task)
    : { ...initialForm(today), type: initialType, name: initialName || '' });
  const baseline = useRef(form);
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [review, setReview] = useState<'conflict' | 'uncertain' | null>(null);
  const [comparison, setComparison] = useState<ReminderTask | null>(null);
  const [similar, setSimilar] = useState<ReminderTask[] | null>(null);
  const compareButton = useRef<HTMLButtonElement>(null);
  const feedbackText = useRef<HTMLParagraphElement>(null);
  const returning = useRef(false);
  useLayoutEffect(() => {
    if (comparison) returning.current = true;
    else if (returning.current) {
      returning.current = false;
      (feedbackText.current ?? compareButton.current)?.focus();
    }
  }, [comparison]);
  const locked = review === 'uncertain';
  const badOffsets = reminderOffsets(form) === null;
  // A name passed by the command is still unsaved, even before the first edit.
  useInlineDraft(!!inCard && (saving || !!review || badOffsets
    || JSON.stringify(reminderChanges(form, editing))
      !== JSON.stringify(reminderChanges({ ...baseline.current, name: '' }, editing))));
  const updateForm = (key: keyof FormState, value: string) => {
    setFeedback('');
    setForm(current => {
      // The visible interval is specific to its frequency. A fixed-day
      // interval must not silently become the number of months or years.
      if (key === 'frequency' && current.frequency !== value) {
        const interval = baseline.current.frequency === value ? baseline.current.ruleInterval : '1';
        return { ...current, frequency: value as FormState['frequency'], ruleInterval: interval };
      }
      return { ...current, [key]: value };
    });
  };

  const finish = (saved: ReminderTask, checked = false) => {
    window.dispatchEvent(new Event('orbit:data-change'));
    onSaved(saved, checked);
  };

  const saveTask = async (event: FormEvent) => {
    event.preventDefault();
    if (busy.current || comparison || locked) return;
    busy.current = true;
    setError(''); setFeedback(''); setReview(null);
    setSaving(true);
    try {
      const saved = await api.save(editing, reminderChanges(form, editing));
      finish(saved);
    } catch (reason) {
      if (reason instanceof JsonRequestError && reason.status === 409 && editing) {
        setReview('conflict');
        setError(reason.message);
      } else if (definiteRejection(reason)) {
        setError(reason.message);
      } else {
        // A reported service outage used to offer immediate retry. First
        // check the list, so a lost response cannot create a second reminder.
        if (!editing && reason instanceof JsonRequestError && reason.status === 503 && reason.reported) {
          const rows = await load();
          if (rows && !rows.some(row => row.name === form.name.trim() && row.type === form.type)) {
            setError(reason.message + '。已核对列表，暂未找到同名提醒。');
            return;
          }
        }
        setReview('uncertain');
        setError('保存结果尚未确认。请先核对提醒，避免重复提交。');
      }
    } finally { busy.current = false; setSaving(false); }
  };

  const check = async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setSimilar(null);
    try {
      const rows = await load();
      if (!rows) return setError('暂时无法读取最新内容。草稿已保留，请稍后再核对。');
      if (!editing) {
        const matches = rows.filter(row => row.name === form.name.trim() && row.type === form.type);
        setSimilar(matches);
        setError(matches.length ? '找到同名提醒，请核对是否已经创建。' : '目前未找到同名提醒，请确认是否需要重新提交。');
        return;
      }
      const current = rows.find(row => row.id === editing.id);
      if (!current || !editableTask(current) || current.type !== editing.type || (editing.revision && !current.revision)) {
        return setError('未找到可核对的原提醒。已保留草稿，请核对最新列表。');
      }
      setComparison(current);
    } catch (reason) {
      setError(requestError(reason, '暂时无法读取最新内容。'));
    } finally { busy.current = false; setSaving(false); }
  };

  const applyComparison = (latest: ReminderTask, next: FormState) => {
    setEditing(latest);
    baseline.current = configToForm(latest);
    setForm(next);
    setComparison(null); setError(''); setReview(null);
    setFeedback(JSON.stringify(next) === JSON.stringify(baseline.current)
      ? '已核对，当前内容与最新记录一致。' : '草稿已更新，请核对后保存。');
  };

  const maximum = maxOffset[form.type];
  const title = editing ? '编辑周期提醒' : '新建周期提醒';
  const setupForm = (close: () => void) => (
    <form ref={setFormContainer} className={inCard ? "reminder-inline-form reminder-setup" : "reminder-modal reminder-setup"} onSubmit={saveTask} onInvalidCapture={event => {
      const details = (event.target as HTMLElement).closest('details');
      if (details) details.open = true;
    }}>
      {!inCard && <div className="modal-head"><h2>{title}</h2><SurfaceButton className="icon-button" onClick={close} disabled={saving} aria-label="关闭周期提醒编辑"><X size={17} /></SurfaceButton></div>}
      {comparison && editing ? <ReminderComparison original={editing} latest={comparison} draft={form}
        onCancel={() => setComparison(null)} onUpdate={next => applyComparison(comparison, next)} /> : <>
      <div className="reminder-setup-body">
      {error && <div className="reminder-feedback"><InlineNotice tone="danger" title={error} /></div>}
      {feedback && <p ref={feedbackText} tabIndex={-1} className="reminder-feedback" role="status">{feedback}</p>}
      {review && <div className="reminder-review">
        {similar?.map(row => <section key={row.id} className="reminder-similar">
          <p>{row.name} · {row.currentCycle?.dueDate || '尚未生成'} · {row.config.reminderTime}</p>
          <p>{row.enabled ? '已启用' : '已暂停'} · 提前提醒天数 {row.config.reminderOffsets?.join('、') || '未设置'}</p>
          <Button onClick={() => finish(row, true)} disabled={saving}>已找到这条提醒</Button>
        </section>)}
        <div className="reminder-recovery-actions">
          <Button ref={compareButton} onClick={check} disabled={saving}>{saving ? '正在核对…' : editing ? '对照最新内容' : '核对提醒'}</Button>
          {similar && <Button variant="quiet" disabled={saving} onClick={() => {
            setReview(null); setSimilar(null); setError(''); setFeedback('草稿已保留，请核对后再提交。');
          }}>确认未创建，继续编辑</Button>}
        </div>
      </div>}
      <fieldset className="orbit-form-fields" disabled={saving || locked}>
      <div className="reminder-setup-types" role="group" aria-label="任务类型" onKeyDown={event => {
        if (editing || locked || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const types: ReminderTaskType[] = ['credit_card', 'sim', 'generic'];
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
        const focused = buttons.indexOf(event.target as HTMLButtonElement);
        const index = focused < 0 ? types.indexOf(form.type) : focused;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? 2 : (index + (event.key === 'ArrowRight' ? 1 : 2)) % 3;
        event.preventDefault();
        updateForm('type', types[next]);
        buttons[next]?.focus();
      }}>
        <Button variant="quiet" disabled={saving || !!editing || locked} aria-pressed={form.type === 'credit_card'} onClick={() => updateForm('type', 'credit_card')}>信用卡</Button>
        <Button variant="quiet" disabled={saving || !!editing || locked} aria-pressed={form.type === 'sim'} onClick={() => updateForm('type', 'sim')}>SIM 卡</Button>
        <Button variant="quiet" disabled={saving || !!editing || locked} aria-pressed={form.type === 'generic'} onClick={() => updateForm('type', 'generic')}>生活事务</Button>
      </div>
      <div className="reminder-setup-grid reminder-setup-identity">
        <label className="form-label"><span>任务名称<RequiredMark /></span><Input required pattern=".*\S.*" title="请填写任务名称" value={form.name} onChange={event => updateForm('name', event.target.value)} placeholder={form.type === 'credit_card' ? '例如：信用卡还款' : form.type === 'sim' ? '例如：手机卡保号' : '例如：房租'} /></label>
        <label className="form-label"><span>提醒时间<RequiredMark /></span><TimePicker label="提醒时间" disabled={saving || locked} value={form.reminderTime} onChange={value => updateForm('reminderTime', value)} /></label>
      </div>
      {form.type === 'credit_card' ? <div>
        <div className="reminder-setup-grid reminder-setup-credit">
          <label className="form-label reminder-setup-number"><span>每月账单日<RequiredMark /></span><Input type="number" min="1" max="31" required value={form.statementDay} onChange={event => updateForm('statementDay', event.target.value)} /></label>
          <label className="form-label reminder-setup-number"><span>还款日<RequiredMark /></span><Input type="number" min="1" max="31" required value={form.paymentDay} onChange={event => updateForm('paymentDay', event.target.value)} /></label>
          <div className="form-label"><span>还款日属于</span><Select variant="inline" label="还款日属于" portalContainer={formContainer} disabled={saving || locked} value={form.paymentMonthOffset} onValueChange={value => updateForm('paymentMonthOffset', value || '0')} options={[{ value: '1', label: '出账次月' }, { value: '0', label: '出账当月' }]} /></div>
        </div>
        {(Number(form.statementDay) > 28 || Number(form.paymentDay) > 28) &&
          <p className="reminder-setup-hint">没有该日期的月份按最后一天计算。</p>}
      </div> : form.type === 'sim' ? <div>
        <div className="reminder-setup-grid">
          <label className="form-label"><span>运营商<RequiredMark /></span><Input required value={form.provider} onChange={event => updateForm('provider', event.target.value)} placeholder="例如：中国移动" /></label>
          <label className="form-label"><span>号码（建议脱敏）<RequiredMark /></span><Input required value={form.numberMasked} onChange={event => updateForm('numberMasked', event.target.value)} placeholder="例如：138****1234" /></label>
          <label className="form-label reminder-setup-number"><span>周期天数<RequiredMark /></span><Input type="number" min="1" max="3650" required value={form.intervalDays} onChange={event => updateForm('intervalDays', event.target.value)} /></label>
          <div className="form-label"><label htmlFor={dateId + '-last-operation'}>上一次有效操作日期<RequiredMark /></label>
            <DatePicker today={today} id={dateId + '-last-operation'} label="上一次有效操作日期" disabled={saving || locked} required value={form.lastOperationDate}
            onChange={value => updateForm('lastOperationDate', value)} onDraftChange={value => updateForm('lastOperationDate', value)} /></div>
        </div>
        <p className="reminder-setup-hint">下一周期会从实际完成日期重新计算。</p>
      </div> : <div className="reminder-setup-grid">
        <div className="form-label"><span>周期类型</span><Select label="周期类型" portalContainer={formContainer} disabled={saving || locked} value={form.frequency} onValueChange={value => updateForm('frequency', value || 'once')} options={[{ value: 'once', label: '单次' }, { value: 'monthly', label: '每月' }, { value: 'yearly', label: '每年' }, { value: 'interval', label: '固定间隔' }]} /></div>
        <div className="form-label"><label htmlFor={dateId + '-anchor'}>本期到期日<RequiredMark /></label>
          <DatePicker today={today} id={dateId + '-anchor'} label="本期到期日" required disabled={saving || locked || !!editing?.currentCycle && !openPeriod(editing)} value={form.anchorDate}
          onChange={value => updateForm('anchorDate', value)} onDraftChange={value => updateForm('anchorDate', value)} /></div>
        {form.frequency === 'monthly' && <label className="form-label reminder-setup-number"><span>每月几号<RequiredMark /></span><Input aria-label="每月几号" type="number" min="1" max="31" required value={form.dayOfMonth} onChange={event => updateForm('dayOfMonth', event.target.value)} /><small>不存在该日时按月末</small></label>}
        {form.frequency === 'yearly' && <div className="reminder-setup-grid reminder-setup-date-pair"><label className="form-label reminder-setup-number"><span>月份<RequiredMark /></span><Input type="number" min="1" max="12" required value={form.month} onChange={event => updateForm('month', event.target.value)} /></label><label className="form-label reminder-setup-number"><span>日期<RequiredMark /></span><Input type="number" min="1" max="31" required value={form.dayOfMonth} onChange={event => updateForm('dayOfMonth', event.target.value)} /></label></div>}
        {form.frequency === 'interval' && <div className="reminder-setup-grid reminder-setup-date-pair"><label className="form-label reminder-setup-number"><span>间隔<RequiredMark /></span><Input type="number" min="1" max="120" required value={form.ruleInterval} onChange={event => updateForm('ruleInterval', event.target.value)} /></label><div className="form-label"><span>单位</span><Select label="单位" portalContainer={formContainer} disabled={saving || locked} value={form.intervalUnit} onValueChange={value => updateForm('intervalUnit', value || 'day')} options={[{ value: 'day', label: '天' }, { value: 'month', label: '月' }, { value: 'year', label: '年' }]} /></div></div>}
        {form.frequency !== 'once' && <div className="form-label"><span>下一周期依据</span><Select label="下一周期依据" portalContainer={formContainer} disabled={saving || locked} value={form.advancePolicy} onValueChange={value => updateForm('advancePolicy', value || 'calendar')} options={[{ value: 'calendar', label: '按原定日历' }, { value: 'completion', label: '按实际完成日' }]} /></div>}
      </div>}
      <details className="reminder-setup-more">
        <summary><span>更多设置</span><span className="reminder-setup-summary">{form.reminderOffsets.trim() ? '提前 ' + form.reminderOffsets + ' 天' : '未设置提前提醒'} · {{ high: '高', medium: '中', low: '低' }[form.priority]}优先级{form.type === 'generic' ? ` · ${templates.find(item => item.key === form.templateKey)?.name}` : ''}</span><ChevronDown size={16} aria-hidden="true" /></summary>
        <div className="reminder-setup-grid">
          {form.type === 'generic' && <div className="form-label reminder-setup-full"><span>事务模板</span><Select label="事务模板" portalContainer={formContainer} disabled={saving || locked} value={form.templateKey} onValueChange={value => updateForm('templateKey', value || 'custom')} options={templates.map(item => ({ value: item.key, label: item.name }))} /></div>}
          {form.type === 'generic' && (form.frequency === 'monthly' || form.frequency === 'yearly') &&
            <label className="form-label reminder-setup-number"><span>间隔（{form.frequency === 'monthly' ? '月' : '年'}）<RequiredMark /></span>
              <Input type="number" min="1" max="120" required value={form.ruleInterval} onChange={event => updateForm('ruleInterval', event.target.value)} />
            </label>}
          <label className="form-label">提前提醒天数<Input aria-label="提前提醒天数" ref={node => node?.setCustomValidity(badOffsets ? '请输入 0 到 ' + maximum + ' 之间的整数，用逗号分隔。' : '')}
            aria-invalid={badOffsets} aria-describedby={dateId + '-offsets'} value={form.reminderOffsets} onChange={event => updateForm('reminderOffsets', event.target.value)} placeholder="例如：30,7,1" /><small id={dateId + '-offsets'}>{badOffsets ? '请填写 0 到 ' + maximum + ' 之间的整数' : '逗号分隔，0 表示当天提醒'}</small></label>
          <div className="form-label"><span>优先级</span><Select label="优先级" portalContainer={formContainer} disabled={saving || locked} value={form.priority} onValueChange={value => updateForm('priority', value || 'medium')} options={[{ value: 'high', label: '高' }, { value: 'medium', label: '中' }, { value: 'low', label: '低' }]} /></div>
          {form.type === 'sim' && <label className="form-label reminder-setup-full">国家/地区<Input value={form.region} onChange={event => updateForm('region', event.target.value)} placeholder="例如：中国大陆" /></label>}
          {form.type !== 'credit_card' && <label className="form-label reminder-setup-full">建议操作<Input value={form.actionGuide} onChange={event => updateForm('actionGuide', event.target.value)} /></label>}
        </div>
      </details>
      </fieldset>
      </div>
      <div className="modal-foot">{!inCard && <Button variant="quiet" onClick={close} disabled={saving}>取消</Button>}<Button type="submit" variant="primary" disabled={saving || locked}>{saving ? review ? '核对中…' : '保存中…' : editing ? '保存修改' : '创建提醒'}</Button></div>
      </>}
    </form>
  );
  if (inCard) return setupForm(onClose);
  return <OrbitDialog className="reminder-setup-dialog" label={title} onClose={onClose} busy={saving} error={error}
    discardMessage="放弃修改后，尚未保存的内容将丢失。是否继续？"
    canClose={() => JSON.stringify(form) === JSON.stringify(baseline.current)}>
    {setupForm}
  </OrbitDialog>;
}
