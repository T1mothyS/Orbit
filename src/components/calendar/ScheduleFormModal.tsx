import { usePageRequest } from '../../hooks/usePageRequest';
import type { ScheduleDraft } from '../../services/schedules';
import { ScheduleMatches, useScheduleVerification } from './ScheduleVerification';
import { hasScheduleOffset } from '../../utils/schedule-time';
import { uncertainWrite } from '../../utils/writeRecovery';
import { Calendar, CheckCircle2, Ellipsis, X } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { SCHEDULE_CATEGORIES } from '../../utils/scheduleCategories';
import { sameScheduleEdit } from '../../utils/schedule-changes';
import { initialTimes, linkedEditEnd, savedTimes } from './schedule-edit-time';
import { shiftDateKey } from './schedule-presentation';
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
  accountTimezone,
  editingSchedule,
  baselineSchedule,
  review,
  defaultCategory,
  onSave,
  onVerified,
  onClose,
  confirmDiscard = true,
}: {
  defaultDate: Date;
  accountTimezone?: string;
  editingSchedule?: Schedule | null;
  baselineSchedule?: Schedule;
  review?: { busy: boolean; showDraft: boolean; body: ReactNode; action: ReactNode };
  defaultCategory?: string;
  onVerified?: () => void;
  onSave: (s: ScheduleDraft) => void | Promise<void>;
  onClose: () => void;
  confirmDiscard?: boolean;
}) {
  const request = usePageRequest();
  const failure = useRef<HTMLParagraphElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const isEditing = !!editingSchedule;
  const dialogRef = useRef<HTMLDialogElement>(null), surface = useRef<HTMLDivElement>(null);
  useDialogLifecycle(dialogRef, true, '[aria-label="日程标题"]');
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { pending, matches, hold, check, resume } = useScheduleVerification(request, setError);
  const [dateValid, setDateValid] = useState(true);
  const [endDateValid, setEndDateValid] = useState(true);
  const [displayZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [form, setForm] = useState(() => ({
    type: (editingSchedule?.type || 'event') as 'event' | 'todo',
    title: editingSchedule?.title || '',
    ...initialTimes(editingSchedule, defaultDate, displayZone),
    isUnscheduled: editingSchedule?.is_unscheduled === true,
    all_day: editingSchedule?.all_day || false,
    location: editingSchedule?.location || '',
    category: editingSchedule?.category || (SCHEDULE_CATEGORIES.some(category => category.id === defaultCategory) ? defaultCategory! : 'other'),
    priority: (editingSchedule?.priority || 'medium') as 'high' | 'medium' | 'low',
    notes: editingSchedule?.notes || '',
    reminder: editingSchedule ? editingSchedule.reminders?.[0] || '' : '15',
    strong: true,
    calendarId: editingSchedule?.calendar_id || 'personal',
  }));

  const confirmation = useActionConfirmation();
  const initialForm = useRef(JSON.stringify(form));
  const saveFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (saving || !saveFocus.current) return;
    const control = saveFocus.current;
    saveFocus.current = null;
    if (control.isConnected) control.focus({ preventScroll: control !== titleInput.current });
  }, [saving, pending]);
  const isUnscheduled = form.type === 'todo' && form.isUnscheduled;
  const timed = !isUnscheduled && !form.all_day;
  const deviceTime = timed && accountTimezone && accountTimezone !== displayZone && editingSchedule &&
    !editingSchedule.all_day && !editingSchedule.is_unscheduled && hasScheduleOffset(editingSchedule.start_time);
  const invalidDateDraft = (!isUnscheduled && !dateValid) || (timed && form.type === 'event' && !endDateValid);
  function changed() {
    if (invalidDateDraft) return true;
    const touched = initialForm.current !== JSON.stringify(form);
    if (!baselineSchedule || !editingSchedule) return touched;
    // The initial fields may include an unsaved edit retained across a conflict.
    if (!touched) return !sameScheduleEdit(editingSchedule, baselineSchedule);
    try { return !sameScheduleEdit({ ...editingSchedule, ...formFields() }, baselineSchedule); }
    catch { return true; }
  }

  const dismiss = () => {
    if (savingRef.current || review?.busy) return;
    if (!confirmation.discard(confirmDiscard && changed(), onClose)) return;
    onClose();
  };
  useOverlayBackStack(true, dialogRef, dismiss);
  useSheetSwipeDismiss({ open: true, surface, layer: dialogRef, backdrop: dialogRef, dismiss, blocked: () => savingRef.current || !!review?.busy || confirmation.open });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setError('');
    setForm(prev => {
      if (prev[k] === v) return prev;
      const next = { ...prev, [k]: v };
      if (k === 'date' || k === 'endDate' || k === 'endTime') next.linkedEndInstant = undefined;
      if (k === 'date') {
        const elapsed = Date.parse(`${prev.endDate}T12:00Z`) - Date.parse(`${prev.date}T12:00Z`);
        next.endDate = shiftDateKey(String(v), Math.max(0, Math.round(elapsed / 86400000) || 0));
      }
      return next;
    });
  };

  const mode = isUnscheduled ? 'unscheduled' : form.all_day ? 'allDay' : 'timed';
  const legacyReminder = !reminders.some(option => option.value === form.reminder);
  const title = (isEditing ? '编辑' : '新增') + (form.type === 'todo' ? '待办' : '日程');

  function changeMode(value: ScheduleTimeMode) {
    if (value === mode) return;
    setError('');
    setForm(prev => ({ ...prev, linkedEndInstant: undefined, isUnscheduled: value === 'unscheduled', all_day: value === 'allDay' }));
  }

  useLayoutEffect(() => { if (!saving && error) failure.current?.focus(); }, [saving, error]);
  const verify = async () => {
    if (savingRef.current || !pending) return;
    savingRef.current = true;
    setSaving(true);
    try { await check(); }
    finally { savingRef.current = false; setSaving(false); }
  };
  function formFields() {
    const { startTime, endTime } = savedTimes(editingSchedule, form, displayZone);
    return {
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
      ...(timed && (!editingSchedule || form.reminder !== ((baselineSchedule ?? editingSchedule).reminders?.[0] || ''))
        ? { reminder_enabled: Boolean(form.reminder), ...(!editingSchedule ? { strong: form.strong } : {}) } : {}),
      reminders: isUnscheduled || (!timed && !editingSchedule?.all_day) ? [] : form.reminder === (editingSchedule?.reminders?.[0] || '')
        ? editingSchedule?.reminders || [] : form.reminder ? [form.reminder] : [],
      ...(isUnscheduled ? { is_repeated: false, repeat_rule: '' } : {}),
    };
  }

  const handleSave = async () => {
    if (pending || review) return;
    if (savingRef.current || !form.title.trim() || invalidDateDraft) return;
    if (!isUnscheduled && !form.all_day && (!isClockTime(form.startTime) || (form.type === 'event' && form.endTime && !isClockTime(form.endTime)))) { setError('请输入有效的时间（00:00–23:59）'); return; }
    let fields: ReturnType<typeof formFields>;
    try { fields = formFields(); }
    catch (cause) {
      setError(cause instanceof Error ? cause.message : '请核对日期和时间');
      return;
    }

    savingRef.current = true;
    saveFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSaving(true);
    setError('');
    try { await onSave(fields); }
    catch (cause) {
      if (uncertainWrite(cause)) {
        hold(fields);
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
          <IconButton variant="quiet" onClick={dismiss} disabled={saving || review?.busy} label="关闭日程编辑" className="schedule-editor-close">
            <X size={20} aria-hidden="true" />
          </IconButton>
        </header>
        <div className="schedule-form-scroll">
          {review?.body}
          {(!review || review.showDraft) && <fieldset disabled={saving || !!pending || !!review} className="schedule-form-fields">
            <div className="schedule-editor-kind" role="group" aria-label="事项类型">
              {(['event', 'todo'] as const).map(type => <Button key={type} variant="quiet" aria-pressed={form.type === type}
                leadingIcon={type === 'event' ? <Calendar size={16} aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
                onClick={() => {
                  setError('');
                  setForm(prev => prev.type === type ? prev : ({ ...prev, type, linkedEndInstant: undefined, isUnscheduled: type === 'todo' && prev.isUnscheduled }));
                }}>
                {type === 'event' ? '日程' : '待办'}
              </Button>)}
            </div>
            <label className="schedule-editor-field">标题
              <Input ref={titleInput} type="text" placeholder="输入日程标题..." aria-label="日程标题" value={form.title} maxLength={200} onChange={event => set('title', event.target.value)} />
            </label>
            <section className="schedule-editor-section" aria-label="时间安排">
              <h4><Calendar size={16} aria-hidden="true" />时间安排</h4>
              {deviceTime && <p className="schedule-editor-help">
                今日明细按账号时区（{accountTimezone}）显示，这里按设备时区（{displayZone}）编辑。
              </p>}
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
                      setForm(prev => ({ ...prev, startTime: value, ...(prev.type === 'event' && prev.endTime && prev.startTime !== value && isClockTime(value) ? linkedEditEnd(editingSchedule, prev, value, displayZone) : {}) }));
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
          </fieldset>}
        </div>
        {error && <p className="orbit-inline-error" ref={failure} tabIndex={-1} role="alert">{error}</p>}
        <ScheduleMatches matches={matches}
          onResume={() => { saveFocus.current = titleInput.current; resume(); }}
          onVerified={() => { window.dispatchEvent(new Event('orbit:data-change')); onVerified?.(); onClose(); }} />
        <footer className="schedule-editor-footer" aria-busy={saving || review?.busy}>
          <Button onClick={dismiss} disabled={saving || review?.busy}>取消</Button>
          {review ? review.action : pending ? <Button variant="primary" onClick={() => void verify()} disabled={saving}>{saving ? '核对中…' : '核对日程'}</Button>
          : <Button variant="primary" onClick={event => {
            // A fast check can put Save under the second click of a double-click.
            if (event.detail <= 1) void handleSave();
          }} disabled={saving || !form.title.trim() || invalidDateDraft}>
            {saving ? '保存中…' : isEditing ? '保存修改' : '添加日程'}
          </Button>}
        </footer>
      </div>
    </dialog>
  );
}
