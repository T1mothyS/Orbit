import { AI_PROVIDER_NAMES } from '../utils/ai-selection';
import { Button, Checkbox, DatePicker, Drawer, Menu, SurfaceButton, IconButton, Select, Tooltip, Input, Textarea, TimePicker, isCalendarDate, isClockTime, TextLink } from '../ui';
import { composerDraftKey, readComposerDraft, updateComposerDraft, snapshotComposerDraft, consumeComposerDraft, subscribeComposerDraft, type NotificationContext } from '../utils/composer-draft';
import type { NoteImage } from '../utils/note-images';
import { NoteImageGallery, NoteImageInput, useNoteImageUpload } from './NoteImages';
import { DailyActionCard } from './DailyActionCard';
import { WeeklyActivityCard } from './WeeklyActivityCard';
import { inAppReporter, type ReportCard } from '../services/in-app-receipts';
import { OrbitNotificationCard, type NotificationMeta } from './OrbitNotificationCard';
import { ReminderActionButtons } from './ReminderActionButtons';
import { forwardRef, useId, useMemo, useState, useRef, useCallback, useEffect, useImperativeHandle, type CSSProperties, type RefObject } from 'react';
import { Bot, BookOpen, ArrowUp, ChevronDown, Loader2, Check, Edit3, MapPin, Clock, Save, X, StickyNote, Trash2, MessageSquare, MoreHorizontal, PanelLeftClose, Plus, Bell, ArrowUpRight, Copy, Newspaper, UserRound, Settings, Calendar, CalendarDays, ClipboardCheck, Files, Repeat, ShieldAlert, Sparkles } from 'lucide-react';
import type { ActionConfirmation } from '../ui';
import {safeChatHref} from '../utils/chat-markdown';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChatContextChips } from './ChatContextChips';
import { parseChatContextScopes, type ChatContextScope } from '../utils/chat-context';
import { appendHelpQuestion, helpQuestion } from '../features/help/topics';
import { useAuth } from '../hooks/useAuth';
import { OrbitSegmentedControl } from '../ui/SegmentedControl';
import { OrbitComposerMenu } from './OrbitComposerMenu';
import { AiModelPicker, aiConnectionSettings } from './AiModelPicker';
import { useAiSelection } from '../hooks/useAiSelection';
import {ChatMarkdown, HistoricalReply} from './ChatMarkdown';
import {OrbitRequestStatus} from './OrbitRequestStatus';
import { useOrbitChat, type OrbitConversation } from '../hooks/useOrbitChat';
import {chatFileAccept,useChatAttachments,isChatImage,type ChatFile} from '../hooks/useChatAttachments';
import {ChatAttachmentCard,ChatAttachmentComposer} from './ChatAttachments';
import { useFileDrop } from '../hooks/useFileDrop';
import { copyNoteText } from '../utils/note-clipboard';
import {scheduleItemsForPlan} from '../utils/plan-schedule-items';
import { navigationHref, settingAction } from '../utils/navigation-actions';
import { getScheduleCategory } from '../utils/scheduleCategories';
import { orbitQuickReplies, type OrbitQuickReplyChoice } from '../utils/orbit-quick-reply';

import { useOrbitCommandMenu } from '../features/home/useOrbitCommandMenu';
import { commandMessage, parseHomeCommandLine } from '../features/home/home-commands';
import { OrbitActionResultCard, OrbitCommandActions, type OrbitActionResult, type OrbitCommandAction } from '../features/home/OrbitCommandActions';

export interface EmbeddedOrbitSubmission {
  text: string;
  scopes: ChatContextScope[];
  line: string;
  finish: (accepted: boolean) => void;
}

// ==================== 类型 ====================

