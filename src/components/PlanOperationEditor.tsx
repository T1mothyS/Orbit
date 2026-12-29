import { useInlineDraft } from '../hooks/useInlineDraft';
import { useEffect, useId, useRef, useState } from 'react';
import { Save, X } from 'lucide-react';
import { Button, Checkbox, DatePicker, FormField, IconButton, Input, Select, Textarea, TimePicker, isCalendarDate, isClockTime } from '../ui';
import type { AiPlanOperation, AiSchedulePlan } from '../utils/chat-types';
import { isCycleMove } from '../utils/schedule-label';
import { definiteRejection } from '../utils/writeRecovery';
import { JsonRequestError } from '../services/json-client';
import { includesDraft, revisionOf } from '../services/plan-draft';
import { PlanDraftReview } from './PlanDraftReview';
import { draftPatch, hasDraftChanges, reviewDraft, startDraft, type Choices, type PlanDraft } from './plan-draft';
import { absolutePlanTime, movedPlanEnd } from './plan-edit-time';

type PlanOperationForm = PlanDraft['form'];
export type SavePlanEdit = (plan: AiSchedulePlan, key: string, patch: Record<string, unknown>) => Promise<void>;

export function PlanOperationEditor({ initial, row, latest, saving, onSave, onRead, onCancel }: {
  initial: AiSchedulePlan;
  row: AiPlanOperation;
  latest?: AiSchedulePlan;
  saving: boolean;
  onSave: SavePlanEdit;
  onRead: () => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(() => startDraft(initial, row, Intl.DateTimeFormat().resolvedOptions().timeZone));
  const { form, zone, timeSource: operation } = draft;
  const [pending, setPending] = useState<{ patch: Record<string, unknown>; checked: boolean }>();
  useInlineDraft(saving || !!pending || hasDraftChanges(draft));
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState<{ revision: number; choices: Choices }>();
  const revision = latest ? revisionOf(latest) : 0;
  const choices = selected?.revision === revision ? selected.choices : {};
  const comparison = pending && !pending.checked ? { kind: 'current' } as const : reviewDraft(draft, latest, choices);
  const reviewing = !!pending || comparison.kind !== 'current';
  const matched = !!pending && comparison.kind === 'compare' && includesDraft(comparison.combined.row, pending.patch);
  const editor = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [fieldError, setFieldError] = useState<{ field: 'title' | 'save'; message: string } | null>(null);
  // The date and time pickers already link their error to the input.
  const focusInvalid = (field: keyof PlanOperationForm) => {
    queueMicrotask(() => editor.current?.querySelector<HTMLElement>(`[data-plan-field="${field}"] input`)?.focus());
  };
  const cycle = isCycleMove(operation);
  useEffect(() => {
    if (cycle) editor.current?.querySelector('input')?.focus();
  }, [cycle]);
  const update = <K extends keyof PlanOperationForm>(key: K, value: PlanOperationForm[K]) => {
    setDraft(previous => ({ ...previous, form: { ...previous.form, [key]: value } }));
    setFieldError(current => current?.field === key ? null : current);
  };

  const withDuration = !form.isUnscheduled && form.type === 'event';
  const read = async () => {
    if (checking || !pending) return;
    setChecking(true);
    setFieldError(null);
    try {
      await onRead();
      setPending({ ...pending, checked: true });
    } catch {
      setFieldError({ field: 'save', message: '暂时无法核对，请稍后重试。' });
    } finally { setChecking(false); }
  };

  const save = async () => {
    if (reviewing || saving) return;
    if (!form.title.trim()) {
      setFieldError({ field: 'title', message: '标题不能为空' });
      return focusInvalid('title');
    }
    setFieldError(null);
    let patch: Record<string, unknown> | undefined;
    try {
      if (operation.type === 'create_recurring') {
        if (!isCalendarDate(form.anchorDate)) return focusInvalid('anchorDate');
        if (!isClockTime(form.reminderTime)) return focusInvalid('reminderTime');
      } else {
        if (!form.isUnscheduled && !isCalendarDate(form.startDate)) return focusInvalid('startDate');
        if (withDuration && !form.allDay && (form.endDate || form.endTime) && !isCalendarDate(form.endDate)) return focusInvalid('endDate');
        if (!form.isUnscheduled && !form.allDay) {
          if (!isClockTime(form.startTime)) return focusInvalid('startTime');
          if (withDuration && form.endTime && !isClockTime(form.endTime)) return focusInvalid('endTime');
        }
      }
      patch = draftPatch(draft);
      await onSave(draft.plan, row.key, patch);
      onCancel();
    } catch (error) {
      if (patch && (!definiteRejection(error) || error instanceof JsonRequestError && error.status === 409)) {
        setPending({ patch, checked: false });
      }
      setFieldError({ field: 'save', message: error instanceof Error ? error.message : '保存计划项失败' });
    }
  };

  const locked = reviewing || saving;
  const titleError = fieldError?.field === 'title' ? fieldError.message : undefined;
  function dateField(key: 'startDate' | 'anchorDate' | 'endDate', label: string) {
    const end = key === 'endDate';
    const change = (value: string) => update(key, value);
    return <div className="ai-plan-editor-date" data-plan-field={key}>
      <span>{label}</span>
      <DatePicker label={label} required={!end || !!form.endTime} disabled={locked || (end ? form.allDay : key === 'startDate' && form.isUnscheduled)}
        value={end && form.allDay ? movedPlanEnd(operation, form.startDate) : form[key]}
        onChange={change} onDraftChange={change} />
    </div>;
  }

  function timeField(key: 'startTime' | 'endTime' | 'reminderTime', label: string) {
    const end = key === 'endTime';
    return <div className="ai-plan-editor-date" data-plan-field={key}>
      <span>{label}</span>
      <TimePicker label={label} required={!end} value={end && form.allDay ? '' : form[key]}
        disabled={locked || (key !== 'reminderTime' && (form.isUnscheduled || form.allDay))}
        onChange={value => update(key, value)} />
    </div>;
  }

  return <div ref={editor} className="ai-plan-operation-editor">
    <div className="ai-plan-editor-head">
      <strong>编辑计划项</strong>
      <IconButton label="取消编辑" variant="quiet" onClick={onCancel} disabled={saving}><X size={16} /></IconButton>
    </div>
    <fieldset className="ai-plan-fields" disabled={locked}>
      {operation.type !== 'create_recurring' && absolutePlanTime(operation) &&
        <div className="orbit-plan-item-time">设备时区（{zone}）</div>}
      {!cycle && <div data-plan-field="title">
        <FormField id={titleId} label="标题" required error={titleError}>
          <Input id={titleId} autoFocus required value={form.title} aria-invalid={!!titleError || undefined}
            aria-describedby={titleError ? titleId + '-description' : undefined}
            onChange={event => update('title', event.target.value)} />
        </FormField>
      </div>}
      {cycle ? <>
        <strong>{operation.title}</strong>
        {dateField('startDate', '本周期安排日期')}
      </> : operation.type === 'create_recurring' ? <>
        <div className="ai-plan-editor-grid">
          {dateField('anchorDate', '起始日期')}
          {timeField('reminderTime', '提醒时间')}
        </div>
        <label>操作说明<Textarea rows={2} value={form.actionGuide} onChange={event => update('actionGuide', event.target.value)} /></label>
      </> : <>
        <label>类型<Select label="类型" value={form.isUnscheduled ? 'todo' : form.type} disabled={locked || form.isUnscheduled}
          options={[{ value: 'event', label: '日程' }, { value: 'todo', label: '待办' }]}
          onValueChange={value => { if (value === 'event' || value === 'todo') update('type', value); }} /></label>
        <div className="ai-plan-editor-grid">
          {dateField('startDate', '开始日期')}
          {timeField('startTime', '开始时间')}
        </div>
        {withDuration && <div className="ai-plan-editor-grid">
          {dateField('endDate', '结束日期')}
          {timeField('endTime', '结束时间')}
        </div>}
        <div className="ai-plan-editor-checks">
          <label><Checkbox label="全天" checked={form.allDay} disabled={locked || form.isUnscheduled}
            onCheckedChange={value => update('allDay', value)} />全天</label>
          <label><Checkbox label="无固定期限待办" checked={form.isUnscheduled} disabled={locked}
            onCheckedChange={value => update('isUnscheduled', value)} />无固定期限待办</label>
        </div>
        <label>地点<Input value={form.location} onChange={event => update('location', event.target.value)} /></label>
        <label>备注<Textarea rows={2} value={form.notes} onChange={event => update('notes', event.target.value)} /></label>
      </>}
    </fieldset>
    {fieldError?.field === 'save' && <p role="alert" className="orbit-inline-error">{fieldError.message}</p>}
    {reviewing ? <PlanDraftReview comparison={comparison} matched={matched} checked={!!pending?.checked}
      busy={checking} read={read} close={onCancel}
      choose={value => setSelected({ revision, choices: { ...choices, ...value } })}
      merge={value => {
        setPending(undefined);
        setSelected(undefined);
        setDraft(value);
        setFieldError(null);
        requestAnimationFrame(() => editor.current?.querySelector('input')?.focus());
      }} /> : <div className="ai-plan-editor-actions">
        <Button onClick={onCancel} disabled={saving}>取消</Button>
        <Button variant="primary" leadingIcon={<Save size={13} />} loading={saving}
          onClick={event => { if (event.detail <= 1) void save(); }}>{saving ? '保存中…' : '保存这项'}</Button>
      </div>}
  </div>;
}
