import { hasScheduleOffset, scheduleOrder } from '../src/utils/schedule-time.js';
import type { PlanScheduleTime } from '../src/utils/plan-schedule-items.js';
import type { Schedule } from './schedule-store.js';

export type AiPlanOperationType = 'create' | 'create_recurring' | 'update' | 'delete';

export interface PendingAiOperation {
  key: string;
  type: AiPlanOperationType;
  scheduleId?: string;
  expectedState?: string;
  before?: Record<string, any>;
  data: Record<string, any>;
  recurrence?: Record<string, any> | null;
}

export interface AiPlanOperationPreview {
  key: string;
  type: AiPlanOperationType;
  effectiveTime?: PlanScheduleTime;
  scheduleType: 'event' | 'todo';
  scheduleId?: string;
  title: string;
  startTime: string | null;
  endTime: string | null;
  allDay: boolean;
  isUnscheduled: boolean;
  location: string | null;
  notes: string | null;
  before?: Record<string, any>;
  recurrence: {
    frequency: string;
    interval: number;
    unit: string;
    anchorDate: string | null;
    reminderOffsets: number[];
    reminderTime: string;
  } | null;
}

const OPERATION_TYPES = new Set<AiPlanOperationType>(['create', 'create_recurring', 'update', 'delete']);
const SCHEDULE_TYPES = new Set(['event', 'todo']);

function text(value: unknown, label: string, maxLength: number, allowEmpty = true): string {
  const result = String(value ?? '').trim();
  if (!allowEmpty && !result) throw new Error(`${label}不能为空`);
  if (result.length > maxLength) throw new Error(`${label}不能超过 ${maxLength} 个字符`);
  return result;
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validTime(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) return false;
  const [hour, minute] = value.split(':').map(Number);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

function normaliseDateTime(value: unknown, label: string): string {
  const result = text(value, label, 64, false);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(result) || !validDate(result.slice(0, 10)) || !Number.isFinite(scheduleOrder(result))) {
    throw new Error(`${label}格式不正确`);
  }
  return result;
}

function cloneOperation(operation: any, index: number): PendingAiOperation {
  const type = operation?.type as AiPlanOperationType;
  if (!OPERATION_TYPES.has(type)) throw new Error('计划操作类型不正确');
  const data = operation?.data && typeof operation.data === 'object' && !Array.isArray(operation.data)
    ? { ...operation.data }
    : {};
  return {
    ...operation,
    key: String(index),
    type,
    scheduleId: operation?.scheduleId == null ? undefined : String(operation.scheduleId),
    data,
    recurrence: operation?.recurrence && typeof operation.recurrence === 'object'
      ? { ...operation.recurrence }
      : null,
  };
}

export function normaliseAiPlanOperations(input: unknown): PendingAiOperation[] {
  if (!Array.isArray(input)) return [];
  return input.map((operation, index) => cloneOperation(operation, index));
}

// The history endpoint refreshes the associated cards. Record the original
// timing with the draft so the comparison never borrows a later edit.
export function planScheduleBefore(item: Pick<Schedule,
  'title' | 'type' | 'start_time' | 'end_time' | 'all_day' | 'is_unscheduled' | 'notes' | 'location'>) {
  return {
    title: item.title,
    ...(item.notes !== undefined && { notes: item.notes }),
    ...(item.location !== undefined && { location: item.location }),
    startTime: item.start_time, endTime: item.end_time ?? null, scheduleType: item.type,
    allDay: item.all_day, isUnscheduled: !!item.is_unscheduled,
  };
}

function effectiveTime({ type, before, data }: PendingAiOperation): PlanScheduleTime | undefined {
  if (type !== 'update' || !before || typeof before.startTime !== 'string'
    || typeof before.allDay !== 'boolean' || typeof before.isUnscheduled !== 'boolean'
    || !['event', 'todo'].includes(before.scheduleType)) return;
  // A suspended todo has a storage placeholder, never an implied move date.
  if (before.isUnscheduled && data.is_unscheduled === false && !data.start_time) return;
  return {
    startTime: data.start_time ?? before.startTime,
    endTime: data.end_time === undefined ? before.endTime : data.end_time,
    allDay: data.all_day ?? before.allDay,
    isUnscheduled: data.is_unscheduled ?? before.isUnscheduled,
    scheduleType: data.type ?? before.scheduleType,
  };
}