interface Schedule {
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

interface AiPlanOperation {
  key: string;
  type: 'create' | 'create_recurring' | 'update' | 'delete';
  scheduleId?: string;
  before?: { title?: string; startTime?: string };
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

interface AiSchedulePlan {
  id: string;
  expiresAt: string;
  warnings: string[];
  operations: AiPlanOperation[];
  revision?: number;
  state?: string;
}

function planOutcomeLabel(plan: AiSchedulePlan): string {
  const kinds = new Set(plan.operations.map(operation => operation.type === 'create_recurring' ? 'create' : operation.type));
  return kinds.size === 1 ? ({ create: '已创建', update: '已更新', delete: '已删除' }[Array.from(kinds)[0]]) : '已执行';
}

interface KnowledgeSource {
  referenced?: boolean;
  id: string;
  title: string;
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

interface ChatMessage {
  attachments?:ChatFile[];
  orbitMeta?: NotificationMeta & {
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
  scheduleItems?: Schedule[];
  plan?: AiSchedulePlan;
  knowledgeSources?: KnowledgeSource[];
  timestamp: string | null;
  isNew?:boolean;
}

interface AiSchedulePanelProps {
  onSchedulesCreated?: (schedules: Schedule[]) => void;
  onOpenSchedule?: (id: string, edit?: boolean) => void;
  onOpenScheduleMenu?: (id: string, x: number, y: number) => void;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onSaveNote?: (content: string, imageIds?: string[], saveAsOne?: boolean) => Promise<void>;
  confirmation: ActionConfirmation;
  embedded?: { conversationId: string; submission?: EmbeddedOrbitSubmission; results?: OrbitActionResult[] };
  history?: { wide: boolean; open: boolean; close: () => void; trigger: RefObject<HTMLButtonElement> };
  onChatStateChange?: (state: { hasMessages: boolean; busy: boolean; clearDisabled: boolean }) => void;
}

export interface AiSchedulePanelHandle {
  clearCurrentConversation: () => Promise<void>;
  startConversation:(id:string,title:string)=>Promise<void>;
  refresh: () => Promise<void>;
}

// ==================== 常量 ====================

const AI_RESPONSE_TIMEOUT_MS = 330_000;
const AI_RETRY_WINDOW_MS = 15 * 60 * 1000;

interface PlanOperationForm {
  title: string;
  type: 'event' | 'todo';
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  allDay: boolean;
  isUnscheduled: boolean;
  location: string;
  notes: string;
  anchorDate: string;
  reminderTime: string;
  actionGuide: string;
}

function datePart(value?: string | null): string {
  return value?.slice(0, 10) || '';
}

function timePart(value?: string | null): string {
  return value?.slice(11, 16) || '';
}

function operationToForm(operation: AiPlanOperation): PlanOperationForm {
  return {
    title: operation.title || '',
    type: operation.scheduleType || (operation.isUnscheduled ? 'todo' : 'event'),
    startDate: datePart(operation.startTime),
    startTime: timePart(operation.startTime) || '09:00',
    endDate: datePart(operation.endTime) || datePart(operation.startTime),
    endTime: timePart(operation.endTime),
    allDay: operation.allDay === true,
    isUnscheduled: operation.isUnscheduled === true,
    location: operation.location || '',
    notes: operation.notes || '',
    anchorDate: operation.recurrence?.anchorDate || datePart(operation.startTime),
    reminderTime: operation.recurrence?.reminderTime || '12:00',
    actionGuide: operation.notes || '',
  };
}

const planActionTitles: Record<AiPlanOperation['type'], string> = {
  create: '新建日程', create_recurring: '新建周期事项', update: '修改日程', delete: '删除日程',
};

function PlanOperationCard({ operation, editing, saving, onStartEdit, onCancel, onSave, onRemove, targetLink, showAction, disabled=false, completed=false }: {
  operation: AiPlanOperation;
  editing: boolean;
  saving: boolean;
  onStartEdit: () => void;
  onCancel: () => void;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
  onRemove: () => Promise<void>;
  disabled?:boolean;
  completed?: boolean;
  targetLink?: React.ReactNode;
  showAction?: boolean;
}) {
  const editor = useRef<HTMLDivElement>(null);
  const fieldErrorId = useId();
  const [fieldError, setFieldError] = useState<{field: string; message: string} | null>(null);
  const reject = (field: string, message: string) => { setFieldError({field,message}); queueMicrotask(() => editor.current?.querySelector<HTMLElement>(`[data-plan-field="${field}"] input`)?.focus()); };
  const errorFor = (field: string) => fieldError?.field === field ? <small id={fieldErrorId} className="oui-field-error">{fieldError.message}</small> : null;
  const [form, setForm] = useState<PlanOperationForm>(() => operationToForm(operation));

  useEffect(() => {
    setForm(operationToForm(operation));
  }, [operation]);

  const update = <K extends keyof PlanOperationForm>(key: K, value: PlanOperationForm[K]) => {
    setForm(current => ({ ...current, [key]: value }));
    setFieldError(current => current?.field === key ? null : current);
  };

  const save = async () => {
    if (!form.title.trim()) return reject('title','标题不能为空');
    setFieldError(null);
    try {
      if (operation.type === 'create_recurring') {
        if (!isCalendarDate(form.anchorDate)) return reject('anchorDate','请填写有效的起始日期');
        if (!isClockTime(form.reminderTime)) return reject('reminderTime','请填写有效的提醒时间');
        await onSave({ title: form.title.trim(), anchorDate: form.anchorDate, reminderTime: form.reminderTime, actionGuide: form.actionGuide });
        return;
      }
      if (!form.isUnscheduled && !isCalendarDate(form.startDate)) return reject('startDate','请填写有效的开始日期');
      if (!form.isUnscheduled && !form.allDay && form.endDate && !isCalendarDate(form.endDate)) return reject('endDate','请填写有效的结束日期');
      if (!form.isUnscheduled && !form.allDay && (!isClockTime(form.startTime) || (form.endTime && !isClockTime(form.endTime)))) return reject(!isClockTime(form.startTime) ? 'startTime' : 'endTime','请填写有效的时间（00:00–23:59）');
      const startTime = form.isUnscheduled ? undefined : `${form.startDate}T${form.allDay ? '00:00' : (form.startTime || '09:00')}:00`;
      const endTime = form.isUnscheduled || form.allDay || !form.endDate || !form.endTime
        ? ''
        : `${form.endDate}T${form.endTime}:00`;
      await onSave({
        type: form.isUnscheduled ? 'todo' : form.type,
        title: form.title.trim(),
        ...(startTime ? { startTime } : {}),
        endTime,
        allDay: form.isUnscheduled ? false : form.allDay,
        isUnscheduled: form.isUnscheduled,
        location: form.location,
        notes: form.notes,
      });
    } catch (error) {
      setFieldError({field:'save',message:error instanceof Error ? error.message : '保存计划项失败'});
    }
  };

  const recurrenceUnit = operation.recurrence?.frequency === 'monthly' ? '月'
    : operation.recurrence?.frequency === 'yearly' ? '年'
      : operation.recurrence?.unit === 'month' ? '月'
        : operation.recurrence?.unit === 'year' ? '年' : '天';
  const timeLabel = operation.isUnscheduled
    ? '无具体日期 · 挂起待办'
    : operation.recurrence
      ? `每 ${operation.recurrence.interval || 1} ${recurrenceUnit} · 起始 ${operation.recurrence.anchorDate || '待确认'}`
      : operation.startTime ? `${formatDate(operation.startTime)} ${operation.allDay ? '全天' : formatTime(operation.startTime)}` : '时间待确认';

  return <div ref={editor}
    className="orbit-plan-item" data-operation={operation.type}
  >
    {!editing ? <>
      <div className="orbit-plan-item-heading">
        <div className="orbit-plan-item-copy">
          <div className="orbit-plan-item-title">{operation.title}</div>
          <div className="orbit-plan-item-time" title={planActionTitles[operation.type]}>
            <Clock size={13} aria-hidden="true" />{showAction && <span>{planActionTitles[operation.type]} ·</span>}{timeLabel}
          </div>
        </div>
        {!disabled && <div className="orbit-plan-item-controls">
          {operation.type !== 'delete' && <IconButton variant="quiet" className="orbit-plan-row-action" disabled={saving}
            title="编辑" label={`编辑计划项 ${operation.title}`} onClick={event => { event.stopPropagation(); onStartEdit(); }}><Edit3 size={14} aria-hidden="true" /></IconButton>}
          {['create', 'create_recurring'].includes(operation.type) && <IconButton variant="quiet" className="orbit-plan-row-action orbit-plan-remove" disabled={saving}
            title="删除" label={`删除待创建条目 ${operation.title}`} onClick={event => { event.stopPropagation(); void onRemove(); }}><Trash2 size={14} aria-hidden="true" /></IconButton>}
        </div>}
        {completed && <Check className="orbit-plan-row-check" size={16} aria-hidden="true" />}
      </div>
      {operation.before && <div className="text-xs mt-1" style={{color:'var(--orbit-content-secondary)'}}>原事项：{operation.before.title} · {operation.before.startTime?.replace('T',' ')} → {operation.startTime?.replace('T',' ') || '保留原时间'}{operation.scheduleId?.startsWith('reminder-cycle:') ? '（仅本周期安排日期）' : ''}</div>}
      {targetLink}
      {operation.location && <div className="text-xs mt-0.5" style={{ color: 'var(--orbit-content-secondary)' }}>地点：{operation.location}</div>}
      {operation.notes && <div className="text-xs mt-0.5 whitespace-pre-line" style={{ color: 'var(--orbit-content-secondary)' }}>备注：{operation.notes}</div>}
      {operation.type === 'delete' && <div className="text-xs mt-1 orbit-plan-warning">删除计划不能编辑；如需调整，请取消后重新描述。</div>}
    </> : <div className="ai-plan-operation-editor">
      <div className="ai-plan-editor-head"><strong>编辑计划项</strong><button type="button" className="icon-button" onClick={onCancel} disabled={saving} aria-label="取消编辑"><X size={14} /></button></div>
      {operation.type === 'create_recurring' ? <>
        <label data-plan-field="title">标题<Input aria-invalid={fieldError?.field === 'title' || undefined} value={form.title} onChange={event => update('title', event.target.value)} autoFocus />{errorFor('title')}</label>
        <div className="ai-plan-editor-grid"><div className="ai-plan-editor-date" data-plan-field="anchorDate"><span>起始日期</span><DatePicker label="起始日期" required
          aria-invalid={fieldError?.field === 'anchorDate'} aria-describedby={fieldError?.field === 'anchorDate' ? fieldErrorId : undefined} value={form.anchorDate}
          onChange={value => update('anchorDate', value)} onDraftChange={value => update('anchorDate', value)} />{errorFor('anchorDate')}</div><label data-plan-field="reminderTime">提醒时间<TimePicker label="提醒时间" value={form.reminderTime} onChange={value => update('reminderTime', value)} />{errorFor('reminderTime')}</label></div>
        <label>操作说明<textarea rows={2} value={form.actionGuide} onChange={event => update('actionGuide', event.target.value)} /></label>
      </> : <>
        <label data-plan-field="title">标题<Input aria-invalid={fieldError?.field === 'title' || undefined} value={form.title} onChange={event => update('title', event.target.value)} autoFocus />{errorFor('title')}</label>
        <label>类型<Select label="类型" value={form.type} options={[{ value: 'event', label: '日程' }, { value: 'todo', label: '待办' }]}
          onValueChange={value => { if (value) update('type', value as PlanOperationForm['type']); }} disabled={form.isUnscheduled} /></label>
        <div className="ai-plan-editor-grid"><div className="ai-plan-editor-date" data-plan-field="startDate"><span>开始日期</span><DatePicker label="开始日期" required
          aria-invalid={fieldError?.field === 'startDate'} aria-describedby={fieldError?.field === 'startDate' ? fieldErrorId : undefined}
          value={form.startDate} disabled={form.isUnscheduled}
          onChange={value => update('startDate', value)} onDraftChange={value => update('startDate', value)} />{errorFor('startDate')}</div><label data-plan-field="startTime">开始时间<TimePicker label="开始时间" value={form.startTime} onChange={value => update('startTime', value)} disabled={form.isUnscheduled || form.allDay} />{errorFor('startTime')}</label></div>
        <div className="ai-plan-editor-grid"><div className="ai-plan-editor-date" data-plan-field="endDate"><span>结束日期</span><DatePicker label="结束日期"
          aria-invalid={fieldError?.field === 'endDate'} aria-describedby={fieldError?.field === 'endDate' ? fieldErrorId : undefined}
          value={form.endDate} disabled={form.isUnscheduled || form.allDay}
          onChange={value => update('endDate', value)} onDraftChange={value => update('endDate', value)} />{errorFor('endDate')}</div><label data-plan-field="endTime">结束时间<TimePicker required={false} label="结束时间" value={form.endTime} onChange={value => update('endTime', value)} disabled={form.isUnscheduled || form.allDay} />{errorFor('endTime')}</label></div>
        <div className="ai-plan-editor-checks"><label><input type="checkbox" checked={form.allDay} onChange={event => update('allDay', event.target.checked)} disabled={form.isUnscheduled} /> 全天</label><label><input type="checkbox" checked={form.isUnscheduled} onChange={event => update('isUnscheduled', event.target.checked)} /> 无固定期限待办</label></div>
        <label>地点<input value={form.location} onChange={event => update('location', event.target.value)} /></label>
        <label>备注<textarea rows={2} value={form.notes} onChange={event => update('notes', event.target.value)} /></label>
      </>}
      {fieldError && <p role="alert" className="orbit-inline-error">{fieldError.message}</p>}
      <div className="ai-plan-editor-actions"><button type="button" className="secondary-button" onClick={onCancel} disabled={saving}>取消</button><button type="button" className="primary-button" onClick={save} disabled={saving}><Save size={13} />{saving ? '保存中…' : '保存这项'}</button></div>
    </div>}
  </div>;
}

function createRequestId(): string {
  return globalThis.crypto?.randomUUID?.() || `ai_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

async function readJsonResponse(response: Response): Promise<any> {
  const raw = await response.text();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    const contentType = response.headers.get('content-type') || '未知类型';
    const preview = raw.replace(/\s+/g, ' ').slice(0, 120);
    throw new Error(`服务返回了非 JSON 内容（${contentType}）：${preview || '空响应'}。请检查代理超时或服务状态。`);
  }
}

// 【关键修复】获取本地时区的日期字符串（YYYY-MM-DD）
function getLocalDateString(date?: Date): string {
  const d = date || new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatTime(isoStr: string): string {
  try {
    const d = new Date(isoStr);
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch { return isoStr; }
}

function parseMessageTimestamp(value: string | null): Date | null {
  if (!value || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatMessageTimestamp(value: string | null): string {
  const date = parseMessageTimestamp(value);
  if (!date) return '时间未知';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDate(isoStr: string): string {
  try {
    const d = new Date(isoStr);
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    if (d.toDateString() === today.toDateString()) return '今天';
    if (d.toDateString() === tomorrow.toDateString()) return '明天';
    return d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  } catch { return isoStr.split('T')[0]; }
}

// ==================== 日程卡片 ====================

function ScheduleMiniCard({ schedule, onOpen, onOpenMenu, edit = false, embedded = false }: {
  schedule: Schedule;
  onOpen?: (id: string, edit?: boolean) => void;
  edit?: boolean;
  embedded?: boolean;
  onOpenMenu?: (id: string, x: number, y: number) => void;
}) {
  const date = schedule.is_unscheduled ? '无固定日期' : formatDate(schedule.start_time);
  const start = schedule.is_unscheduled ? '' : schedule.all_day ? '全天' : formatTime(schedule.start_time);
  const end = !schedule.is_unscheduled && !schedule.all_day && schedule.end_time ? formatTime(schedule.end_time) : '';
  const category = getScheduleCategory(schedule.category);

  return <Button
    variant="quiet"
    className={`orbit-chat-task${embedded ? ' orbit-chat-task--embedded' : ''}`}
    style={{ '--schedule-category': category.color } as CSSProperties}
    data-completed={!!schedule.is_completed}
    aria-description={schedule.is_completed ? '已完成' : schedule.type === 'todo' ? '待办' : '日程'}
    aria-haspopup="dialog"
    onClick={() => onOpen?.(schedule.id, edit)}
    onContextMenu={event => {
      event.preventDefault();
      onOpenMenu?.(schedule.id, event.clientX, event.clientY);
    }}
    onKeyDown={event => {
      if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        onOpenMenu?.(schedule.id, rect.left + 24, rect.top + 24);
      }
    }}
    aria-label={`${edit ? '编辑事项' : '打开日程详情'}：${schedule.title}`}
  >
    <span className="orbit-chat-task-face">
      <span className="orbit-chat-task-content">
        {embedded ? <>
          <span className="orbit-notice-task-head"><strong>{schedule.title}</strong><small>{category.name}</small></span>
          <span className="orbit-notice-task-time">{date} {start}{end && end !== start ? `–${end}` : ''}{schedule.location ? ` · ${schedule.location}` : ''}</span>
          {schedule.notes && <span className="orbit-chat-task-note">{schedule.notes}</span>}
        </> : <>
          <small>{category.name}</small>
          <strong>{schedule.title}</strong>
          <span>{date} {start}{end && end !== start ? `–${end}` : ''}</span>
          {schedule.location && <span className="orbit-chat-task-detail"><MapPin size={14} aria-hidden="true" />{schedule.location}</span>}
          {schedule.notes && <span className="orbit-chat-task-note">{schedule.notes}</span>}
        </>}
      </span>
      {!embedded && (edit ? <Edit3 className="orbit-chat-task-open" size={17} aria-hidden="true" /> : schedule.is_completed
        ? <span className="orbit-chat-task-check"><Check size={16} strokeWidth={2.5} aria-hidden="true" /></span>
        : <ArrowUpRight className="orbit-chat-task-open" size={17} aria-hidden="true" />)}
    </span>
  </Button>;
}

// ==================== 消息气泡 ====================

function MessageBubble({ msg, historical, reportCard, onNotificationRefresh, onReminderAction, onOpenSchedule, onOpenScheduleMenu, onConfirmPlan, onDiscardPlan, onUpdatePlanOperation, confirmingPlanId, savingPlanOperationKey, onQuickReply, quickReplyDisabled }: {
  historical: boolean;
  msg: ChatMessage;
  reportCard: ReportCard;
  onReminderAction?:(id:string,action:string)=>Promise<void>;
  onNotificationRefresh?:()=>void;
  onOpenSchedule?: (id: string, edit?: boolean) => void;
  onOpenScheduleMenu?: (id: string, x: number, y: number) => void;
  onConfirmPlan?: (messageId: string, planId: string) => void;
  onDiscardPlan?: (messageId: string) => void;
  onUpdatePlanOperation?: (planId: string, key: string, patch: Record<string, unknown>, action?: 'remove') => Promise<void>;
  confirmingPlanId?: string | null;
  savingPlanOperationKey?: string | null;
  onQuickReply?: (choice: OrbitQuickReplyChoice) => Promise<void>;
  quickReplyDisabled?: boolean;
}) {
  const isUser = msg.role === 'user';
  const {authHeaders,user}=useAuth();
  const navigation = [...(msg.orbitMeta?.actions || []), ...(msg.orbitMeta?.settingRefs || []).flatMap(item => {
    const action = settingAction(item.id, user?.role === 'admin'); return action ? [action] : [];
  })].filter((action,index,rows) => navigationHref(action,user?.role === 'admin') && rows.findIndex(a=>a.settingId===action.settingId)===index);
  const [editingOperationKey, setEditingOperationKey] = useState<string | null>(null);
  const [reminderBusy,setReminderBusy]=useState(false),[reminderError,setReminderError]=useState('');
  const [copyFeedback, setCopyFeedback] = useState('');
  const [quickReplyError, setQuickReplyError] = useState('');
  const roundAt = parseMessageTimestamp(msg.orbitMeta?.newRoundAt || null);
  const processingMs = msg.orbitMeta?.processingMs;
  const elapsed = typeof processingMs === 'number' && Number.isFinite(processingMs) && processingMs >= 0
    ? processingMs < 1000 ? '用时不到 1 秒' : `用时 ${Math.round(processingMs / 1000)} 秒`
    : undefined;
  const timestamp = parseMessageTimestamp(msg.timestamp);
  const scheduleItems = msg.type === 'plan' ? scheduleItemsForPlan(msg.scheduleItems || [], msg.plan?.operations || []) : msg.scheduleItems;
  const messageTime = <time className={`ai-message-timestamp${isUser ? ' is-user' : ''}${msg.type === 'error' ? ' is-error' : ''}`} dateTime={timestamp ? msg.timestamp || undefined : undefined}>{formatMessageTimestamp(msg.timestamp)}</time>;

  if (isUser) {
    return (
      <>
      {roundAt && <div className="orbit-context-divider" role="separator" aria-label="开始新一轮对话">
        <span><time dateTime={roundAt.toISOString()}>{roundAt.toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</time> · 开始新一轮对话</span>
      </div>}
      <div id={"orbit-message-"+msg.id} className="flex justify-end mb-3">
        <div
          className="orbit-user-message px-3 py-2 rounded-2xl rounded-tr-sm max-w-[88%] leading-relaxed whitespace-pre-line"
        >
          <ChatMarkdown text={msg.text || ''}/>
          {msg.attachments?.map(file=><ChatAttachmentCard key={file.id} file={file} authHeaders={authHeaders}/>)}
          {messageTime}
        </div>
      </div>
      </>
    );
  }

  const notification = msg.orbitMeta?.origin === 'notification' ? msg.orbitMeta : undefined;
  const proactive = msg.orbitMeta?.origin === 'proactive' ? msg.orbitMeta : undefined;
  const notice = notification?.notification;
  const dailyAction = notification?.dailyAction;
  const weeklyReport = notification?.weeklyReport;
  const isDigestCard = Boolean(dailyAction || weeklyReport);
  const isSingleNotice = Boolean((notification && !isDigestCard) || proactive);
  const showNoticeTitle = !dailyAction && !weeklyReport && notice && !scheduleItems?.some(schedule => schedule.title === notice.title);
  const prose = dailyAction || weeklyReport ? '' : notice ? notice.body : msg.text;
  const intentLabel: Record<string, string> = { create: '创建', update: '修改', delete: '删除', query: '查询', weather: '天气' };
  const isPlanMessage = msg.type === 'plan' && !notification && !proactive;
  const plan = msg.type === 'plan' ? msg.plan : undefined;
  const planState = plan?.state || 'pending';
  const firstOperation = plan?.operations[0]?.type;
  const groupedOperation = firstOperation && plan?.operations.every(operation => operation.type === firstOperation) ? firstOperation : undefined;
  const planTitle = groupedOperation ? planActionTitles[groupedOperation] : '执行计划';

  const noticeSource = notification?.sourceLabel;
  const noticeKind: 'schedule' | 'reminder' | 'system' | 'proactive' | 'notice' = proactive
    ? 'proactive'
    : noticeSource === '周期提醒' ? 'reminder'
    : noticeSource === '系统事件' ? 'system'
    : noticeSource === '日程' ? 'schedule'
    : 'notice';
  const noticeState = (notification?.state || proactive?.state || 'sent') as string;
  const noticeStateLabel = noticeState === 'handled'
    ? (proactive?.handledAction === 'complete' ? '已完成' : proactive?.nextReminderAt || notification?.nextReminderAt ? '已延后' : '已处理')
    : noticeState === 'discarded' ? '已失效'
    : (notification?.actionable || proactive) ? '待处理' : '';
  const NoticeIcon = noticeKind === 'reminder' ? Repeat
    : noticeKind === 'system' ? ShieldAlert
    : noticeKind === 'proactive' ? Sparkles
    : Bell;
  const noticeHeadingTitle = noticeKind === 'system' ? '系统事件'
    : noticeKind === 'proactive' ? 'Orbit 主动提醒'
    : 'Orbit 通知';
  const noticeHeadingPill = noticeKind === 'system' ? '管理员'
    : noticeKind === 'proactive' ? (proactive?.enhanced ? '智能提醒' : '基于事项信息')
    : (noticeSource || '提醒');

  if (isDigestCard && notification) {
    return (
      <article id={'orbit-message-'+msg.id} className="orbit-message is-notification orbit-message--digest" data-new={msg.isNew||undefined}>
        <div className="orbit-digest-shell">
          {dailyAction && <DailyActionCard action={dailyAction} legacyText={notice?.body} pushedAt={notice?.triggerAt}
            onOpen={onOpenSchedule} onRefresh={onNotificationRefresh} />}
          {weeklyReport && <WeeklyActivityCard report={weeklyReport} />}
          <OrbitNotificationCard meta={notification} report={reportCard} title={notice?.title || (dailyAction ? '今日行动提醒' : 'Orbit Weekly')} onRefresh={onNotificationRefresh} compact />
        </div>
      </article>
    );
  }

  if (isSingleNotice) {
    return (
      <article id={'orbit-message-'+msg.id} className={`orbit-message${notification ? ' is-notification' : ' is-proactive'} orbit-message--notice`} data-new={msg.isNew||undefined}>
        <section className="orbit-notice-card" data-kind={noticeKind} data-state={noticeState} aria-label={noticeHeadingTitle}>
          <header className="orbit-notice-header">
            <div className="orbit-notice-heading">
              <NoticeIcon size={14} aria-hidden="true" />
              <strong>{noticeHeadingTitle}</strong>
              <span className="orbit-notice-pill" data-kind={noticeKind}>{noticeHeadingPill}</span>
            </div>
            {noticeStateLabel ? <span className="orbit-notice-state" data-state={noticeState}>{noticeStateLabel}</span> : messageTime}
          </header>
          <div className="orbit-notice-body">
            {showNoticeTitle && <h2 className="orbit-notice-title">{notice.title}</h2>}
            {notification && scheduleItems && scheduleItems.length > 0 && (
              <div className="orbit-notice-task-list">
                {scheduleItems.map(schedule => <ScheduleMiniCard key={schedule.id} schedule={schedule} embedded onOpen={onOpenSchedule} onOpenMenu={onOpenScheduleMenu} />)}
              </div>
            )}
            {prose && (noticeKind === 'system'
              ? <div className="orbit-notice-metrics"><ChatMarkdown text={prose} /></div>
              : <div className="orbit-notice-prose"><ChatMarkdown text={prose} /></div>)}
            {msg.attachments?.map(file => <ChatAttachmentCard key={file.id} file={file} authHeaders={authHeaders} />)}
          </div>
          {notification && <OrbitNotificationCard meta={notification} report={reportCard} title={notice?.title || (msg.text || 'Orbit 通知').split('\n')[0]} onRefresh={onNotificationRefresh} />}
          {proactive && <footer className={`orbit-reminder-actions orbit-notice-footer${proactive.state === 'handled' ? ' is-handled' : ''}`}>
            <div className="orbit-notice-footer-meta">
              <small>{proactive.enhanced ? 'Orbit 主动提醒' : 'Orbit 主动提醒 · 基于事项信息'}</small>
              {proactive.state === 'handled' && <span className="orbit-notification-state">
                {proactive.handledAction === 'complete' ? '✓ 已完成' : proactive.nextReminderAt ? `已延后 · ${new Date(proactive.nextReminderAt).toLocaleString()}` : '已处理'}
                {proactive.handledAt && <small> · {new Date(proactive.handledAt).toLocaleString()}</small>}
              </span>}
              {proactive.state === 'discarded' && <span className="orbit-notification-state">提醒已失效，请查看当前事项</span>}
            </div>
            {proactive.state === 'sent' && <div className="orbit-notice-controls">
              <ReminderActionButtons busy={reminderBusy} onAction={action => {
                setReminderBusy(true);
                setReminderError('');
                void onReminderAction?.(proactive.eventId!, action).catch(e => setReminderError(e.message)).finally(() => setReminderBusy(false));
              }} />
            </div>}
            {reminderError && <p className="orbit-notice-error" role="alert">{reminderError}</p>}
          </footer>}
        </section>
      </article>
    );
  }


  return (
    <article id={'orbit-message-'+msg.id} className={`orbit-message${isPlanMessage ? ' orbit-message--plan' : ''}`} data-new={msg.isNew||undefined}>
      {isPlanMessage && <span className="orbit-plan-message-avatar"><Bot size={16} aria-hidden="true" /></span>}
      <header className="orbit-message-heading">
        {!isPlanMessage && <Bot size={17} aria-hidden="true" />}
        <span>AI 助手{!isPlanMessage && msg.intent && intentLabel[msg.intent] ? ` · ${intentLabel[msg.intent]}` : ''}</span>
        {isPlanMessage && messageTime}
        {elapsed && <span className="orbit-message-duration"><Clock size={13} aria-hidden="true" />{elapsed}</span>}
      </header>

      {msg.type === 'error' ? (
        <div className="orbit-message-error" role="alert">
          <ChatMarkdown text={msg.text || ''}/>
          {messageTime}
        </div>
      ) : (
        <div className="orbit-message-content">
          {showNoticeTitle && <h2 className="orbit-notification-title">{notice.title}</h2>}
          {dailyAction && <DailyActionCard action={dailyAction} legacyText={notice?.body} pushedAt={notice?.triggerAt}
            onOpen={onOpenSchedule} onRefresh={onNotificationRefresh} />}
          {weeklyReport && <WeeklyActivityCard report={weeklyReport} />}
          {notification && !dailyAction && !weeklyReport && scheduleItems && scheduleItems.length > 0 && (
            <div className="orbit-chat-task-list">{scheduleItems.map(schedule => <ScheduleMiniCard key={schedule.id} schedule={schedule} onOpen={onOpenSchedule} onOpenMenu={onOpenScheduleMenu} />)}</div>
          )}
          {prose && (historical && !notification && prose.length > 800
            ? <HistoricalReply text={prose} />
            : <ChatMarkdown text={prose} />)}
          {msg.attachments?.map(file => <ChatAttachmentCard key={file.id} file={file} authHeaders={authHeaders} />)}

            {msg.knowledgeSources && msg.knowledgeSources.length > 0 && (
              <div className="ai-knowledge-sources" aria-label="参考知识库">
                <div className="ai-knowledge-sources-title"><BookOpen size={13} aria-hidden="true" />参考知识库 · {msg.knowledgeSources.length} 条</div>
                <div className="ai-knowledge-source-list">
                  {msg.knowledgeSources.filter(source=>source.referenced !== false).map((source,index) => (
                    <Link key={source.id} className="ai-knowledge-source" to={source.target?.path || `/library/${encodeURIComponent(source.id)}`}>
                      <span className="ai-knowledge-source-head"><strong>{source.referenced ? `${index+1}. ` : ''}{source.title}</strong><span>查看</span></span>
                      {(source.summary || source.snippet) && <span className="ai-knowledge-source-snippet">{source.summary || source.snippet}</span>}
                      <small>{({knowledge:'知识',experience:'经验',idea:'想法'} as Record<string,string>)[source.type || ''] || '知识库内容'}</small>
                    </Link>
                  ))}
                </div>
                {msg.knowledgeSources.some(source=>source.referenced===false) && <details><summary>其他检索结果 · {msg.knowledgeSources.filter(source=>source.referenced===false).length} 条</summary>{msg.knowledgeSources.filter(source=>source.referenced===false).map(source=><Link key={source.id} className="ai-knowledge-source" to={source.target?.path || `/library/${encodeURIComponent(source.id)}`}><strong>{source.title}</strong><span className="ai-knowledge-source-snippet">{source.summary || source.snippet}</span></Link>)}</details>}
              </div>
            )}

            {plan && (
              <section className="orbit-plan" aria-label={planTitle} data-state={planState}>
                <header className="orbit-plan-header">
                  <div className="orbit-plan-heading">
                    <Calendar size={14} aria-hidden="true" /><strong>{planTitle}</strong>
                    <span className="orbit-plan-count">{plan.operations.length} 项</span>
                  </div>
                  <span className="orbit-plan-state" data-state={planState}>
                    {({ pending: '待确认', suspended: '已挂起', expired: '已过期', cancelled: '已取消', completed: planOutcomeLabel(plan), partially_completed: '部分操作已执行', failed: '执行失败' } as Record<string, string>)[planState] || '状态待同步'}
                  </span>
                </header>
                <div className="orbit-plan-body">
                  {plan.warnings.length > 0 && <div className="orbit-plan-warnings">
                    {plan.warnings.map((warning, index) => (
                      <p key={`${warning}-${index}`} className="orbit-plan-warning">需核对：{warning}</p>
                    ))}
                  </div>}
                  {plan.operations.map(operation => {
                    const target = isPlanMessage && scheduleItems?.find(schedule => schedule.id === operation.scheduleId);
                    return <PlanOperationCard
                    key={operation.key}
                    operation={operation}
                    showAction={!groupedOperation}
                    targetLink={target && <Button variant="link" size="small" className="orbit-plan-target"
                      aria-haspopup="dialog" aria-label={`打开日程详情：${target.title}`}
                      onClick={() => onOpenSchedule?.(target.id)}
                      onContextMenu={event => { event.preventDefault(); onOpenScheduleMenu?.(target.id, event.clientX, event.clientY); }}
                      onKeyDown={event => {
                        if (!(event.shiftKey && event.key === 'F10') && event.key !== 'ContextMenu') return;
                        event.preventDefault();
                        const anchor = event.currentTarget.getBoundingClientRect();
                        onOpenScheduleMenu?.(target.id, anchor.left + 24, anchor.top + 24);
                      }}>查看原事项</Button>}
                    disabled={planState !== 'pending'}
                    completed={planState === 'completed'}
                    editing={planState === 'pending' && editingOperationKey === operation.key}
                    saving={!!savingPlanOperationKey || !!confirmingPlanId}
                    onStartEdit={() => { if (planState === 'pending') setEditingOperationKey(operation.key); }}
                    onCancel={() => setEditingOperationKey(null)}
                    onSave={async patch => {
                      await onUpdatePlanOperation?.(plan.id, operation.key, patch);
                      setEditingOperationKey(null);
                    }}
                    onRemove={async () => {
                      setReminderError('');
                      try {
                        await onUpdatePlanOperation?.(plan.id, operation.key, {}, 'remove');
                        setEditingOperationKey(null);
                      } catch (error) { setReminderError(error instanceof Error ? error.message : '删除待创建条目失败'); }
                    }}
                    />;
                  })}
                </div>
                <footer className="orbit-plan-footer">
                  {planState === 'pending' && <>
                    <span className="orbit-plan-footer-hint">核对后确认</span>
                    <div className="orbit-plan-actions">
                      <Button size="small" variant="quiet" onClick={() => onDiscardPlan?.(msg.id)}
                        disabled={!!confirmingPlanId || !!savingPlanOperationKey}>取消</Button>
                      <Button size="small" variant="primary" leadingIcon={<Check size={14} aria-hidden="true" />}
                        onClick={() => onConfirmPlan?.(msg.id, plan.id)} loading={confirmingPlanId === plan.id} disabled={!!confirmingPlanId || !!savingPlanOperationKey}>
                        {confirmingPlanId === plan.id ? '正在执行…' : '确认执行'}
                      </Button>
                    </div>
                  </>}
                  {planState === 'completed' && <span className="orbit-plan-result" role="status"><Check size={14} aria-hidden="true" />
                    {groupedOperation === 'create_recurring' ? '已同步至周期事务' : '已同步至日程'}</span>}
                  {planState === 'cancelled' && <span role="status">已取消本次执行</span>}
                  {planState === 'expired' && <span role="status">本次计划已过期</span>}
                  {planState === 'suspended' && <>
                    <span role="status">草稿已挂起</span>
                    <Button size="small" onClick={() => void onUpdatePlanOperation?.(plan.id, 'resume', {})}>恢复这份草稿</Button>
                  </>}
                  {(planState === 'partially_completed' || planState === 'failed') && <>
                    <span role="status">{planState === 'partially_completed' ? '部分操作已执行，请核对未执行项' : '执行失败，正式结果请核对失败原因'}</span>
                    <Button size="small" disabled={!!savingPlanOperationKey}
                      onClick={() => void onUpdatePlanOperation?.(plan.id, 'retry', {}).catch(error => setReminderError(error.message))}>为失败项创建新草稿</Button>
                  </>}
                </footer>
              </section>
            )}

            {/* 使用结构化数据渲染可点击日程卡片 */}
            {!notification && !isPlanMessage && scheduleItems && scheduleItems.length > 0 && (
              <div className="orbit-chat-task-list">
                {scheduleItems.map(schedule => (
                  <ScheduleMiniCard
                    key={schedule.id}
                    schedule={schedule}
                    onOpen={onOpenSchedule}
                    onOpenMenu={onOpenScheduleMenu}
                  />
                ))}
              </div>
            )}
            {notification && <OrbitNotificationCard meta={notification} report={reportCard} title={notice?.title || (msg.text || 'Orbit 通知').split('\n')[0]} onRefresh={onNotificationRefresh} />}
            {navigation.length > 0 && <div className="orbit-setting-shortcuts">{navigation.map(action => {
              const known = settingAction(action.settingId, user?.role === 'admin')!;
              const presentation = {
                'settings.dailyReport': { icon: Newspaper, tone: 'report', label: '日报设置' },
                'settings.knowledge': { icon: BookOpen, tone: 'knowledge', label: '知识库设置' },
                'settings.profile': { icon: UserRound, tone: 'profile', label: '个人资料' },
                'settings.notifications': { icon: Bell, tone: 'notifications', label: '通知设置' },
                'settings.general': { icon: Settings, tone: 'report', label: known.label.replace(/^打开/, '') },
              }[known.target];
              const Icon = presentation.icon;
              return <Link className={`orbit-setting-card orbit-setting-card--${presentation.tone}`} aria-label={known.label} key={action.settingId} to={navigationHref(action, user?.role === 'admin')!}><Icon size={25} aria-hidden="true" /><span>{presentation.label}</span></Link>;
            })}</div>}
            {msg.orbitMeta?.origin==='proactive' && <div className={`orbit-reminder-actions ${msg.orbitMeta.state==='handled'?'is-handled':''}`}><small>{msg.orbitMeta.enhanced?'Orbit 主动提醒':'Orbit 主动提醒 · 基于事项信息'}</small>{msg.orbitMeta.state==='sent' && <div><ReminderActionButtons busy={reminderBusy} onAction={action=>{setReminderBusy(true);setReminderError('');void onReminderAction?.(msg.orbitMeta!.eventId!,action).catch(e=>setReminderError(e.message)).finally(()=>setReminderBusy(false));}} /></div>}{msg.orbitMeta.state==='handled'&&<span>{msg.orbitMeta.handledAction==='complete'?'✓ 已完成':msg.orbitMeta.nextReminderAt?`已延后 · ${new Date(msg.orbitMeta.nextReminderAt).toLocaleString()}`:'已处理'}{msg.orbitMeta.handledAt&&<small> · {new Date(msg.orbitMeta.handledAt).toLocaleString()}</small>}</span>}{msg.orbitMeta.state==='discarded'&&<span>提醒已失效，请查看当前事项</span>}{reminderError&&<p role="alert">{reminderError}</p>}</div>}
            {!!(msg.orbitMeta as any)?.sources?.length&&<details className="orbit-message-sources"><summary>联网来源 · {(msg.orbitMeta as any).sources.length}</summary>{(msg.orbitMeta as any).sources.map((source:any)=><a key={source.url} href={safeChatHref(source.url)} target="_blank" rel="noopener noreferrer"><strong>{source.title}</strong><small>{source.source} · {source.publishedAt?new Date(source.publishedAt).toLocaleString():'发布时间未知'} · 获取 {new Date(source.retrievedAt).toLocaleString()}</small></a>)}</details>}
            {!!(msg.orbitMeta as any)?.steps?.length&&<details className="orbit-message-steps"><summary>处理步骤</summary>{(msg.orbitMeta as any).steps.map((s:any)=><p key={s.id}>{s.state==='completed'?'✓':s.state==='failed'?'!':'…'} {s.label} · {s.query}</p>)}</details>}
            {!plan&&msg.plan?.state&&['completed','partially_completed','failed'].includes(msg.plan.state)&&<div className="orbit-outcome"><p role="status">{msg.plan.state==='completed'?`✓ ${planOutcomeLabel(msg.plan)}`:msg.plan.state==='partially_completed'?'部分操作已执行，请核对未执行项':'执行失败，正式结果请核对失败原因'}</p>{msg.plan.state!=='completed'&&<button type="button" className="secondary-button" disabled={!!savingPlanOperationKey} onClick={()=>void onUpdatePlanOperation?.(msg.plan!.id,'retry',{}).catch(e=>setReminderError(e.message))}>为失败项创建新草稿</button>}</div>}
            {msg.plan&&reminderError&&<p role="alert">{reminderError}</p>}
            {onQuickReply && <div className="orbit-quick-replies" role="group" aria-label="快捷回答">
              {(Object.keys(orbitQuickReplies) as OrbitQuickReplyChoice[]).map(choice => <Button key={choice} disabled={quickReplyDisabled}
                onClick={() => {
                  setQuickReplyError('');
                  void onQuickReply(choice).catch(error => setQuickReplyError(error instanceof Error ? error.message : '快捷回答发送失败，请重试。'));
                }}>{orbitQuickReplies[choice]}<ArrowUpRight size={14} aria-hidden="true" /></Button>)}
            </div>}
            {quickReplyError && <p className="orbit-inline-error" role="alert">{quickReplyError}</p>}
            <footer className="orbit-message-footer">
              {!isPlanMessage && messageTime}
              {!notification && prose && <Button variant="quiet" size="small" className="orbit-copy-reply"
                leadingIcon={<Copy size={14} aria-hidden="true" />}
                onClick={() => void copyNoteText(prose).then(() => setCopyFeedback('已复制回复')).catch(() => setCopyFeedback('请选中正文后复制'))}
              >复制回复</Button>}
              <span role="status">{copyFeedback}</span>
            </footer>
          </div>
      )}
    </article>
  );
}

// ==================== 主组件 ====================

function conversationTime(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  const now = new Date();
  if (!Number.isFinite(date.getTime())) return '';
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (date.toDateString() === now.toDateString()) return `${Math.floor(minutes / 60)}h`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? '昨天' : date.toLocaleDateString('zh-CN', {
    month: 'numeric', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
}

export const AiSchedulePanel = forwardRef<AiSchedulePanelHandle, AiSchedulePanelProps>(function AiSchedulePanel({
  onSchedulesCreated,
  onOpenSchedule,
  onOpenScheduleMenu,
  collapsed = false,
  onSaveNote,
  onChatStateChange,
  confirmation,
  embedded,
  history,
}, ref) {
  const [inputText, setInputText] = useState('');
  const [noteImages, setNoteImages] = useState<NoteImage[]>([]);
  const noteImageInputRef = useRef<HTMLInputElement>(null);


  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [confirmingPlanId, setConfirmingPlanId] = useState<string | null>(null);
  const [savingPlanOperationKey, setSavingPlanOperationKey] = useState<string | null>(null);
  const planMutationRef = useRef(false);
  const [noteMode, setNoteMode] = useState(false);
  const [saveNoteAsOne, setSaveNoteAsOne] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);

  const { isAuthenticated, authHeaders, user, token } = useAuth();
  const reportCard = useMemo(() => inAppReporter(() => {
    const headers = authHeaders();
    return token && headers.Authorization === `Bearer ${token}` ? headers : null;
  }), [authHeaders, token]);
  const chatEnabled = isAuthenticated && (!embedded || !!embedded.conversationId);
  const ai = useAiSelection(authHeaders, chatEnabled);
  const aiConnection = { provider: ai.provider, model: ai.model, ...(ai.connectionId ? { connectionId: ai.connectionId } : {}) };
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const starterFiles = useRef<HTMLInputElement>(null);
  const exampleRevision = useRef('');
  const savingNotesRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const followBottom=useRef(true),seenMessages=useRef(new Set<string>()),seenNewestTime=useRef(0);
  const [hasNewReply,setHasNewReply]=useState(false);
  const orbit = useOrbitChat(authHeaders,chatEnabled,embedded?.conversationId);
  const activeConversation = useRef(orbit.cid); activeConversation.current = orbit.cid;
  const attachments=useChatAttachments(orbit.cid,authHeaders);
  const isLoading = orbit.requests.some(r => r.state === 'running' || r.state === 'queued');
  const [composerMenuOpen, setComposerMenuOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [renameTitle, setRenameTitle] = useState<string | null>(null);
  const [targetConversation, setTargetConversation] = useState('');
  const location=useLocation();
  const [commandAction, setCommandAction] = useState<OrbitCommandAction>();
  const [commandResult, setCommandResult] = useState('');
  const missingAiConnection = !ai.loading && !ai.loadError && !ai.groups.some(group => group.connected);
  const aiProviderName = ai.connectionName || ai.providers.find(item => item.id === ai.provider)?.name || AI_PROVIDER_NAMES[ai.provider];
  const aiModelName = ai.models.find(item => item.id === ai.model)?.name || ai.model;
  const showSelectedModel = !ai.loading && !ai.error && ai.models.some(item => item.id === ai.model);
  const modelSummary = ai.loading ? '正在读取模型…' : showSelectedModel ? `${aiModelName} · ${aiProviderName}` : missingAiConnection ? '未配置模型' : '选择模型';
  const settingsReturnTo = location.pathname + location.search;
  const aiConnectionHref = aiConnectionSettings(ai.provider);
  const [notificationContext, setNotificationContext] = useState<NotificationContext>();
  const [contextScopes, setContextScopes] = useState<ChatContextScope[]>([]);
  const draftKey = composerDraftKey(user?.id || '', orbit.cid);
  const activeDraftKey = useRef(draftKey); activeDraftKey.current = draftKey;
  const changeText = useCallback((text: string) => { updateComposerDraft(draftKey, { text }); }, [draftKey]);
  const changeImages = useCallback((images: NoteImage[]) => { updateComposerDraft(draftKey, { images }); }, [draftKey]);
  const imageUpload = useNoteImageUpload(noteImages, changeImages);
  const draftReady = !!user?.id && !!orbit.cid;
  const navigateHelp = useNavigate();
  useEffect(() => {
    if (embedded) return;
    const state = location.state as { helpQuestion?: unknown; homeDraft?: unknown; homeContextScopes?: unknown; homeNote?: unknown } | null;
    const homeDraft = typeof state?.homeDraft === 'string' && state.homeDraft.length <= 1000 ? state.homeDraft.trim() : '';
    let scopes: ChatContextScope[] = [];
    try { scopes = parseChatContextScopes(state?.homeContextScopes); } catch { /* Invalid navigation metadata carries no context. */ }
    const note = state?.homeNote === true;
    const question = homeDraft || helpQuestion(state?.helpQuestion);
    if (!draftReady || !question && !note && !scopes.length) return;
    const draft = readComposerDraft(draftKey);
    const alreadyAdded = homeDraft && (draft.text === homeDraft || draft.text.endsWith('\n\n' + homeDraft) || draft.text.split('\n\n').includes(homeDraft));
    const text = !question || alreadyAdded ? draft.text : appendHelpQuestion(draft.text, question);
    const combined = parseChatContextScopes([...new Set([...(draft.contextScopes ?? []), ...scopes])]);
    if (text !== draft.text || combined.length !== (draft.contextScopes?.length ?? 0)) updateComposerDraft(draftKey, { text, contextScopes: combined });
    navigateHelp(location.pathname + location.search, { replace: true, state: {
      ...state, helpQuestion: undefined, homeDraft: undefined, homeContextScopes: undefined, homeNote: undefined,
    } });
    setNoteMode(note);
    textareaRef.current?.focus();
  }, [draftReady, draftKey, location.key, location.state, location.pathname, location.search, navigateHelp, !!embedded]);
  const mutationBusy = !!confirmation.busy || orbit.mutating;
  const [dropError, setDropError] = useState('');
  const uploadBlocked = orbit.creating || orbit.submitting || savingNotes || mutationBusy || (!noteMode && attachments.loading);
  const addImages = (files: File[]) => {
    const images = files.filter(isChatImage);
    if (!images.length) return;
    if (uploadBlocked) {
      setDropError('当前附件区正在处理，请稍后再添加图片。');
      return;
    }
    if (noteMode) void imageUpload.add(images);
    else void attachments.upload(images);
  };
  const { dragging, dropProps } = useFileDrop(uploadBlocked || (noteMode && imageUpload.busy), files => {
    setDropError(files.some(file => !isChatImage(file)) ? '拖放支持 JPEG、PNG 和 WebP 图片。其他附件请用添加菜单。' : '');
    addImages(files);
  });
  const destructiveBlocked = orbit.creating || orbit.submitting || savingNotes || imageUpload.busy || !!confirmingPlanId || !!savingPlanOperationKey || attachments.files.some(file => ['uploading', 'processing'].includes(file.state));
  const clearDisabled = !draftReady || destructiveBlocked || isLoading || mutationBusy;
  const cannotSend = !draftReady || orbit.creating || orbit.submitting || savingNotes || mutationBusy || (noteMode ? imageUpload.busy || (!inputText.trim() && !noteImages.length) : (!inputText.trim() && !attachments.files.length) || !attachments.ready || !ai.ready);
  useEffect(() => {
    const sync = (key: string) => { if (key === draftKey) { const draft = readComposerDraft(key); setInputText(draft.text); setNoteImages(draft.images); setNotificationContext(draft.notificationContext); setContextScopes(draft.contextScopes ?? []); } };
    sync(draftKey); return subscribeComposerDraft(sync);
  }, [draftKey]);
  useEffect(() => {
    const continueChat = (event: Event) => {
      const detail = (event as CustomEvent<NotificationContext>).detail;
      if (typeof detail?.notificationId !== 'string' || !detail.notificationId || detail.notificationId.length > 200 || typeof detail.title !== 'string') return;
      updateComposerDraft(draftKey, { notificationContext: { notificationId: detail.notificationId, title: detail.title.slice(0, 200) } });
      setNoteMode(false); textareaRef.current?.focus();
    };
    window.addEventListener('orbit:continue-notification', continueChat);
    return () => window.removeEventListener('orbit:continue-notification', continueChat);
  }, [draftKey]);
  useEffect(()=>{setRenameTitle(null);followBottom.current=true;seenMessages.current.clear();setHasNewReply(false);},[orbit.cid,user?.id]);

  useEffect(() => {
    onChatStateChange?.({ hasMessages: messages.length > 0, busy: isLoading, clearDisabled });
  }, [isLoading, messages.length, clearDisabled, onChatStateChange]);

  const clearConversation = useCallback(async (id: string) => {
    if (destructiveBlocked || (id === orbit.cid && isLoading)) throw new Error('请等待当前操作结束后再清空对话');
    await orbit.clear(id);
    if (id === activeConversation.current) { attachments.clear(); updateComposerDraft(activeDraftKey.current, { notificationContext: undefined, contextScopes: undefined }); setHasNewReply(false); }
  }, [destructiveBlocked, isLoading, orbit.cid, orbit.clear, attachments.clear]);
  const closeComposerMenu = () => setComposerMenuOpen(false);

  useEffect(() => {
    const messageTime = (message: any) => Date.parse(message.timestamp || message.created_at || '') || 0;
    if (!orbit.history.length) { seenNewestTime.current = 0; followBottom.current = true; setHasNewReply(false); }
    const isNew = (message: any) => seenMessages.current.size > 0 && !seenMessages.current.has(message.id) && messageTime(message) > seenNewestTime.current;
    setMessages(orbit.history.map(m => ({
      id: m.id, role: m.role, type: m.type || 'text', text: m.text || m.content || '',
      intent: m.intent, scheduleItems: m.scheduleItems, plan: m.plan, knowledgeSources: m.knowledgeSources,orbitMeta:m.orbitMeta,attachments:m.attachments,
      timestamp: m.timestamp || m.created_at || null,
      isNew:isNew(m),
    })));
    if(seenMessages.current.size>0&&!followBottom.current&&orbit.history.some(m=>m.role==='assistant'&&isNew(m)))setHasNewReply(true);
    seenNewestTime.current = Math.max(seenNewestTime.current, ...orbit.history.map(messageTime));
    seenMessages.current=new Set(orbit.history.map(m=>m.id));
  }, [orbit.history]);

  // State refreshes do not scroll; only a changed message sequence may follow the bottom.
  const messageSequence = messages.map(message => message.id).join('\n');
  useEffect(() => {
    const container = messagesContainerRef.current;
    if(followBottom.current)container?.scrollTo({ top: container.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth' });
  }, [messageSequence]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    const nextHeight = Math.min(textarea.scrollHeight, 144);
    textarea.style.height = `${Math.max(nextHeight, 40)}px`;
    textarea.style.overflowY = textarea.scrollHeight > 144 ? 'auto' : 'hidden';
  }, [inputText, collapsed]);

  const handleUpdatePlanOperation = useCallback(async (planId: string, key: string, patch: Record<string, unknown>, action?: 'remove') => {
    if (planMutationRef.current) throw new Error('计划正在处理中，请稍候');
    planMutationRef.current = true;
    const savingKey = `${planId}:${key}`;
    setSavingPlanOperationKey(savingKey);
    try {
      const expectedRevision=messages.find(m=>m.plan?.id===planId)?.plan?.revision||1;
      const lifecycle=['resume','retry'].includes(key);
      const response = await fetch(lifecycle?`/api/ai-chat/plans/${encodeURIComponent(planId)}/${key}`:`/api/ai-chat/plans/${encodeURIComponent(planId)}/operations/${encodeURIComponent(key)}`, {
        method: lifecycle?'POST':action === 'remove' ? 'DELETE' : 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({...patch,expectedRevision}),
      });
      const data = await readJsonResponse(response);
      if (!response.ok || !data.plan) throw new Error(data.error || '保存计划项失败');
      if(key==='retry'){await orbit.refresh();return;}
      setMessages(previous => previous.map(message => message.plan?.id === planId ? {
        ...message,
        plan: data.plan,
        ...(action === 'remove' ? {text: data.plan.reply} : {}),
      } : message));
    } finally {
      planMutationRef.current = false;
      setSavingPlanOperationKey(null);
    }
  }, [authHeaders,messages,orbit.refresh]);

  const submitMessage = useCallback(async (rawText: string, options: { clearComposer?: boolean } = {}) => {
    const text = rawText.trim()||(attachments.files.length?'请阅读附件并说明主要内容':'');if(!text||!attachments.ready||!ai.ready) return;
    const submitted = snapshotComposerDraft(draftKey);
    const command = parseHomeCommandLine(text, user?.role === 'admin');
    const schedule = command.command?.id === 'schedule' ? commandMessage('schedule', command.text, command.scopes) : undefined;
    try {
      const scopes = [...new Set([...(submitted.contextScopes || []), ...(schedule?.scopes || [])])];
      const accepted = await orbit.send(schedule?.text ?? text,{calendarId:'personal',...aiConnection,notificationId:submitted.notificationContext?.notificationId,contextScopes:scopes.length ? scopes : undefined,attachmentIds:attachments.files.map(f=>f.id)});
      if(accepted && activeDraftKey.current === submitted.key) attachments.clear();
      if(accepted && options.clearComposer !== false) consumeComposerDraft(submitted, false);
    } catch(error) {orbit.setError(error instanceof Error?error.message:'发送失败，请重试');}
  }, [orbit.send,orbit.setError,ai.provider,ai.model,ai.connectionId,ai.ready,attachments,draftKey,user?.role]);

  const sendQuickReply = useCallback(async (messageId: string, choice: OrbitQuickReplyChoice) => {
    await orbit.send(orbitQuickReplies[choice], { calendarId: 'personal', ...aiConnection, quickReply: { messageId, choice } });
  }, [orbit.send, ai.provider, ai.model, ai.connectionId]);

  const latestEmbeddedResult = embedded?.results?.at(-1)?.id;
  useEffect(() => {
    if (!latestEmbeddedResult) return;
    const container = messagesContainerRef.current;
    const content = container?.firstElementChild;
    if (!container || !content) return;
    const scroll = () => { if (followBottom.current) container.scrollTop = container.scrollHeight; };
    followBottom.current = true;
    const frame = requestAnimationFrame(scroll);
    const observer = new ResizeObserver(scroll);
    observer.observe(content);
    observer.observe(container);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [latestEmbeddedResult]);

  const answeredQuickReplies = new Set([
    ...messages.map(message => message.orbitMeta?.quickReplyTo),
    ...orbit.requests.map(request => request.quickReplyTo),
  ]);

  const handleSubmit = useCallback(() => {
    void submitMessage(inputText, { clearComposer: true });
  }, [inputText, submitMessage]);

  const handleSaveNotes = useCallback(async () => {
    if (savingNotesRef.current || orbit.creating || mutationBusy || imageUpload.busy || (!inputText.trim() && !noteImages.length)) return;
    savingNotesRef.current = true;
    const submitted = snapshotComposerDraft(draftKey);
    setSavingNotes(true);
    orbit.setError('');
    try {
      await onSaveNote?.(submitted.text, submitted.images.map(image => image.id), saveNoteAsOne);
      consumeComposerDraft(submitted, true);
    } catch (error) {
      orbit.setError(error instanceof Error ? error.message : '保存记事失败，输入已保留。');
    } finally {
      savingNotesRef.current = false; setSavingNotes(false);
      textareaRef.current?.focus();
    }
  }, [inputText, noteImages, imageUpload.busy, onSaveNote, saveNoteAsOne, orbit.creating, mutationBusy, draftKey, orbit.setError]);


  const handleConfirmPlan = useCallback(async (messageId: string, planId: string) => {
    if (planMutationRef.current) return;
    planMutationRef.current = true;
    setConfirmingPlanId(planId);
    try {
      const response = await fetch('/api/ai-chat/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({ planId,expectedRevision:messages.find(m=>m.plan?.id===planId)?.plan?.revision||1 }),
      });
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || '确认计划失败');
      setMessages(previous => previous.map(message => message.id === messageId ? {
        ...message,
        type: 'schedules',
        text: data.reply,
        plan: undefined,
        scheduleItems: data.scheduleItems || [],
      } : message));
      await orbit.refresh();
      if (data.changed) {
        onSchedulesCreated?.(data.changedDetails?.created || []);
        window.dispatchEvent(new Event('orbit:data-change'));
      }
    } catch (error: any) {
      setMessages(previous => [...previous, {
        id: (Date.now() + 2).toString(),
        role: 'assistant',
        type: 'error',
        text: error?.message || '确认计划失败，请重试。',
        timestamp: new Date().toISOString(),
      }]);
    } finally {
      planMutationRef.current = false;
      setConfirmingPlanId(null);
    }
  }, [authHeaders, confirmingPlanId, onSchedulesCreated,messages,orbit.refresh]);

  const handleDiscardPlan = useCallback(async (messageId: string) => {
    if (planMutationRef.current) return;
    const discarded = messages.find(message => message.id === messageId);
    if (discarded?.plan) {
      planMutationRef.current = true;
      setSavingPlanOperationKey(`${discarded.plan.id}:cancel`);
      try { const response=await fetch(`/api/ai-chat/plans/${encodeURIComponent(discarded.plan.id)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ expectedRevision: discarded.plan.revision||1 }),
      });const data=await readJsonResponse(response);if(!response.ok)throw new Error(data.error||'取消失败');await orbit.refresh();}
      catch(error){orbit.setError(error instanceof Error?error.message:'取消失败');}
      finally { planMutationRef.current = false; setSavingPlanOperationKey(null); }
    }
  }, [authHeaders, messages,orbit.refresh,orbit.setError]);

  const commands = useOrbitCommandMenu({
    input: textareaRef, admin: user?.role === 'admin', draft: inputText, scopes: contextScopes, setDraft: changeText,
    setScopes: scopes => updateComposerDraft(draftKey, { contextScopes: scopes }),
    onCommand(item, text, scopes, origin) {
      const message = commandMessage(item.id, text, scopes);
      if (message) {
        if (!ai.ready) { orbit.setError(ai.error || '模型尚未就绪，请稍后重试。'); return; }
        void orbit.send(message.text, {
          calendarId: 'personal', ...aiConnection, contextScopes: message.scopes,
        }).catch(error => orbit.setError(error.message));
      } else if (item.id === 'search') {
        window.dispatchEvent(new CustomEvent('orbit:open-search', { detail: origin }));
      } else if (item.id === 'admin') window.dispatchEvent(new CustomEvent('orbit:open-admin'));
      else if (item.id === 'note') setCommandAction({ kind: 'note', text });
      else if (item.id === 'schedule' || item.id === 'reminder' || item.id === 'checkin') setCommandAction({ kind: item.id });
      else if (item.href) navigateHelp(item.href);
    },
  });
  const submittedHome = useRef<EmbeddedOrbitSubmission>();
  const homeLinesByRequest = useRef(new Map<string, string>());
  const homeSubmission = embedded?.submission;
  useEffect(() => {
    if (!homeSubmission || submittedHome.current === homeSubmission || ai.loading || ai.saving || !orbit.cid) return;
    submittedHome.current = homeSubmission;
    if (!ai.ready) {
      orbit.setError(ai.error || '请先在 AI 设置中连接模型，再重试发送。');
      homeSubmission.finish(false);
      return;
    }
    void orbit.send(homeSubmission.text, {
      calendarId: 'personal', ...aiConnection, contextScopes: homeSubmission.scopes,
    }, id => { homeLinesByRequest.current.set(id, homeSubmission.line); }).then(homeSubmission.finish).catch(error => {
      orbit.setError(error instanceof Error ? error.message : '发送失败，请重试');
      homeSubmission.finish(false);
    });
  }, [homeSubmission, orbit.cid, orbit.send, orbit.setError, ai.loading, ai.saving, ai.ready, ai.error, ai.provider, ai.model, ai.connectionId]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!noteMode) commands.keys(e);
    if (e.defaultPrevented) return;
    if (cannotSend && !e.nativeEvent.isComposing && e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); return; }
    if (noteMode) {
      if (!e.nativeEvent.isComposing && e.key === 'Enter' && e.ctrlKey) {
        e.preventDefault();
        void handleSaveNotes();
      }
      return;
    }
    if (!e.nativeEvent.isComposing && e.key === 'Enter' && e.ctrlKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  useImperativeHandle(ref, () => ({ clearCurrentConversation: () => clearConversation(orbit.cid), refresh: orbit.refresh,startConversation:(id:string,title:string)=>orbit.create(id,title) }), [clearConversation,orbit.cid,orbit.create,orbit.refresh]);

  const jumpedMessage=useRef(''), jumpPageAttempt=useRef('');
  useEffect(()=>{const id=new URLSearchParams(location.search).get('message');if(!id||jumpedMessage.current===location.search)return;followBottom.current=false;const element=document.getElementById('orbit-message-'+id);if(element){element.scrollIntoView({block:'center'});element.classList.add('setting-search-target');jumpedMessage.current=location.search;}else if(orbit.nextBefore&&!orbit.loadingOlder&&jumpPageAttempt.current!==location.search+':'+orbit.nextBefore){jumpPageAttempt.current=location.search+':'+orbit.nextBefore;void orbit.loadOlder().catch(error=>orbit.setError(error.message));}},[location.search,messages,orbit.nextBefore,orbit.loadingOlder,orbit.loadOlder]);

  const fileStarter = { Icon: Files, title: '读文件和图片', hint: '选择附件，提取重点', kind: 'files', draft: '请提取附件里的重点，并列出需要跟进的事项。' } as const;
  const starterCards = [
    { Icon: CalendarDays, title: '安排日程', hint: '确认后加入日程', kind: 'schedule', draft: '帮我安排明天下午的项目讨论，留出 30 分钟准备。' },
    { Icon: ClipboardCheck, title: '梳理今天', hint: '分别查看日程和打卡进度', kind: 'today', draft: '请查看今天的安排和打卡。请分为「日程」和「打卡」两部分，分别列出已完成和还可以完成的事项。没有记录或资料不足时请分别说明。' },
    { Icon: StickyNote, title: '随手记一笔', hint: '切到记事，写好后点保存', kind: 'note', draft: '' },
    fileStarter,
  ] as const;
  function applyStarter(card: typeof starterCards[number]) {
    const current = readComposerDraft(draftKey);
    // Only replace an untouched example. Edited or manually typed content belongs to the user.
    const useExample = !current.text || current.revision === exampleRevision.current;
    const text = useExample ? card.draft : current.text;
    const contextScopes: ChatContextScope[] = card.kind === 'today' ? ['schedule', 'checkin'] : [];
    const next = updateComposerDraft(draftKey, { text, contextScopes });
    exampleRevision.current = useExample ? next.revision : '';
    setNoteMode(card.kind === 'note');
    textareaRef.current?.focus({ preventScroll: true });
  }
  function conversationRow(c: OrbitConversation) {
    const key = `delete:${c.id}`;
    const title = c.is_main ? 'Orbit' : c.title;
    const destructiveLabel = c.is_main ? '清理主对话历史' : '删除';
    const disabled = mutationBusy || orbit.creating;
    const updated = conversationTime(c.updated_at);
    const operations = [
      ...(!c.is_main ? [{ id: 'rename', label: '重命名', disabled, onSelect: () => {
        setTargetConversation(c.id);
        setRenameTitle(c.title);
        if (history && !history.wide) history.close();
      } }] : []),
      { id: 'delete', label: destructiveLabel, danger: true,
        disabled: disabled || destructiveBlocked || (c.id === orbit.cid && isLoading),
        onSelect: () => { void confirmation.run({
          key, title: c.is_main ? '清理主对话历史？' : '删除对话？',
          description: `将清除“${title}”的对话记录，此操作无法撤销。`,
          confirmLabel: c.is_main ? '清理历史' : '删除对话',
        }, async () => {
          orbit.setError('');
          if (c.is_main) await clearConversation(c.id);
          else await orbit.remove(c.id);
        }); },
      },
    ];
    return <div key={c.id} className="orbit-conversation-row" data-active={c.id === orbit.cid || undefined}>
      <SurfaceButton className="orbit-conversation-select" disabled={disabled} aria-current={c.id === orbit.cid || undefined}
        aria-label={c.is_main ? 'Orbit（主对话）' : undefined} title={title}
        onClick={() => { orbit.select(c.id); if (history && !history.wide) history.close(); }}>
        {!!c.is_main && <MessageSquare size={16} aria-hidden="true" />}<span>{title}</span>
        {!!c.unread && <em aria-label={`${c.unread} 条未读提醒`}>{c.unread}</em>}
      </SurfaceButton>
      <div className="orbit-conversation-meta">
        {!c.is_main && updated && <time dateTime={c.updated_at}>{updated}</time>}
        <Menu trigger={<IconButton variant="quiet" size="small" className="orbit-conversation-more" label={`对话操作：${title}`}>
          <MoreHorizontal size={17} aria-hidden="true" />
        </IconButton>} label={`对话操作：${title}`} items={operations} />
      </div>
    </div>;
  }
  const mainConversation = orbit.conversations.find(c => c.is_main);
  const conversationContent = history && <div id="orbit-history" className="orbit-history-content" aria-label="对话列表">
    <SurfaceButton className="orbit-history-new" disabled={orbit.creating || mutationBusy} onClick={() => {
      void orbit.create().then(() => { if (!history.wide) history.close(); }).catch(error => orbit.setError(error.message));
    }}><Plus size={17} aria-hidden="true" />{orbit.creating ? '正在创建…' : '新对话'}</SurfaceButton>
    {mainConversation && conversationRow(mainConversation)}
    <div className="orbit-history-recent">
      <h2>最近</h2>
      <div className="orbit-conversation-list">{orbit.conversations.filter(c => !c.is_main).map(conversationRow)}</div>
    </div>
  </div>;
  const requestTimes = new Map(orbit.requests.map(request => [request.userMessageId,request.createdAt]));
  const homeLines = embedded && new Map(orbit.requests.map(request => [request.userMessageId, homeLinesByRequest.current.get(request.id)]));
  return (
    <div className={embedded ? "home-embedded-chat" : "ai-assistant-workspace orbit-workspace"}>
      {history && (history.wide ? <div className="orbit-history-slot" data-open={history.open || undefined}>
        <aside className="orbit-conversations" aria-hidden={!history.open} ref={node => { if (node) node.inert = !history.open; }}>
          <header className="orbit-sidebar-head"><strong>Orbit</strong>
            <IconButton variant="quiet" size="small" label="收起历史对话" onClick={history.close}><PanelLeftClose size={18} aria-hidden="true" /></IconButton>
          </header>
          {conversationContent}
        </aside>
      </div> : <Drawer side="left" title="Orbit" open={history.open} returnFocus={history.trigger}
        onOpenChange={open => { if (!open) history.close(); }}>{conversationContent}</Drawer>)}
      {composerMenuOpen && <OrbitComposerMenu ai={ai} onClose={closeComposerMenu} busy={orbit.creating || orbit.submitting || savingNotes || mutationBusy}
        onSelectModel={() => { closeComposerMenu(); setModelPickerOpen(true); }}
        autoKnowledge={orbit.autoKnowledge} onKnowledge={value => { void orbit.preference(value).catch(error => orbit.setError(error.message)); }}
        noteMode={noteMode} attachmentsDisabled={(noteMode ? noteImages.length >= 3 || imageUpload.busy : attachments.files.length >= 3) || orbit.creating || orbit.submitting || savingNotes || mutationBusy}
        onAttach={() => { (noteMode ? noteImageInputRef : attachmentInputRef).current?.click(); closeComposerMenu(); }} />}
      {commandAction && <OrbitCommandActions action={commandAction} onClose={() => setCommandAction(undefined)}
        onSaved={(title, detail) => setCommandResult(title + ' · ' + detail)} />}
      <div className="orbit-chat-main">
      {commandResult && <div role="status" className="orbit-refresh-status">{commandResult} <Button variant="quiet" size="small" onClick={() => setCommandResult('')}>关闭</Button></div>}
      {orbit.creating && <div className="orbit-refresh-status" role="status">正在创建对话…</div>}
      {renameTitle!==null && <form className="orbit-dialog-row" onSubmit={e => {e.preventDefault();void orbit.rename(renameTitle,targetConversation).then(()=>setRenameTitle(null)).catch(e=>orbit.setError(e.message));}}><input aria-label="对话名称" value={renameTitle} maxLength={100} onChange={e=>setRenameTitle(e.target.value)} autoFocus /><button type="submit">保存</button><button type="button" onClick={()=>setRenameTitle(null)}>取消</button></form>}
      {orbit.refreshError && <div className="orbit-refresh-status" role="status">{orbit.refreshError}</div>}
      {orbit.error && <div className="orbit-error" role="alert">{orbit.error}<button type="button" onClick={()=>orbit.setError('')} aria-label="关闭提示">×</button></div>}

      <div className="flex flex-col h-full schedule-ai-panel" style={{ backgroundColor: 'var(--orbit-content-surface)' }}>
      {!collapsed && (
        <>
          {/* 对话区域 */}
          <div ref={messagesContainerRef} data-orbit-messages className="flex-1 overflow-y-auto px-3 py-3" onScroll={e=>{const el=e.currentTarget;followBottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<80;if(followBottom.current)setHasNewReply(false);}}>
          <div className="schedule-ai-reading-column">
        {!embedded && messages.length === 0 && !isLoading && draftReady && (
          <section className="orbit-chat-empty" aria-labelledby="orbit-chat-empty-heading">
            <div className="orbit-chat-empty-mark"><img className="orbit-brand-o" src={new URL("../../docs/assets/orbit-brand/o-light.svg", import.meta.url).href} alt="" /></div>
            <h1 id="orbit-chat-empty-heading">你好，我是 Orbit</h1>
            <div className="orbit-chat-starters">
              <div hidden><Input key={draftKey} ref={starterFiles} type="file" hidden multiple accept={chatFileAccept} onChange={event => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (!files.length || activeDraftKey.current !== draftKey) return;
                applyStarter(fileStarter);
                void attachments.upload(files);
              }} /></div>
              {starterCards.map(card => <Button key={card.kind} variant="quiet" className="orbit-chat-starter"
                leadingIcon={<span className="orbit-chat-starter-icon"><card.Icon size={19} aria-hidden="true" /></span>}
                disabled={uploadBlocked || imageUpload.busy || (card.kind === 'files' && attachments.loading)} onClick={() => {
                  if (card.kind === 'files' && attachments.files.length < 3) starterFiles.current?.click();
                  else applyStarter(card);
                }}>
                <strong>{card.title}</strong><span>{card.hint}</span>
              </Button>)}
            </div>
          </section>
        )}

        {/* 消息列表 */}
        {orbit.nextBefore && <Button disabled={orbit.loadingOlder} onClick={() => { const container = messagesContainerRef.current; const oldHeight = container?.scrollHeight || 0, oldTop = container?.scrollTop || 0; followBottom.current = false; void orbit.loadOlder().then(() => requestAnimationFrame(() => requestAnimationFrame(() => { if (container) container.scrollTop = oldTop + container.scrollHeight - oldHeight; }))).catch(e => orbit.setError(e.message)); }}>{orbit.loadingOlder ? '加载中…' : '加载更早记录'}</Button>}
        {([
          ...messages.filter(msg=>!(msg.type==='error'&&(msg.orbitMeta as any)?.requestId&&orbit.requests.some(r=>r.id===(msg.orbitMeta as any).requestId))).map(msg => ({ id: 'message:'+msg.id, at: requestTimes.get(msg.id) || msg.timestamp || '', msg, request: undefined })),
          ...orbit.requests.filter(request=>request.state!=='completed'||!(request.responseMessageId&&messages.some(m=>m.id===request.responseMessageId))).map(request => ({ id: 'request:'+request.id, at: request.createdAt || '', msg: undefined, request })),
          ...(embedded?.results ?? []).map(result => ({ id: result.id, at: result.at, result })),
        ] as { id: string; at: string; msg?: ChatMessage; request?: (typeof orbit.requests)[number]; result?: OrbitActionResult }[]).sort((a,b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(entry => entry.msg ? (

          <MessageBubble
            key={entry.id}
            reportCard={reportCard}
            historical={entry.msg.id !== messages.at(-1)?.id}
            msg={homeLines?.has(entry.msg.id) ? { ...entry.msg, text: homeLines.get(entry.msg.id) ?? entry.msg.text } : entry.msg}
            onOpenSchedule={onOpenSchedule}
            onNotificationRefresh={()=>{void orbit.refresh('notification');window.dispatchEvent(new Event('orbit:data-change'));}}
            onReminderAction={orbit.reminderAction}
            onOpenScheduleMenu={onOpenScheduleMenu}
            onConfirmPlan={handleConfirmPlan}
            onDiscardPlan={handleDiscardPlan}
            onUpdatePlanOperation={handleUpdatePlanOperation}
            confirmingPlanId={confirmingPlanId}
            savingPlanOperationKey={savingPlanOperationKey}
            onQuickReply={entry.msg.orbitMeta?.scheduleQuickReplies && !answeredQuickReplies.has(entry.msg.id)
              ? choice => sendQuickReply(entry.msg!.id, choice) : undefined}
            quickReplyDisabled={!ai.ready || orbit.submitting || orbit.creating || orbit.mutating}
          />
        ) : entry.request ? <OrbitRequestStatus key={entry.id} request={entry.request} onAction={verb => orbit.action(entry.request!.id,verb)}/>
          : entry.result ? <div key={entry.id} id={entry.id} onClickCapture={event => {
            // Retrying the latest result resumes following after scrolling to its retry button.
            if (entry.id !== latestEmbeddedResult || !(event.target instanceof Element) || !event.target.closest('[data-home-result-retry]')) return;
            followBottom.current = true;
            const container = messagesContainerRef.current;
            if (container) container.scrollTop = container.scrollHeight;
          }}><OrbitActionResultCard result={entry.result} /></div> : null)}

        {/* 加载中 */}
        {hasNewReply&&<button type="button" className="orbit-new-reply" onClick={()=>{followBottom.current=true;setHasNewReply(false);const el=messagesContainerRef.current;el?.scrollTo({top:el.scrollHeight,behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});}}>有新回复 · 滚动到底部</button>}

          </div>

          </div>

          {/* 输入框 */}
          {!embedded && <div className="flex-shrink-0 schedule-ai-composer-wrap orbit-command-anchor" ref={commands.composer} onKeyDown={event => { if (event.target !== textareaRef.current) commands.keys(event); }}>
            <div className="orbit-composer-content">
              {!noteMode && notificationContext && <div className="orbit-notification-reply" role="status"><span>回复：{notificationContext.title}</span><button type="button" aria-label="清除关联通知" onClick={() => updateComposerDraft(draftKey, { notificationContext: undefined })}><X size={16} aria-hidden="true" /></button></div>}
            {!noteMode && <ChatContextChips scopes={contextScopes} onRemove={id => {
              updateComposerDraft(draftKey, { contextScopes: contextScopes.filter(scope => scope !== id) });
              textareaRef.current?.focus({ preventScroll: true });
            }} />}
            {!noteMode && orbit.autoKnowledge&&<button type="button" className="orbit-knowledge-chip" onClick={()=>void orbit.preference(false).catch(e=>orbit.setError(e.message))}>知识库已开启 ×</button>}
            <div className="orbit-composer-controls">
              <OrbitSegmentedControl label="发送方式" value={noteMode ? 'note' : 'command'} options={[{ value: 'command', label: '指令' }, { value: 'note', label: '记事' }]}
                disabled={orbit.creating || orbit.submitting || savingNotes || mutationBusy} onChange={value => setNoteMode(value === 'note')} />
              {noteMode ? (
                <label className="orbit-composer-save-as-one">
                  <Checkbox label="整段保存" checked={saveNoteAsOne} onCheckedChange={setSaveNoteAsOne} disabled={savingNotes} />
                  整段保存
                </label>
              ) : <div className="orbit-model-summary">
                <AiModelPicker ai={ai} busy={orbit.creating || orbit.submitting || savingNotes || mutationBusy}
                  settingsReturnTo={settingsReturnTo} open={modelPickerOpen} onOpenChange={setModelPickerOpen}
                  trigger={<Button type="button" className="orbit-model-trigger" data-unavailable={!showSelectedModel && !ai.loading || undefined} variant="quiet" title={modelSummary} aria-label={`切换模型 · ${modelSummary}`}>
                  <span className="orbit-model-name">{showSelectedModel ? <>
                    <span>{aiModelName}</span>{' · '}<span className="orbit-model-service">{aiProviderName}</span>
                  </> : modelSummary}</span><ChevronDown size={14} aria-hidden="true" />
                </Button>} />
              </div>}
            </div>
            <div className="orbit-composer-drop" data-dragging={dragging || undefined} {...dropProps}>
            {dragging && <div className="orbit-composer-drop-hint" role="status">松开添加图片</div>}
            {dropError && <p role="alert" className="orbit-inline-error">{dropError}</p>}
            <div hidden={noteMode}><ChatAttachmentComposer authHeaders={authHeaders} {...attachments} inputRef={attachmentInputRef} showAddButton={false} disabled={noteMode || uploadBlocked} /></div>
            <NoteImageInput inputRef={noteImageInputRef} disabled={orbit.creating || imageUpload.busy || savingNotes || mutationBusy} onFiles={files => { void imageUpload.add(files); }} />
            {noteMode && <><NoteImageGallery images={noteImages} editable disabled={savingNotes || imageUpload.busy || mutationBusy} onChange={changeImages} />{imageUpload.busy && <p role="status">图片上传中…</p>}{imageUpload.error && <p role="alert" className="orbit-inline-error">{imageUpload.error}</p>}</>}
            {!noteMode && missingAiConnection && <p id="orbit-ai-connection-hint" className="orbit-composer-hint" role="status">
              未连接可用模型 ·{' '}
              <TextLink to={aiConnectionHref} state={{ settingsReturnTo }}>去配置 {aiProviderName}</TextLink>
            </p>}
            <div className={`schedule-ai-composer orbit-compact-composer${noteMode ? ' is-note-mode' : ''}`}>
              <IconButton type="button" className="orbit-composer-plus" variant="quiet" label="更多功能" aria-haspopup="dialog" aria-expanded={composerMenuOpen}
                disabled={orbit.creating || orbit.submitting || savingNotes || mutationBusy} onClick={() => setComposerMenuOpen(true)}><Plus size={22} aria-hidden="true" /></IconButton>
              <Textarea
                compact
                ref={textareaRef}
                value={inputText}
                {...(noteMode ? { onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => changeText(event.target.value) } : commands.fieldProps)}
                onPaste={event => {
                  const clipboard = event.clipboardData;
                  const files = Array.from(clipboard.files);
                  if (!files.length) {
                    for (const item of clipboard.items) {
                      const file = item.getAsFile();
                      if (file) files.push(file);
                    }
                  }
                  const imageFiles = files.filter(file => file.type.startsWith('image/') || isChatImage(file));
                  if (!imageFiles.length) return;
                  event.preventDefault();
                  const text = event.clipboardData.getData('text/plain');
                  if (text) {
                    const field = event.currentTarget;
                    const start = field.selectionStart;
                    changeText(inputText.slice(0, start) + text + inputText.slice(field.selectionEnd));
                    requestAnimationFrame(() => field.setSelectionRange(start + text.length, start + text.length));
                  }
                  setDropError(imageFiles.some(file => !isChatImage(file)) ? '粘贴支持 JPEG、PNG 和 WebP 图片。' : '');
                  addImages(imageFiles);
                }}
                onKeyDown={handleKeyDown}
                disabled={!draftReady || orbit.creating || mutationBusy}
                placeholder={noteMode ? noteImages.length ? '记录文字，与图片一起保存…' : saveNoteAsOne ? '保留换行，保存为一条记事…' : '每行一条，或添加图片…' : '发消息或安排日程…'}
                rows={1}
                className="resize-none text-sm outline-none bg-transparent border-0 schedule-ai-composer-field"
                style={{ color: 'var(--orbit-content-text)', border: 0, boxShadow: 'none' }}
                aria-label={noteMode ? '记事输入框' : 'AI 助手输入框'}
              />
              <span className="schedule-ai-composer-shortcut">{noteMode ? 'Enter 换行 · Ctrl+Enter 保存' : 'Enter 换行 · Ctrl+Enter 发送'}</span>
              <Tooltip content={noteMode ? '保存' : '发送'}><IconButton
                type="button"
                onClick={noteMode ? () => { void handleSaveNotes(); } : handleSubmit}
                disabled={cannotSend}
                className="schedule-ai-send-button"
                aria-busy={orbit.submitting || savingNotes || undefined}
                label={noteMode ? '保存记事' : '发送'}
                title={noteMode ? '保存' : '发送'}
              >
                {orbit.submitting || savingNotes
                  ? <Loader2 size={20} className="animate-spin" aria-hidden="true" />
                  : noteMode ? <Save size={20} aria-hidden="true" /> : <ArrowUp size={20} aria-hidden="true" />
                }
              </IconButton></Tooltip>
            </div>
            </div>
            </div>
            {commands.panel}
          </div>}
        </>
      )}
      </div>
      </div>
    </div>
  );
});
