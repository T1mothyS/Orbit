import type { ActionItem } from '../../types/action-center';
import { allDayLabel, scheduleTimeLabel as actionTime, type ScheduleCalendar as ActionCalendar } from '../../utils/schedule-label';

export { actionTime, type ActionCalendar };

// A completed historical cycle can be projected from the receipt alone. Its
// completion timestamp isn't evidence of the original due date.
export function actionPlan(item: ActionItem, calendar: ActionCalendar) {
  if (item.isUnscheduled || (item.sourceType === 'reminder' && item.status === 'completed' &&
      !item.plannedAt && item.completedAt === item.dueAt)) return '';
  if (!item.allDay) return actionTime(item.dueAt, calendar, item.endAt);
  const due = item.dueAt.slice(0, 10);
  const end = item.itemType === 'event' ? item.endAt?.slice(0, 10) : null;
  return allDayLabel(due, calendar, end, item.plannedAt?.slice(0, 10));
}
