import type { PlanScheduleTime } from './plan-schedule-items';
import type { InAppReceipt } from './in-app-observation';
import type { ActivityReportCardData } from './activity-report-card';
import type { DailyActionMeta } from './daily-action';
import type { NavigationAction } from './navigation-actions';
import type { ChatAttachment } from '../services/chat-attachments';

export interface NotificationMeta {
  origin: string;
  weeklyReport?: ActivityReportCardData;
  dailyAction?: DailyActionMeta;
  notification?: { title: string; body: string; triggerAt: string };
  sourceLabel?: string;
  eventId?: string;
  notificationId?: string;
  enhanced?: boolean;
  state?: string;
  canContinue?: boolean;
  readAt?: string | null;
  inAppReceipt?: InAppReceipt | null;
  inAppReadOnlyMessageId?: string | null;
  href?: string | null;
  actionable?: boolean;
  handledAction?: string;
  handledAt?: string;
  nextReminderAt?: string;
  settingRefs?: Array<{ id: string; label: string }>;
  actions?: NavigationAction[];
}

export interface ConversationSchedule {
  id: string;
  calendar_id: string;
  type: 'event' | 'todo';
  title: string;
  start_time: string;
  end_time?: string;
  all_day: boolean;
  is_unscheduled?: boolean;
  location?: string;
  notes?: string;
  category: string;
  priority: 'high' | 'medium' | 'low';
  is_completed: boolean;
}

export interface AiPlanOperation {
  key: string;
  type: 'create' | 'create_recurring' | 'update' | 'delete';
  scheduleId?: string;
  before?: { title?: string } & Partial<PlanScheduleTime>;
  effectiveTime?: PlanScheduleTime;
  scheduleType?: 'event' | 'todo';
  title: string;
  startTime?: string | null;
  endTime?: string | null;
  allDay?: boolean;
  isUnscheduled?: boolean;
  location?: string | null;
  notes?: string | null;
  recurrence?: {
    frequency: string;
    interval: number;
    unit: string;
    anchorDate?: string | null;
    reminderOffsets?: number[];
    reminderTime?: string;
  } | null;
}

export interface AiSchedulePlan {
  id: string;
  expiresAt: string;
  warnings: string[];
  operations: AiPlanOperation[];
  revision?: number;
  state?: string;
}

interface KnowledgeSource {
  referenced?: boolean;
  id: string;
  title?: string;
  summary?: string;
  snippet?: string;
  sourceId?: string | null;
  sourceType?: string;
  sourceRef?: string | null;
  type?: string;
  tags?: string[];
  updatedAt?: string;
  target?: { path: string };
}

type MessageRole = 'user' | 'assistant';
type MessageType = 'text' | 'schedules' | 'update' | 'plan' | 'error';
type ChatStep = { id: string; label: string; state: string; query?: string | null; at?: string };

export interface ChatMessage {
  attachments?: ChatAttachment[];
  orbitMeta?: NotificationMeta & {
    requestId?: string;
    sources?: Array<{ url: string; title?: string; source?: string; publishedAt?: string | null; retrievedAt?: string }>;
    steps?: ChatStep[];
    newRoundAt?: string;
    processingMs?: number;
    scheduleQuickReplies?: boolean;
    quickReplyTo?: string;
  };
  id: string;
  role: MessageRole;
  type: MessageType;
  text?: string;
  intent?: string;
  scheduleItems?: ConversationSchedule[];
  plan?: AiSchedulePlan;
  knowledgeSources?: KnowledgeSource[];
  timestamp: string | null;
  isNew?: boolean;
}

// Current server messages use text/timestamp. Older histories can carry
// content/created_at or omit the type on a plain text message.
export interface HistoryMessage extends Omit<ChatMessage, 'timestamp' | 'type' | 'isNew'> {
  type?: MessageType;
  timestamp?: string | null;
  conversationId?: string | null;
  created_at?: string | null;
  content?: string;
}

export const orbitRequestStates = ['queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted', 'partial'] as const;

export interface OrbitRequest {
  id: string;
  conversationId?: string;
  userMessageId?: string;
  text?: string;
  state: typeof orbitRequestStates[number];
  error?: string;
  createdAt?:string;
  startedAt?:string;
  attempt?:number;
  responseMessageId?:string;
  quickReplyTo?: string;
  continuationOf?:string;
  canContinue?:boolean;
  partialReply?:string;
  evidence?:Array<{tool:string;args:Record<string,string>;data:string}>;
  errorInfo?:{code:string;message:string;stage:string;retryable:boolean;requestId?:string};
  steps?: ChatStep[];
}
