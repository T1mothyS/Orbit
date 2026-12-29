/** Display-only projection. Omitted edit fields keep their captured values. */
export interface PlanScheduleTime {
  startTime: string;
  endTime?: string | null;
  allDay: boolean;
  isUnscheduled: boolean;
  scheduleType: 'event' | 'todo';
}

/** Draft cards show existing targets, rather than everything read as AI context. */
export function scheduleItemsForPlan<T extends { id: string }>(
  items: readonly T[],
  operations: readonly { type: string; scheduleId?: string }[] = [],
): T[] {
  const targets = new Set(operations.filter(op => op.type === 'update' || op.type === 'delete').map(op => op.scheduleId));
  return items.filter(item => targets.has(item.id));
}