export function previewAiPlanOperation(operation: PendingAiOperation, index = Number(operation.key)): AiPlanOperationPreview {
  const data = operation.data || {};
  const recurrence = operation.recurrence || data.recurrence;
  return {
    key: operation.key || String(index),
    type: operation.type,
    scheduleType: data.type === 'todo' ? 'todo' : 'event',
    scheduleId: operation.scheduleId,
    before: operation.before,
    effectiveTime: effectiveTime(operation),
    title: text(data.title || (operation as any).title, '标题', 160) || '未命名事项',
    startTime: data.start_time == null ? null : String(data.start_time),
    endTime: data.end_time == null ? null : String(data.end_time),
    allDay: data.all_day === true,
    isUnscheduled: data.is_unscheduled === true,
    location: data.location == null ? null : String(data.location),
    notes: data.notes == null ? null : String(data.notes),
    recurrence: recurrence ? {
      frequency: String(recurrence.frequency || 'interval'),
      interval: Number(recurrence.interval || 1),
      unit: String(recurrence.unit || 'day'),
      anchorDate: recurrence.anchorDate || String(data.start_time || '').slice(0, 10) || null,
      reminderOffsets: Array.isArray(recurrence.reminderOffsets) ? recurrence.reminderOffsets.map(Number) : [1, 0],
      reminderTime: String(recurrence.reminderTime || '12:00'),
    } : null,
  };
}

