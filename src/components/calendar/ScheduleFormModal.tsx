import { useAuth } from '../../hooks/useAuth';
import { uncertainWrite } from '../../utils/writeRecovery';
import { Calendar, CheckCircle2, Ellipsis, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { SCHEDULE_CATEGORIES } from '../../utils/scheduleCategories';
import { formatTime, toDateKey, shiftDateKey, linkedEndTime } from './schedule-presentation';
import type { Schedule } from './schedule-types';
import { Button, Checkbox, DatePicker, IconButton, Input, StepSlider, Textarea, TimePicker, isClockTime, useActionConfirmation } from '../../ui';
import { useOverlayBackStack } from '../../hooks/useOverlayBackStack';
import { useSheetSwipeDismiss } from '../../hooks/useMobileGesture';
import { useDialogLifecycle } from '../../hooks/useDialogLifecycle';

import { ScheduleTimeModeSwitch, type ScheduleTimeMode } from './ScheduleChoices';

const categories = SCHEDULE_CATEGORIES.map(category => ({ value: category.id, label: category.name, tone: category.id }));
const priorities = [
  { value: 'low', label: '低', tone: 'life' },
  { value: 'medium', label: '中', tone: 'travel' },
  { value: 'high', label: '高', tone: 'health' },
];
const reminders = [
  { value: '', label: '不提醒', tone: 'other' },
  { value: '5', label: '5 分钟', tone: 'life' },
  { value: '15', label: '15 分钟', tone: 'work' },
  { value: '30', label: '30 分钟', tone: 'violet' },
  { value: '60', label: '1 小时', tone: 'social' },
];

export function ScheduleFormModal({
  defaultDate,
  editingSchedule,
  defaultCategory,
  onSave,
  onClose,
  confirmDiscard = true,
}: {
  defaultDate: Date;
  editingSchedule?: Schedule | null;
  defaultCategory?: string;
  onSave: (s: Partial<Schedule> & { reminder_enabled?: boolean; strong?: boolean }) => void | Promise<void>;
  onClose: () => void;
  confirmDiscard?: boolean;
}) {
  const { authHeaders } = useAuth();
  const [pending, setPending] = useState<{ title: string; start: string }>();
  const [matches, setMatches] = useState<Schedule[]>([]);
  const failure = useRef<HTMLParagraphElement>(null);
  const isEditing = !!editingSchedule;
  const dialogRef = useRef<HTMLDialogElement>(null), surface = useRef<HTMLDivElement>(null);
  useDialogLifecycle(dialogRef, true, '[aria-label="日程标题"]');
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [dateValid, setDateValid] = useState(true);
  const [endDateValid, setEndDateValid] = useState(true);
  const [form, setForm] = useState({
    type: (editingSchedule?.type || 'event') as 'event' | 'todo',
    title: editingSchedule?.title || '',
    date: editingSchedule?.is_unscheduled ? '' : editingSchedule
      ? editingSchedule.start_time.split('T')[0]
      : toDateKey(defaultDate),
    isUnscheduled: editingSchedule?.is_unscheduled === true,
    startTime: editingSchedule && !editingSchedule.all_day
      ? formatTime(editingSchedule.start_time)
      : '09:00',
    endTime: editingSchedule?.type === 'event' && !editingSchedule.all_day
      ? editingSchedule.end_time ? formatTime(editingSchedule.end_time) : ''
      : '10:00',
    endDate: editingSchedule?.end_time
      ? editingSchedule.end_time.slice(0, 10)
      : editingSchedule ? editingSchedule.start_time.split('T')[0] : toDateKey(defaultDate),
    all_day: editingSchedule?.all_day || false,
    location: editingSchedule?.location || '',
    category: editingSchedule?.category || (SCHEDULE_CATEGORIES.some(category => category.id === defaultCategory) ? defaultCategory! : 'other'),
    priority: (editingSchedule?.priority || 'medium') as 'high' | 'medium' | 'low',
    notes: editingSchedule?.notes || '',
    reminder: editingSchedule ? editingSchedule.reminders?.[0] || '' : '15',
    strong: true,
    calendarId: editingSchedule?.calendar_id || 'personal',
  });

  const confirmation = useActionConfirmation();
  const initialForm = useRef(JSON.stringify(form));
  const saveFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { if (!saving && saveFocus.current?.isConnected) { saveFocus.current.focus({preventScroll:true}); saveFocus.current = null; } }, [saving]);
  const isUnscheduled = form.type === 'todo' && form.isUnscheduled;
  const timed = !isUnscheduled && !form.all_day;
  const invalidDateDraft = (!isUnscheduled && !dateValid) || (timed && form.type === 'event' && !endDateValid);
  const dismiss = () => {
    if (savingRef.current) return;
    if (!confirmation.discard(confirmDiscard && (invalidDateDraft || initialForm.current !== JSON.stringify(form)), onClose)) return;
    onClose();
  };
  useOverlayBackStack(true, dialogRef, dismiss);
  useSheetSwipeDismiss({ open: true, surface, layer: dialogRef, backdrop: dialogRef, dismiss, blocked: () => savingRef.current || confirmation.open });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setError('');
    setForm(prev => ({ ...prev, [k]: v, ...(k === 'date' ? {
      endDate: shiftDateKey(String(v), Math.max(0, Math.round((Date.parse(`${prev.endDate}T12:00Z`) - Date.parse(`${prev.date}T12:00Z`)) / 86400000) || 0)),
    } : {}) }));
  };
  const mode = isUnscheduled ? 'unscheduled' : form.all_day ? 'allDay' : 'timed';
  const legacyReminder = !reminders.some(option => option.value === form.reminder);
  const title = (isEditing ? '编辑' : '新增') + (form.type === 'todo' ? '待办' : '日程');

  function changeMode(value: ScheduleTimeMode) {
    setError('');
    setForm(prev => ({ ...prev, isUnscheduled: value === 'unscheduled', all_day: value === 'allDay' }));
  }

  useLayoutEffect(() => { if (!saving && error) failure.current?.focus(); }, [saving, error]);
  const verify = async () => {
    if (savingRef.current || !pending) return;
    savingRef.current = true;
    setSaving(true); setMatches([]);
    try {
      const response = await fetch('/api/schedules', { headers: authHeaders(), cache: 'no-store', signal: AbortSignal.timeout(15000) });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.schedules)) throw new Error();
      const found = (data.schedules as Schedule[]).filter(item => editingSchedule ? item.id === editingSchedule.id
        : item.title === pending.title || (!isUnscheduled && item.start_time === pending.start));
      if (found.length) {
        setMatches(found);
        setError(isEditing ? '请核对已保存的内容。' : '找到相似日程，请核对后再决定。');
      } else if (isEditing) setError('暂未找到原日程，请稍后再核对。');
      else {
        setPending(undefined);
        setError('未查到相同标题或时间的日程，可以重新提交。');
      }
    } catch { setError('暂时无法核对，连接恢复后请再试。'); }
    finally { savingRef.current = false; setSaving(false); }
  };
  const handleSave = async () => {
    if (pending) return;
    if (savingRef.current || !form.title.trim() || invalidDateDraft) return;
    if (!isUnscheduled && !form.all_day && (!isClockTime(form.startTime) || (form.type === 'event' && form.endTime && !isClockTime(form.endTime)))) { setError('请输入有效的时间（00:00–23:59）'); return; }
    if (!isUnscheduled && (!/^\d{4}-\d{2}-\d{2}$/.test(form.date) || Number.isNaN(Date.parse(form.date)))) {
      setError('请选择执行日期'); return;
    }
    const startTime = isUnscheduled
      ? editingSchedule?.start_time || new Date().toISOString()
      : form.all_day
      ? `${form.date}T00:00:00`
      : `${form.date}T${form.startTime}:00`;
    // 待办是时间点；结束时间只属于有持续时长的事件。
    const endDate = form.endDate || form.date;
    const endTime = form.type !== 'event' ? ''
      : form.all_day ? (editingSchedule?.all_day && editingSchedule.end_time ? `${endDate}T00:00:00` : '')
      : form.endTime ? `${endDate}T${form.endTime}:00` : '';
    if (endTime && endTime < startTime) { setError('结束时间不能早于开始时间'); return; }

    savingRef.current = true;
    saveFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSaving(true);
    setError('');
    try { await onSave({
      type: form.type,
      title: form.title.trim(),
      calendar_id: form.calendarId,
      start_time: startTime,
      end_time: endTime,
      all_day: isUnscheduled ? false : form.all_day,
      is_unscheduled: isUnscheduled,
      location: form.location,
      notes: form.notes,
      category: form.category,
      priority: form.priority,
      ...(timed && (!editingSchedule || form.reminder !== (editingSchedule.reminders?.[0] || ''))
        ? { reminder_enabled: Boolean(form.reminder), ...(!editingSchedule ? { strong: form.strong } : {}) } : {}),
      reminders: isUnscheduled || (!timed && !editingSchedule?.all_day) ? [] : form.reminder === (editingSchedule?.reminders?.[0] || '')
        ? editingSchedule?.reminders || [] : form.reminder ? [form.reminder] : [],
      ...(isUnscheduled ? { is_repeated: false, repeat_rule: '' } : {}),
    }); } catch (cause) {
      if (uncertainWrite(cause)) {
        setPending({ title: form.title.trim(), start: startTime });
        setError('保存结果待核对，填写的内容已保留。');
      } else setError(cause instanceof Error ? cause.message : '保存失败，请重试。');
    } finally { savingRef.current = false; setSaving(false); }
  };

  return (
    <dialog ref={dialogRef} aria-label={title}
      className="orbit-dialog-viewport fixed inset-0 z-50 flex items-center justify-center schedule-editor-dialog"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); dismiss(); }}
      onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      {confirmation.dialog}
      <div ref={surface} className="schedule-form-modal" data-schedule-kind={form.type}>
        <header className="schedule-editor-header">
          <h3 className="schedule-form-heading">{title}</h3>
          <IconButton variant="quiet" onClick={dismiss} disabled={saving} label="关闭日程编辑" className="schedule-editor-close">
            <X size={20} aria-hidden="true" />
          </IconButton>
        </header>
        <div className="schedule-form-scroll">
          <fieldset disabled={saving || !!pending} className="schedule-form-fields">
            <div className="schedule-editor-kind" role="group" aria-label="事项类型">
              {(['event', 'todo'] as const).map(type => <Button key={type} variant="quiet" aria-pressed={form.type === type}
                leadingIcon={type === 'event' ? <Calendar size={16} aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
                onClick={() => {
                  setError('');
                  setForm(prev => ({ ...prev, type, isUnscheduled: type === 'todo' && prev.isUnscheduled }));
                }}>
                {type === 'event' ? '日程' : '待办'}
              </Button>)}
            </div>
            <label className="schedule-editor-field">标题
              <Input type="text" placeholder="输入日程标题..." aria-label="日程标题" value={form.title} maxLength={200} onChange={event => set('title', event.target.value)} />
            </label>
            <section className="schedule-editor-section" aria-label="时间安排">
              <h4><Calendar size={16} aria-hidden="true" />时间安排</h4>
              <ScheduleTimeModeSwitch value={mode} canBeUnscheduled={form.type === 'todo'} onChange={changeMode} />
              {isUnscheduled ? <p className="schedule-editor-help">完成前持续保留，可随时再安排日期。</p> : <>
                <div className={'schedule-editor-grid' + (timed ? ' is-pair' : '')}>
                  <div className="schedule-editor-field"><span>日期</span>
                    <DatePicker id="schedule-date-input" label="日期" value={form.date} required
                      onChange={value => set('date', value)} onValidityChange={setDateValid} />
                  </div>
                  {timed && <div className="schedule-editor-field">
                    <span>{form.type === 'event' ? '开始时间' : '待办时间点'}</span>
                    <TimePicker value={form.startTime} label={form.type === 'event' ? '开始' : '时间点'} onChange={value => {
                      setError('');
                      setForm(prev => ({ ...prev, startTime: value, ...(prev.type === 'event' && prev.endTime && isClockTime(value) ? linkedEndTime(prev.date, value, prev.endDate, prev.endTime) : {}) }));
                    }} />
                  </div>}
                </div>
                {timed && form.type === 'event' && <div className="schedule-editor-grid is-pair">
                  <div className="schedule-editor-field"><span>结束日期 <small>选填</small></span>
                    <DatePicker label="结束日期" value={form.endDate} min={form.date}
                      onChange={value => set('endDate', value)} onValidityChange={setEndDateValid} />
                  </div>
                  <div className="schedule-editor-field"><span>结束时间 <small>选填</small></span>
                    <TimePicker value={form.endTime} label="结束" required={false} onChange={value => set('endTime', value)} />
                  </div>
                </div>}
                {timed && <>
                  <StepSlider label="提醒" value={form.reminder} options={reminders} onChange={value => set('reminder', value)} />
                  {!editingSchedule && form.reminder && <label className="schedule-editor-help"><Checkbox label="Android 强提醒" checked={form.strong}
                    onCheckedChange={checked => set('strong', checked === true)} /><span>Android 强提醒</span></label>}
                  {legacyReminder && <p className="schedule-editor-help">
                    {/^[0-9]+$/.test(form.reminder) ? `当前提醒：提前 ${form.reminder} 分钟` : '当前提醒已保留'}
                  </p>}
                </>}
              </>}
            </section>
            <section className="schedule-editor-section" aria-label="补充信息">
              <h4><Ellipsis size={17} aria-hidden="true" />补充信息</h4>
              <div className="schedule-editor-choice-pair">
                <StepSlider label="分类" value={form.category} options={categories} onChange={value => set('category', value)} />
                <StepSlider label="优先级" value={form.priority} options={priorities}
                  onChange={value => set('priority', value as typeof form.priority)} />
              </div>
              <label className="schedule-editor-field">地点 <small>选填</small>
                <Input type="text" placeholder="添加地点" value={form.location} onChange={event => set('location', event.target.value)} />
              </label>
              <label className="schedule-editor-field">备注 <small>选填</small>
                <Textarea placeholder="添加补充说明" rows={2} value={form.notes} onChange={event => set('notes', event.target.value)} />
              </label>
            </section>
          </fieldset>
        </div>
        {error && <p className="orbit-inline-error" ref={failure} tabIndex={-1} role="alert">{error}</p>}
        {!!matches.length && <div className="schedule-verification">
          {matches.map(item => <p key={item.id}><strong>{item.title}</strong> · {item.is_unscheduled ? '待安排' : item.start_time.replace('T', ' ')}
            {item.location && ' · ' + item.location}{item.notes && ' · ' + item.notes}</p>)}
          <Button variant="quiet" onClick={() => { setPending(undefined); setMatches([]); setError(''); }}>
            {isEditing ? '未保存，继续编辑' : '都不是本次新增'}</Button>
          <Button variant="quiet" onClick={() => { window.dispatchEvent(new Event('orbit:data-change')); onClose(); }}>已保存，关闭</Button>
        </div>}
        <footer className="schedule-editor-footer" aria-busy={saving}>
          <Button onClick={dismiss} disabled={saving}>取消</Button>
          {pending ? <Button variant="primary" onClick={() => void verify()} disabled={saving}>{saving ? '核对中…' : '核对日程'}</Button>
          : <Button variant="primary" onClick={() => void handleSave()} disabled={saving || !form.title.trim() || invalidDateDraft}>
            {saving ? '保存中…' : isEditing ? '保存修改' : '添加日程'}
          </Button>}
        </footer>
      </div>
    </dialog>
  );
}
