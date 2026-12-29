import type { ProofSummary } from './completion.js';

export type ActionItemStatus = 'upcoming' | 'today' | 'overdue' | 'completed';

export interface ActionItem {
  id: string;
  sourceType: 'schedule' | 'reminder';
  sourceId: string;
  instanceId: string | null;
  title: string;
  dueAt: string;
  endAt?: string | null;
  plannedAt?: string | null;
  allDay: boolean;
  status: ActionItemStatus;
  priority: 'high' | 'medium' | 'low';
  nextAction: string;
  itemType: 'event' | 'todo' | 'recurring';
  isUnscheduled: boolean;
  completedAt: string | null;
  completionId: string | null;
  proof: ProofSummary | null;
}

export interface ActionCenterResult {
  next: ActionItem | null;
  unscheduled: ActionItem[];
  today: ActionItem[];
  tomorrow: ActionItem[];
  upcoming: ActionItem[];
  overdue: ActionItem[];
  completedToday: ActionItem[];
  generatedAt: string;
  upcomingDays: number;
  timezone: string;
  date: string;
}
