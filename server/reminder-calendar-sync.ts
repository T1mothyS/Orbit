import { withPersistenceTransaction } from './persistence.js';
import { listReminderTasks, reminderOwners } from './reminder-store.js';
import * as scheduleStore from './schedule-store.js';
import type {
  CreditCardConfig,
  GenericReminderConfig,
  ReminderCycle,
  SimConfig,
  ReminderTaskSummary,
} from './reminder-store.js';

// Calendar projections do not carry an editor's concurrency token.
type CalendarTask = Omit<ReminderTaskSummary, 'revision'>;

const LINKED_SCHEDULE_PREFIX = 'reminder-cycle:';

export function reminderScheduleId(cycleId: string): string {
  return `${LINKED_SCHEDULE_PREFIX}${cycleId}`;
}

export function isReminderLinkedSchedule(id: string): boolean {
  return id.startsWith(LINKED_SCHEDULE_PREFIX);
}

function priorityFor(task: CalendarTask): 'high' | 'medium' | 'low' {
  if (task.type === 'credit_card') return (task.config as CreditCardConfig).priority || 'high';
  if (task.type === 'generic') return (task.config as GenericReminderConfig).priority || 'medium';
  return (task.config as SimConfig).priority || 'medium';
}

function descriptionFor(task: CalendarTask, cycle: ReminderCycle): string {
  const actionGuide = task.type === 'generic'
    ? (task.config as GenericReminderConfig).actionGuide
    : '';
  return [
    `周期事务到期：${task.name}`,
    `到期日期：${cycle.dueDate}`,
    cycle.plannedDate ? `本周期安排日期：${cycle.plannedDate}` : '',
    actionGuide || '请前往“周期提醒”登记完成情况和证明。',
  ].join('\n');
}

export function syncReminderCycleToCalendar(
  task: CalendarTask,
  cycle: ReminderCycle,
): scheduleStore.Schedule | null {
  const id = reminderScheduleId(cycle.id);
  const existing = scheduleStore.getSchedule(id);
  if (existing && existing.user_id !== task.userId) return null;

  if (!task.enabled && cycle.status !== 'completed') {
    if (existing && !scheduleStore.deleteSchedule(id)) throw new Error('移除周期日历副本失败');
    return null;
  }

  const dateTime = `${cycle.plannedDate || cycle.dueDate}T00:00:00`;
  const common = {
    type: 'todo' as const,
    title: task.name,
    description: descriptionFor(task, cycle),
    start_time: dateTime,
    end_time: undefined,
    all_day: true,
    location: undefined,
    notes: '由周期事务自动生成；请在“周期提醒”中完成或补充证明。',
    category: 'other',
    priority: priorityFor(task),
    is_completed: cycle.status === 'completed',
    is_repeated: true,
    repeat_rule: 'reminder-linked',
    reminders: [] as string[],
    is_high_risk: false,
  };

  if (existing) {
    const unchanged = (Object.keys(common) as (keyof typeof common)[]).every(key => (
      JSON.stringify(existing[key] ?? undefined) === JSON.stringify(common[key])
    ));
    if (unchanged) return existing;
    return scheduleStore.updateSchedule(id, common);
  }
  return scheduleStore.createSchedule({
    id,
    user_id: task.userId,
    calendar_id: 'personal',
    ...common,
  });
}

export function syncReminderTaskToCalendar(task: CalendarTask): scheduleStore.Schedule | null {
  if (!task.currentCycle) return null;
  return syncReminderCycleToCalendar(task, task.currentCycle);
}

export function syncReminderTasksToCalendar(tasks: CalendarTask[]): void {
  for (const task of tasks) syncReminderTaskToCalendar(task);
}

export function deleteReminderSchedules(userId: string, cycles: ReminderCycle[]): void {
  for (const cycle of cycles) {
    const schedule = scheduleStore.getSchedule(reminderScheduleId(cycle.id));
    if (schedule?.user_id === userId && !scheduleStore.deleteSchedule(schedule.id)) {
      throw new Error('删除周期日历副本失败');
    }
  }
}

// Repair legacy cycles and projections before admitting requests, never from a calendar GET.
export function reconcileReminderCalendars(): void {
  const owners = reminderOwners();
  if (!owners.length) return;
  withPersistenceTransaction(() => {
    for (const owner of owners) syncReminderTasksToCalendar(listReminderTasks(owner));
  });
}