export function updateAiPlanOperation(operation: PendingAiOperation, patch: Record<string, unknown>): PendingAiOperation {
  const allowed = operation.type === 'create_recurring'
    ? new Set(['title', 'anchorDate', 'reminderTime', 'actionGuide'])
    : new Set(['type', 'title', 'startTime', 'endTime', 'allDay', 'isUnscheduled', 'location', 'notes']);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw new Error(`字段 ${key} 不允许编辑`);
  }
  if (operation.type === 'delete') throw new Error('删除计划不能编辑，请取消计划后重新描述');

  const next: PendingAiOperation = {
    ...operation,
    data: { ...operation.data },
    recurrence: operation.recurrence ? { ...operation.recurrence } : null,
  };

  if (operation.type === 'create_recurring') {
    if (patch.title !== undefined) next.data.title = text(patch.title, '标题', 160, false);
    if (patch.actionGuide !== undefined) next.data.notes = text(patch.actionGuide, '操作说明', 10_000);
    if (patch.anchorDate !== undefined) {
      if (!validDate(patch.anchorDate)) throw new Error('起始日期格式不正确');
      next.recurrence = { ...(next.recurrence || {}), anchorDate: patch.anchorDate };
      next.data.start_time = `${patch.anchorDate}T00:00:00`;
    }
    if (patch.reminderTime !== undefined) {
      if (!validTime(patch.reminderTime)) throw new Error('提醒时间格式不正确');
      next.recurrence = { ...(next.recurrence || {}), reminderTime: patch.reminderTime };
    }
    return next;
  }

  if (patch.type !== undefined) {
    if (!SCHEDULE_TYPES.has(String(patch.type))) throw new Error('日程类型不正确');
    next.data.type = patch.type;
  }
  if (patch.title !== undefined) next.data.title = text(patch.title, '标题', 160, false);
  if (patch.startTime !== undefined) next.data.start_time = normaliseDateTime(patch.startTime, '开始时间');
  if (patch.endTime !== undefined) {
    next.data.end_time = patch.endTime == null || patch.endTime === '' ? null : normaliseDateTime(patch.endTime, '结束时间');
  }
  if (patch.allDay !== undefined) {
    if (typeof patch.allDay !== 'boolean') throw new Error('全天字段不正确');
    next.data.all_day = patch.allDay;
  }
  if (patch.isUnscheduled !== undefined) {
    if (typeof patch.isUnscheduled !== 'boolean') throw new Error('无固定期限字段不正确');
    next.data.is_unscheduled = patch.isUnscheduled;
  }
  if (patch.location !== undefined) next.data.location = text(patch.location, '地点', 500) || null;
  if (patch.notes !== undefined) next.data.notes = text(patch.notes, '备注', 10_000) || null;

  const nextTime = effectiveTime(next);
  if (next.data.is_unscheduled === true) {
    next.data.type = 'todo';
    next.data.all_day = false;
    next.data.end_time = null;
  } else if (next.data.type === 'todo') {
    next.data.end_time = null;
  } else if (nextTime?.allDay ?? next.data.all_day === true) {
    // An update may inherit both endpoints. Never erase an existing span on rename.
    const original = effectiveTime(operation);
    const hadSpan = original ? original.allDay && original.endTime : operation.data.all_day && operation.data.end_time;
    const end = nextTime ? nextTime.endTime : next.data.end_time;
    // A merge may explicitly retain an all-day range even if another editor
    // changed the draft to a timed event. Never infer it from an old clock.
    const explicitSpan = patch.allDay === true && patch.type === 'event' && patch.isUnscheduled === false
      && patch.startTime !== undefined && patch.endTime != null && patch.endTime !== '';
    if (!hadSpan && !explicitSpan) {
      if (next.data.all_day === true) next.data.end_time = null;
    } else if (end && (patch.startTime !== undefined || patch.endTime !== undefined)) {
      const first = String(nextTime?.startTime || next.data.start_time || '').slice(0, 10);
      const last = String(end).slice(0, 10);
      if (!validDate(first) || !validDate(last) || last < first) throw new Error('结束日期不能早于开始日期');
    }
  } else {
    const start = nextTime ? nextTime.startTime : next.data.start_time;
    const end = nextTime ? nextTime.endTime : next.data.end_time;
    if (typeof start === 'string' && start && typeof end === 'string' && end) {
      if (hasScheduleOffset(start) !== hasScheduleOffset(end)) {
        if (patch.startTime !== undefined || patch.endTime !== undefined) throw new Error('开始和结束时间必须使用一致的时区格式');
      } else if (scheduleOrder(end) < scheduleOrder(start)) throw new Error('结束时间不能早于开始时间');
    }
  }
  return next;
}

export function buildAiPlanSnapshot(input: {
  id: string;
  expiresAt: number;
  warnings: string[];
  targetCalendarId: string;
  today: string;
  intent: string;
  reply: string;
  operations: PendingAiOperation[];
  historyMessageId?: string;
  conversationId?: string;
  revision?: number;
  state?: string;
  result?: unknown;
  retryPlanId?:string;
}) {
  return {
    id: input.id,
    conversationId: input.conversationId,
    revision: input.revision || 1,
    state: input.state || 'pending',
    result: input.result,
    retryPlanId:input.retryPlanId,
    expiresAt: new Date(input.expiresAt).toISOString(),
    warnings: input.warnings,
    targetCalendarId: input.targetCalendarId,
    today: input.today,
    intent: input.intent,
    reply: input.reply,
    operations: input.operations.map(operation => previewAiPlanOperation(operation)),
    rawOperations: input.operations,
    historyMessageId: input.historyMessageId,
  };
}

export function rawOperationsFromSnapshot(snapshot: any): PendingAiOperation[] {
  if (Array.isArray(snapshot?.rawOperations)) return normaliseAiPlanOperations(snapshot.rawOperations);
  return [];
}

export function scheduleFingerprint(schedule: Record<string, any>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(schedule).filter(([key]) => !['created_at', 'updated_at'].includes(key)).sort(([a], [b]) => a.localeCompare(b))));
}
