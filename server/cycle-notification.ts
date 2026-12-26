import type { ReminderCycle, ReminderTask } from './reminder-store.js';
import { parseScheduleStart } from './schedule-time.js';

export function cycleOccurrence(cycleId: string, kind: string, date: string) {
  return `cycle:${cycleId}:${kind}:${date}`;
}

export function cycleScheduledAt(task: ReminderTask, date: string) {
  const time = String(task.config.reminderTime || '12:00').slice(0, 5);
  return parseScheduleStart(`${date}T${time}:00`, task.timezone)?.toISOString();
}

export function cycleNotice(task: ReminderTask, cycle: ReminderCycle, kind: string, date: string, delayed: boolean) {
  const guide = 'actionGuide' in task.config && task.config.actionGuide;
  return {
    kind,
    scheduledAt: cycleScheduledAt(task, date),
    title: `【事务提醒】${task.name}`,
    body: `截止日期：${cycle.dueDate}${delayed ? '\n本提醒已延迟补发，请尽快处理。' : ''}\n${guide || '请完成本周期事务并登记。'}`,
    dedupePrefix: cycleOccurrence(cycle.id, kind, date),
  };
}

export interface CycleEdit {
  userId: string;
  taskId: string;
  cycleId: string;
  enabled: boolean;
  before: ReturnType<typeof cycleNotice>[];
  after: ReturnType<typeof cycleNotice>[];
}

// The activity store subscribes when it is opened. Reminder-only readers need no other stores.
let editSink: ((edit: CycleEdit) => void) | undefined;
export function setCycleEditSink(sink: (edit: CycleEdit) => void) { editSink = sink; }
export function recordCycleEdit(edit: CycleEdit) { editSink?.(edit); }
