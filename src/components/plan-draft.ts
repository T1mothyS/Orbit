import type { AiPlanOperation, AiSchedulePlan } from '../utils/chat-types';
import { hasScheduleOffset, scheduleFields, scheduleOffsetLabel } from '../utils/schedule-time';
import { isCycleMove } from '../utils/schedule-label';
import { samePlanRows, revisionOf } from '../services/plan-draft';
import { changedPlanTimes, planEditTimes, timing, movedPlanEnd } from './plan-edit-time';

type Form = ReturnType<typeof operationToForm>;
type Field = 'title' | 'timing' | 'location' | 'notes' | 'anchorDate' | 'reminderTime' | 'actionGuide';
export type Choices = Partial<Record<Field, 'mine' | 'latest'>>;
export type PlanDraft = { plan: AiSchedulePlan; row: AiPlanOperation; timeSource: AiPlanOperation; zone: string; original: Readonly<Form>; form: Form };

export const fieldNames: Record<Field, string> = {
  title: '标题', timing: '日期和时间', location: '地点', notes: '备注',
  anchorDate: '起始日期', reminderTime: '提醒时间', actionGuide: '操作说明',
};

function operationToForm(operation: AiPlanOperation, zone: string) {
  return {
    title: operation.title || '', ...planEditTimes(operation, zone),
    location: operation.location || '', notes: operation.notes || '',
    anchorDate: operation.recurrence?.anchorDate || operation.startTime?.slice(0, 10) || '',
    reminderTime: operation.recurrence?.reminderTime || '12:00',
    actionGuide: operation.notes || '',
  };
}

export function startDraft(plan: AiSchedulePlan, row: AiPlanOperation, zone: string): PlanDraft {
  const original = operationToForm(row, zone);
  return { plan, row, timeSource: row, zone, original, form: { ...original } };
}

export function draftPatch({ row, timeSource, form, zone }: PlanDraft): Record<string, unknown> {
  const title = form.title.trim();
  if (row.type === 'create_recurring') {
    return { title, anchorDate: form.anchorDate, reminderTime: form.reminderTime, actionGuide: form.actionGuide };
  }
  const times: Record<string, unknown> = changedPlanTimes(timeSource, form, zone);
  if (isCycleMove(row)) return { startTime: times.startTime ?? timeSource.startTime };
  if (timeSource !== row) {
    // Explicitly keeping the original timing must preserve both endpoints,
    // including precision and the selected side of a repeated local hour.
    const previous = timing(timeSource);
    const allDay = !form.isUnscheduled && form.allDay;
    Object.assign(times, {
      type: form.isUnscheduled ? 'todo' : form.type, allDay, isUnscheduled: form.isUnscheduled,
      ...(!form.isUnscheduled && { startTime: times.startTime ?? previous.start_time }),
      endTime: form.isUnscheduled || form.type === 'todo' ? null
        : times.endTime === undefined ? previous.end_time ?? null : times.endTime,
    });
  }
  return { title, ...times, ...(form.location !== (row.location || '') && { location: form.location }),
    ...(form.notes !== (row.notes || '') && { notes: form.notes }) };
}

const clockKeys = ['startDate', 'startTime', 'endDate', 'endTime', 'type', 'allDay', 'isUnscheduled'] as const;

function changedField(draft: PlanDraft, field: Field) {
  const { original, form, row, timeSource } = draft;
  if (field === 'timing') {
    const derivedEnd = form.allDay || form.isUnscheduled || form.type === 'todo' || isCycleMove(row);
    const changed = clockKeys.some(key => {
      if (original[key] === form[key]) return false;
      // The end date for a moved all-day span is derived from the start.
      // A hidden timed input can still contain an edit, so ignore only
      // the untouched date carried over from the chosen time source.
      return key !== 'endDate' || !derivedEnd || timeSource === row
        || form.endDate !== planEditTimes(timeSource, draft.zone).endDate;
    });
    if (changed) return true;
    if (timeSource === row) return false;
    // A kept group can converge with the new revision. Compare what would
    // be saved, including seconds and the offset of a repeated local hour.
    try {
      const patch = draftPatch(draft);
      const latest = timing(row);
      if (isCycleMove(row)) return patch.startTime !== latest.start_time;
      return patch.type !== latest.type || patch.allDay !== latest.all_day || patch.isUnscheduled !== latest.is_unscheduled
        || (!latest.is_unscheduled && patch.startTime !== latest.start_time) || patch.endTime !== (latest.end_time ?? null);
    } catch {
      return true;
    }
  }
  if (field === 'title') return original.title.trim() !== form.title.trim();
  return original[field] !== form[field];
}

export function hasDraftChanges(draft: PlanDraft) {
  return fieldsFor(draft.row).some(field => changedField(draft, field));
}

function describe(form: Form, field: Field, source: AiPlanOperation, zone: string) {
  if (field !== 'timing') return form[field] || '（未填写）';
  if (isCycleMove(source)) return form.startDate;
  if (form.isUnscheduled) return '无固定期限待办';
  const type = form.type === 'todo' ? '待办 ' : '日程 ';
  if (form.allDay) {
    const end = movedPlanEnd(source, form.startDate);
    return type + form.startDate + (end && end !== form.startDate ? ' – ' + end : '') + ' 全天';
  }
  const previous = timing(source);
  const offset = (value: string) => {
    const fields = scheduleFields(value, zone);
    return fields?.time && hasScheduleOffset(value) ? ' (' + scheduleOffsetLabel(value, fields) + ')' : '';
  };
  let patch: Record<string, unknown> = {};
  try { patch = changedPlanTimes(source, form, zone); } catch { /* Preserve invalid input for correction after review. */ }
  const start = offset(String(patch.startTime ?? previous.start_time));
  const end = form.type === 'event' && form.endTime
    ? ' – ' + form.endDate + ' ' + form.endTime + offset(String(patch.endTime ?? previous.end_time ?? '')) : '';
  return type + form.startDate + ' ' + form.startTime + start + end;
}

function fieldsFor(row: AiPlanOperation): Field[] {
  if (isCycleMove(row)) return ['timing'];
  return row.type === 'create_recurring' ? ['title', 'anchorDate', 'reminderTime', 'actionGuide']
    : ['title', 'timing', 'location', 'notes'];
}

export function reviewDraft(draft: PlanDraft, next?: AiSchedulePlan, choices: Choices = {}) {
  if (!next || !samePlanRows(draft.plan, next)) {
    const text = fieldsFor(draft.row).map(field =>
      fieldNames[field] + '　' + describe(draft.form, field, draft.timeSource, draft.zone)).join('\n');
    return { kind: 'moved', text } as const;
  }
  if (revisionOf(next) <= revisionOf(draft.plan)) return { kind: 'current' } as const;
  const incoming = next.operations.find(row => row.key === draft.row.key)!;
  const combined = startDraft(next, incoming, draft.zone);
  const latest = combined.original;
  const mine = draft.form;
  const before = draft.original;
  const changes = fieldsFor(incoming).flatMap(field => {
    const clock = field === 'timing';
    const local = changedField(draft, field);
    const remote = clock ? JSON.stringify(timing(draft.row)) !== JSON.stringify(timing(incoming)) : before[field] !== latest[field];
    if (!remote && !local) return [];
    const conflict = local && remote && (clock || latest[field] !== mine[field]);
    const choice = conflict ? choices[field] : local ? 'mine' : 'latest';
    if (choice === 'mine') {
      if (clock) {
        const { startDate, startTime, endDate, endTime, type, allDay, isUnscheduled } = mine;
        Object.assign(combined.form, { startDate, startTime, endDate, endTime, type, allDay, isUnscheduled });
        if (remote || draft.timeSource !== draft.row) combined.timeSource = draft.timeSource;
      } else combined.form[field] = mine[field];
    }
    return [{ field, choice, conflict, mine: describe(mine, field, draft.timeSource, draft.zone), latest: describe(latest, field, incoming, draft.zone) }];
  });
  return { kind: 'compare', changes, combined, ready: changes.every(change => change.choice) } as const;
}
