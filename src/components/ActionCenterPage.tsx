import { missingProof, readCompletion, uncertainWrite, unknownWrite } from '../utils/writeRecovery';
import { monitoredFetch } from '../utils/browser-performance';
import { requestError } from '../utils/request-error';
import { OrbitDialog } from './OrbitDialog';
import { ArrowUpRight, CalendarClock, CheckCircle2, ChevronDown, Edit3, MoreVertical, Paperclip, RefreshCw, Trash2, X } from 'lucide-react';
import { KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ActionRow, Button, DatePicker, Textarea, IconButton, Input, Menu, Select, isCalendarDate, useActionConfirmation } from '../ui';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import type { Schedule } from './calendar/schedule-types';
import { ScheduleDetailModal } from './calendar/ScheduleDetailModal';
import { ScheduleFormModal } from './calendar/ScheduleFormModal';
import { UnscheduledTodoDrawer } from './UnscheduledTodoDrawer';

interface ActionItem {
  id: string;
  sourceType: 'schedule' | 'reminder';
  sourceId: string;
  instanceId: string | null;
  title: string;
  dueAt: string;
  plannedAt?: string | null;
  allDay: boolean;
  status: 'upcoming' | 'today' | 'overdue' | 'completed';
  priority: 'high' | 'medium' | 'low';
  nextAction: string;
  itemType: 'event' | 'todo' | 'recurring';
  isUnscheduled: boolean;
  completedAt: string | null;
  completionId: string | null;
  proof: {
    note: string | null;
    amountCents: number | null;
    currency: string;
    billDate: string | null;
    attachments: Array<{ id: string; originalName: string; mimeType: string; sizeBytes: number }>;
  } | null;
}

interface ActionCenterData {
  next: ActionItem | null;
  today: ActionItem[];
  tomorrow: ActionItem[];
  upcoming: ActionItem[];
  overdue: ActionItem[];
  unscheduled: ActionItem[];
  completedToday: ActionItem[];
  upcomingDays: number;
}

interface NotificationItem {
  id: string;
  channel: 'email' | 'in_app' | 'browser';
  title: string;
  body: string;
  status: string;
  readAt: string | null;
  createdAt: string;
}

const emptyData: ActionCenterData = { next: null, today: [], tomorrow: [], upcoming: [], overdue: [], unscheduled: [], completedToday: [], upcomingDays: 7 };

function fileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`无法读取附件：${file.name}`));
    reader.readAsDataURL(file);
  });
}

function formatDate(value: string, allDay = false): string {
  if (allDay) {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${Number(match[2])}月${Number(match[3])}日 全天`;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

type ActionMenuAction = 'edit' | 'delete' | 'defer-one-day' | 'convert-to-unscheduled';

function ActionItemMenu({ item, open, onToggle, onAction }: {
  item: ActionItem;
  open: boolean;
  onToggle: () => void;
  onAction: (action: ActionMenuAction) => void;
}) {
  const entries: Array<{ action: ActionMenuAction; label: string; icon?: typeof Edit3; danger?: boolean }> = [
    { action: 'edit', label: '编辑', icon: Edit3 },
    ...(item.sourceType === 'schedule' && !item.isUnscheduled && item.status !== 'completed'
      ? [{ action: 'defer-one-day' as const, label: '顺延一天' }]
      : []),
    ...(item.sourceType === 'schedule' && !item.isUnscheduled && item.status !== 'completed' && item.itemType !== 'recurring'
      ? [{ action: 'convert-to-unscheduled' as const, label: '转为无固定期限' }]
      : []),
    { action: 'delete', label: '删除', icon: Trash2, danger: true },
  ];

  return <Menu label={`${item.title} 的更多设置`} open={open} onOpenChange={next => { if (next !== open) onToggle(); }} trigger={<IconButton data-confirm-anchor={item.sourceType + ':' + item.sourceId} label={`打开 ${item.title} 的更多操作`} variant="quiet"><MoreVertical size={19} aria-hidden="true" /></IconButton>} items={entries.map(entry => ({ id: entry.action, label: entry.label, danger: entry.danger, icon: entry.icon ? <entry.icon size={16} /> : undefined, onSelect: () => onAction(entry.action) }))} />;
}

function ActionList({ title, hint, items, tone, menuScope, headerControl, onComplete, onEdit, onMenuAction, openMenuId, setOpenMenuId, completingId }: {
  title: string;
  hint: string;
  items: ActionItem[];
  tone: 'normal' | 'warning' | 'danger';
  menuScope: string;
  headerControl?: ReactNode;
  onComplete: (item: ActionItem) => void;
  onEdit: (item: ActionItem) => void;
  onMenuAction: (item: ActionItem, action: ActionMenuAction) => void;
  openMenuId: string | null;
  setOpenMenuId: (id: string | null) => void;
  completingId: string | null;
}) {
  return <section className={'action-section ' + tone}>
    <div className="action-section-head"><div><h2>{title}</h2>{hint && <span>{hint}</span>}</div><div className="action-section-head-tools">{headerControl}<strong>{items.length}</strong></div></div>
    {items.length === 0 ? <div className="action-empty">这里暂时没有事项</div> : <div className="action-list">
      {items.map(item => {
        const menuId = menuScope + ':' + item.id;
        return <article
        key={item.id}
        className="action-row action-row--task"
      >
        <div className="action-row-actions">
          <IconButton variant="quiet"
            type="button"
            label={`${completingId === item.id ? '正在完成' : '完成'}：${item.title}`}
            title={completingId === item.id ? '完成中' : '完成'}
            onClick={event => { event.stopPropagation(); onComplete(item); }}
            onKeyDown={event => event.stopPropagation()}
            disabled={completingId === item.id}
          >
            {completingId === item.id ? <RefreshCw size={17} className="spin" aria-hidden="true" /> : <CheckCircle2 size={17} aria-hidden="true" />}
          </IconButton>
        </div>
        {item.sourceType === 'schedule' ? <ActionRow compact className="action-row-main" aria-label={`编辑日程：${item.title}`} title={item.title} onClick={() => onEdit(item)} description={<><span aria-label={`${{high:'高',medium:'中',low:'低'}[item.priority]}优先级`}><span className={'priority-dot ' + item.priority} aria-hidden="true" />{{high:'高',medium:'中',low:'低'}[item.priority]}</span> · {item.itemType === 'recurring' ? '周期事务' : item.itemType === 'todo' ? '待办' : '日程'} · {item.plannedAt ? `安排 ${formatDate(item.plannedAt, true)} · 到期 ${formatDate(item.dueAt,true)}` : formatDate(item.dueAt, item.allDay)}{item.nextAction && ` · ${item.nextAction}`}</>} /> : <div className="action-row-label"><strong>{item.title}</strong><span>{<><span aria-label={`${{high:'高',medium:'中',low:'低'}[item.priority]}优先级`}><span className={'priority-dot ' + item.priority} aria-hidden="true" />{{high:'高',medium:'中',low:'低'}[item.priority]}</span> · {item.itemType === 'recurring' ? '周期事务' : item.itemType === 'todo' ? '待办' : '日程'} · {item.plannedAt ? `安排 ${formatDate(item.plannedAt, true)} · 到期 ${formatDate(item.dueAt,true)}` : formatDate(item.dueAt, item.allDay)}{item.nextAction && ` · ${item.nextAction}`}</>}</span></div>}
        <ActionItemMenu item={item} open={openMenuId === menuId} onToggle={() => setOpenMenuId(openMenuId === menuId ? null : menuId)} onAction={action => { setOpenMenuId(null); onMenuAction(item, action); }} />
      </article>;
      })}
    </div>}
  </section>;
}

function SuspendedTodoSection({ items, onViewAll, onComplete, onEdit, onMenuAction, openMenuId, setOpenMenuId, completingId }: {
  items: ActionItem[];
  onViewAll: () => void;
  onComplete: (item: ActionItem) => void;
  onEdit: (item: ActionItem) => void;
  onMenuAction: (item: ActionItem, action: ActionMenuAction) => void;
  openMenuId: string | null;
  setOpenMenuId: (id: string | null) => void;
  completingId: string | null;
}) {
  return <section id="suspended-todos" className="action-section suspended-todo-section">
    <div className="suspended-todo-head">
      <div className="suspended-todo-title">
        <div className="suspended-todo-icon"><CalendarClock size={19} /></div>
        <div><div className="suspended-todo-title-row"><h2>挂起待办</h2><IconButton label="查看全部挂起待办" variant="quiet" onClick={onViewAll}><ArrowUpRight size={18} aria-hidden="true" /></IconButton></div><span>没有具体执行日期，完成前会一直保留在这里</span></div>
      </div>
      <strong>{items.length}</strong>
    </div>
    {items.length === 0 ? <div className="suspended-todo-empty">暂无无固定期限待办</div> : <div className="action-list">
      {items.map(item => {
        const menuId = 'suspended:' + item.id;
        return <article
        key={item.id}
        className="action-row action-row--task suspended-todo-row"
      >
        <div className="suspended-todo-actions">
          <IconButton variant="quiet"
            type="button"
            label={`${completingId === item.id ? '正在完成' : '完成'}：${item.title}`}
            title={completingId === item.id ? '完成中' : '完成'}
            onClick={event => { event.stopPropagation(); onComplete(item); }}
            onKeyDown={event => event.stopPropagation()}
            disabled={completingId === item.id}
          >
            {completingId === item.id ? <RefreshCw size={17} className="spin" aria-hidden="true" /> : <CheckCircle2 size={17} aria-hidden="true" />}
          </IconButton>
        </div>
        <ActionRow compact className="action-row-main" aria-label={`编辑待办：${item.title}`} title={item.title} onClick={() => onEdit(item)} description={<><span aria-label={`${{high:'高',medium:'中',low:'低'}[item.priority]}优先级`}><span className={'priority-dot ' + item.priority} aria-hidden="true" />{{high:'高',medium:'中',low:'低'}[item.priority]}</span> · 无固定期限{item.nextAction && ` · ${item.nextAction}`}</>} />
        <ActionItemMenu item={item} open={openMenuId === menuId} onToggle={() => setOpenMenuId(openMenuId === menuId ? null : menuId)} onAction={action => { setOpenMenuId(null); onMenuAction(item, action); }} />
      </article>;
      })}
    </div>}
  </section>;
}

export function ActionCenterPage() {
  const confirmation = useActionConfirmation();
  const { authHeaders } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<ActionCenterData>(emptyData);
  const [days, setDays] = useState(7);
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState('');
  const completionBaseline = useRef('');
  const [editingSchedule, setEditingSchedule] = useState<Schedule | null>(null);
  const [detailSchedule, setDetailSchedule] = useState<Schedule | null>(null);
  const [completedDetail, setCompletedDetail] = useState<ActionItem | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [reopeningId, setReopeningId] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [showUnscheduled, setShowUnscheduled] = useState(false);
  const [proofCheck, setProofCheck] = useState(false);
  const savedFields = useRef('');
  const [completionEditTarget, setCompletionEditTarget] = useState<ActionItem | null>(null);
  const [completionExistingFiles, setCompletionExistingFiles] = useState<NonNullable<ActionItem['proof']>['attachments']>([]);
  const [completionRemovedFileIds, setCompletionRemovedFileIds] = useState<string[]>([]);
  const [completionNote, setCompletionNote] = useState('');
  const [completionAmount, setCompletionAmount] = useState('');
  const [completionBillDate, setCompletionBillDate] = useState('');
  const [completionFiles, setCompletionFiles] = useState<File[]>([]);

  const loadActions = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    try {
      const response = await monitoredFetch('/api/action-center?upcomingDays=' + days, { headers: authHeaders() });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '加载失败');
      setData({ ...emptyData, ...result });
      setActionError('');
    } catch (error) {
      setActionError(requestError(error, '行动读取失败，请重试'));
    } finally {
      if (showLoading) setLoading(false);
    }
  }, [authHeaders, days]);

  useEffect(() => { loadActions(); }, [loadActions]);
  useEffect(() => {
    const refresh = () => { void loadActions(false); };
    window.addEventListener('orbit:data-change', refresh);
    return () => window.removeEventListener('orbit:data-change', refresh);
  }, [loadActions]);

  const complete = async (item: ActionItem) => {
    if (completingId) return;
    setCompletingId(item.id);
    setActionError('');
    try {
      const response = await monitoredFetch('/api/completions', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          sourceType: item.sourceType,
          sourceId: item.sourceId,
          instanceId: item.instanceId,
          note: null,
          amountCents: null,
          currency: 'CNY',
          billDate: null,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.completion) throw new Error(result.error || '登记完成失败');
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (error) { setActionError(requestError(error, '登记完成失败', true)); }
    finally { setCompletingId(null); }
  };

  const openCompletionEditor = (item: ActionItem) => {
    if (!item.completionId) return setActionError('当前事项没有可编辑的完成记录。');
    setDetailSchedule(null);
    setCompletedDetail(null);
    setActionError('');
    completionBaseline.current = JSON.stringify([item.proof?.note || '', item.proof?.amountCents == null ? '' : (item.proof.amountCents / 100).toFixed(2), item.proof?.billDate || '']);
    savedFields.current = '';
    setProofCheck(false);
    setCompletionEditTarget(item);
    setCompletionExistingFiles(item.proof?.attachments || []);
    setCompletionRemovedFileIds([]);
    setCompletionNote(item.proof?.note || '');
    setCompletionAmount(item.proof?.amountCents == null ? '' : (item.proof.amountCents / 100).toFixed(2));
    setCompletionBillDate(item.proof?.billDate || '');
    setCompletionFiles([]);
  };

  const saveCompletionEdit = async () => {
    const item = completionEditTarget;
    if (!item?.completionId || completingId) return;
    if (completionBillDate && !isCalendarDate(completionBillDate)) return setActionError('请选择有效的账单日期');
    const amount = completionAmount.trim();
    if (amount && (!/^\d+(?:\.\d{1,2})?$/.test(amount) || Number(amount) > 100_000_000)) {
      return setActionError('金额应为非负数字，最多保留两位小数');
    }
    if (completionExistingFiles.length + completionFiles.length > 5 || completionFiles.some(file => file.size > 10 * 1024 * 1024)) {
      return setActionError('完成证明最多保留 5 个附件，每个附件不能超过 10MB');
    }
    setCompletingId(item.id);
    setActionError('');
    try {
      const payload = JSON.stringify({ note: completionNote.trim(), amountCents: amount ? Math.round(Number(amount) * 100) : null,
        currency: 'CNY', billDate: completionBillDate });
      if (proofCheck) {
        const latest = await readCompletion(authHeaders(), item.sourceId, { id: item.completionId });
        if (!latest) throw new Error();
        const remaining = await missingProof(completionFiles, latest.attachments);
        const removals = completionRemovedFileIds.filter(id => latest.attachments.some(a => a.id === id));
        setCompletionFiles(remaining);
        setCompletionExistingFiles(latest.attachments.filter(a => !removals.includes(a.id)));
        setCompletionRemovedFileIds(removals);
        const same = (latest.note || '').trim() === completionNote.trim() && (latest.billDate || '') === completionBillDate &&
          latest.amountCents === (amount ? Math.round(Number(amount) * 100) : null);
        savedFields.current = same ? payload : '';
        setProofCheck(false);
        if (remaining.length || removals.length || !same) {
          setActionError(same ? '已核对，仍有附件变更待保存。' : '当前记录与输入不同，请核对后保存。');
          return;
        }
      } else {
        if (payload !== savedFields.current) {
          const response = await monitoredFetch('/api/completions/' + item.completionId, {
            method: 'PUT', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(30000), body: payload,
          });
          const result = await response.json();
          if (response.status >= 500 || response.status === 408 || (response.ok && !result.completion)) throw unknownWrite();
          if (!response.ok) throw new Error(result.error || '保存完成记录失败');
          savedFields.current = payload;
        }
        if (completionFiles.length) {
          const files = await Promise.all(completionFiles.map(async file => ({
            name: file.name,
            mimeType: file.type,
            base64: await fileAsBase64(file),
          })));
          const upload = await fetch(`/api/completions/${item.completionId}/attachments`, {
            method: 'POST',
            headers: { ...authHeaders(), 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000),
            body: JSON.stringify({ files }),
          });
          const uploadResult = await upload.json();
          if (upload.status >= 500 || upload.status === 408 || (upload.ok && !Array.isArray(uploadResult.attachments))) throw unknownWrite();
          if (!upload.ok) throw new Error(uploadResult.error || '上传附件失败');
          setCompletionFiles([]);
          setCompletionExistingFiles(files => [...files, ...(uploadResult.attachments || [])]);
        }

        for (const attachmentId of completionRemovedFileIds) {
          const remove = await monitoredFetch('/api/attachments/' + attachmentId, { method: 'DELETE', headers: authHeaders() });
          if (remove.status >= 500 || remove.status === 408) throw unknownWrite();
          if (!remove.ok) {
            const removeResult = await remove.json().catch(() => ({}));
            throw new Error(removeResult.error || '删除旧附件失败');
          }
          setCompletionRemovedFileIds(ids => ids.filter(id => id !== attachmentId));
        }
      }
      setCompletionEditTarget(null);
      setCompletedDetail(null);
      setDetailSchedule(null);
      await loadActions(false);
    } catch (error) {
      if (proofCheck) setActionError('暂时无法核对完成记录，请稍后再试。');
      else if (uncertainWrite(error)) {
        setProofCheck(true);
        setActionError(savedFields.current ? '记录已保存，附件变更待核对。' : '保存结果待核对。');
      } else setActionError(requestError(error, '保存完成记录失败', true));
    } finally { setCompletingId(null); }
  };

  const openScheduleEditor = async (item: ActionItem) => {
    if (item.sourceType !== 'schedule') return;
    try {
      const response = await monitoredFetch('/api/schedules/' + item.sourceId, { headers: authHeaders() });
      const result = await response.json();
      if (!response.ok || !result.schedule) throw new Error(result.error || '读取日程失败');
      setEditingSchedule(result.schedule as Schedule);
    } catch (error) {
      setActionError(requestError(error, '读取日程失败'));
    }
  };

  const performMenuAction = async (item: ActionItem, action: ActionMenuAction) => {
    if (action === 'edit') {
      if (item.sourceType === 'schedule') await openScheduleEditor(item);
      else navigate('/reminders?edit=' + encodeURIComponent(item.sourceId));
      return;
    }
    if (action === 'delete') {
      const endpoint = item.sourceType === 'schedule'
        ? '/api/schedules/' + item.sourceId
        : '/api/cycle-reminders/' + item.sourceId;
      try {
        const response = await fetch(endpoint, { method: 'DELETE', headers: authHeaders() });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '删除失败');
        window.dispatchEvent(new Event('orbit:data-change'));
      } catch (error) {
        setActionError(requestError(error, '删除失败', true)); return false;
      }
      return;
    }
    if (item.sourceType !== 'schedule') return;
    try {
      const response = await monitoredFetch('/api/schedules/' + item.sourceId + '/actions', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ action }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '操作失败');
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (error) {
      setActionError(requestError(error, '操作失败', true)); return false;
    }
  };

  const handleMenuAction = (item: ActionItem, action: ActionMenuAction) => {
    if (action !== 'delete' && action !== 'convert-to-unscheduled') { void performMenuAction(item, action); return; }
    void confirmation.run({ title: action === 'delete' ? '删除事项？' : '转为无固定期限待办？', description: action === 'delete' ? `确定删除“${item.title}”吗？${item.sourceType === 'schedule' ? '删除后无法从行动中心恢复。' : '周期事务及历史记录将被删除，无法撤销。'}` : `将“${item.title}”转为无固定期限待办？原日期会被清除。`, confirmLabel: action === 'delete' ? '删除事项' : '确认转换', kind: item.sourceType === 'schedule' ? 'popover' : 'dialog', anchor: document.querySelector<HTMLElement>(`[data-confirm-anchor="${CSS.escape(item.sourceType + ':' + item.sourceId)}"]`) }, () => performMenuAction(item, action));
  };

  const openCompletedDetails = async (item: ActionItem) => {
    if (item.sourceType !== 'schedule') {
      setCompletedDetail(item);
      return;
    }
    try {
      const response = await monitoredFetch('/api/schedules/' + item.sourceId, { headers: authHeaders() });
      const result = await response.json();
      if (!response.ok || !result.schedule) throw new Error(result.error || '读取日程详情失败');
      setCompletedDetail(item);
      setDetailSchedule(result.schedule as Schedule);
    } catch (error) {
      setActionError(requestError(error, '读取日程详情失败'));
    }
  };

  const reopenCompleted = async (item: ActionItem) => {
    if (reopeningId) return;
    setReopeningId(item.id);
    try {
      const response = item.completionId
        ? await monitoredFetch('/api/completions/' + item.completionId + '/reopen', {
          method: 'POST',
          headers: authHeaders(),
        })
        : item.sourceType === 'schedule'
        ? await monitoredFetch('/api/schedules/' + item.sourceId + '/toggle', {
          method: 'POST',
          headers: authHeaders(),
        })
        : null;
      if (!response) throw new Error('当前完成记录无法恢复为未完成');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '设为未完成失败');
      setCompletedDetail(null);
      setDetailSchedule(null);
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (error) {
      setActionError(requestError(error, '设为未完成失败', true));
    } finally {
      setReopeningId(null);
    }
  };

  const deleteScheduleFromDetails = async (id: string) => {
    try {
      const response = await monitoredFetch('/api/schedules/' + id, { method: 'DELETE', headers: authHeaders() });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '删除日程失败');
      setDetailSchedule(null);
      setCompletedDetail(null);
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (error) {
      throw error instanceof Error ? error : new Error('删除日程失败');
    }
  };

  const toggleScheduleFromDetails = async (id: string) => {
    try {
      const response = await monitoredFetch('/api/schedules/' + id + '/toggle', { method: 'POST', headers: authHeaders() });
      const result = await response.json();
      if (!response.ok || !result.schedule) throw new Error(result.error || '更新完成状态失败');
      setDetailSchedule(null);
      setCompletedDetail(null);
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (error) {
      throw error instanceof Error ? error : new Error('更新完成状态失败');
    }
  };

  const saveScheduleEdit = async (form: Partial<Schedule>) => {
    if (!editingSchedule) return;
    try {
      const response = await monitoredFetch('/api/schedules/' + editingSchedule.id, {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
        body: JSON.stringify(form),
      });
      const result = await response.json();
      if (!response.ok || !result.schedule) throw new Error(result.error || '保存日程失败');
      setEditingSchedule(null);
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (error) {
      throw error instanceof Error ? error : new Error('保存日程失败');
    }
  };

  const openAttachment = async (attachment: { id: string; originalName: string }) => {
    const response = await monitoredFetch('/api/attachments/' + attachment.id, { headers: authHeaders() });
    if (!response.ok) { setActionError('附件读取失败，请重试。'); return; }
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = attachment.originalName;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <div className="action-center-page">{confirmation.dialog}
    <header className="action-center-header">
      <div><div className="eyebrow">TODAY COMMAND CENTER</div><h1>今日行动中心</h1></div>

    </header>

    {actionError && !completionEditTarget && <div className="action-inline-notice error" role="alert">{actionError}<button type="button" onClick={() => void loadActions(false)}>重新读取</button></div>}
    {showUnscheduled && <UnscheduledTodoDrawer onClose={() => setShowUnscheduled(false)} onChanged={() => void loadActions(false)} />}

    {loading && ![...data.today, ...data.tomorrow, ...data.upcoming, ...data.overdue, ...data.completedToday, ...data.unscheduled].length ? <div className="empty-panel"><div className="loading-dot" />正在整理今天的行动</div> : <>
      <div className="action-agenda">
      <SuspendedTodoSection items={data.unscheduled} onViewAll={() => setShowUnscheduled(true)} onComplete={complete} onEdit={openScheduleEditor} onMenuAction={handleMenuAction} openMenuId={openMenuId} setOpenMenuId={setOpenMenuId} completingId={completingId} />
      <ActionList title="今天" hint="" items={data.today} tone="normal" menuScope="today" onComplete={complete} onEdit={openScheduleEditor} onMenuAction={handleMenuAction} openMenuId={openMenuId} setOpenMenuId={setOpenMenuId} completingId={completingId} />
      <ActionList title="明天" hint="" items={data.tomorrow} tone="normal" menuScope="tomorrow" onComplete={complete} onEdit={openScheduleEditor} onMenuAction={handleMenuAction} openMenuId={openMenuId} setOpenMenuId={setOpenMenuId} completingId={completingId} />
      <ActionList title="即将到期" hint="" items={data.upcoming} tone="warning" menuScope="upcoming" headerControl={<Select variant="inline" label="即将到期筛选范围" value={String(days)}
        options={[3, 7, 14].map(days => ({ value: String(days), label: `未来 ${days} 天` }))}
        onValueChange={value => { if (value) setDays(Number(value)); }} />} onComplete={complete} onEdit={openScheduleEditor} onMenuAction={handleMenuAction} openMenuId={openMenuId} setOpenMenuId={setOpenMenuId} completingId={completingId} />
      <ActionList title="已经逾期" hint="逾期周期仍可手动完成，不会消失" items={data.overdue} tone="danger" menuScope="overdue" onComplete={complete} onEdit={openScheduleEditor} onMenuAction={handleMenuAction} openMenuId={openMenuId} setOpenMenuId={setOpenMenuId} completingId={completingId} />
      </div>
      <section className="completed-section">
        <button type="button" onClick={() => setShowCompleted(value => !value)}>
          <CheckCircle2 size={17} /> 今天已完成 {data.completedToday.length} 项 <ChevronDown size={15} className={showCompleted ? 'rotated' : ''} />
        </button>
        {showCompleted && <div className="action-list">
          {data.completedToday.map(item => <article
            className="action-row completed editable"
            key={item.id}
            onClick={() => openCompletedDetails(item)}
            onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openCompletedDetails(item);
              }
            }}
            tabIndex={0}
            role="button"
            aria-label={`查看已完成事项：${item.title}`}
          >
            <CheckCircle2 size={16} />
            <div className="action-row-main">
              <div className="action-row-title">{item.title}</div>
              <div className="action-row-meta">
                <span>{item.itemType === 'recurring' ? '周期事务' : item.itemType === 'todo' ? '待办' : '日程'}</span>
                <span>{item.plannedAt ? `安排 ${formatDate(item.plannedAt, true)} · 到期 ${formatDate(item.dueAt,true)}` : formatDate(item.dueAt, item.allDay)}</span>
                {item.completedAt && <span>完成于 {formatDate(item.completedAt)}</span>}
                {item.nextAction && <span>{item.nextAction}</span>}
                {item.proof?.note && <span>备注：{item.proof.note}</span>}
                {item.proof?.amountCents != null && <span>金额：{(item.proof.amountCents / 100).toFixed(2)} {item.proof.currency}</span>}
                {item.proof?.billDate && <span>账单日：{item.proof.billDate}</span>}
              </div>
              {item.proof?.attachments.length ? <div className="proof-files">{item.proof.attachments.map(file => <button key={file.id} onClick={event => { event.stopPropagation(); openAttachment(file); }}><Paperclip size={13} />{file.originalName}</button>)}</div> : null}
            </div>
            <div className="completed-row-actions">
              <button type="button" className="secondary-button completed-detail-button" onClick={event => { event.stopPropagation(); openCompletedDetails(item); }}>详情</button>
              <button type="button" className="complete-button completed-reopen-button" onClick={event => { event.stopPropagation(); reopenCompleted(item); }} disabled={reopeningId === item.id || (!item.completionId && item.sourceType !== 'schedule')}>
                {reopeningId === item.id ? '处理中…' : '设为未完成'}
              </button>
            </div>
          </article>)}
        </div>}
      </section>
    </>}


    {completionEditTarget && <OrbitDialog label="编辑完成记录" busy={!!completingId} error={actionError} onClose={() => setCompletionEditTarget(null)} discardMessage="放弃修改后，尚未保存的内容将丢失。是否继续？" canClose={() => (JSON.stringify([completionNote, completionAmount, completionBillDate]) === completionBaseline.current && !completionFiles.length && !completionRemovedFileIds.length)}>{close => <>
      <div className="complete-modal completion-proof-modal">
        <button type="button" className="icon-button modal-close" onClick={close} disabled={!!completingId} aria-label="关闭"><X size={16} /></button>
        <div className="complete-icon"><Edit3 size={24} /></div>
        <h2>编辑“{completionEditTarget.title}”的完成记录</h2>
        <p>完成记录已保存；可补充或修改备注、金额、账单日期和证明附件。</p>
        {actionError && <p className="orbit-inline-error" role="alert">{actionError}</p>}<fieldset className="orbit-form-fields completion-proof-grid" disabled={!!completingId || proofCheck}>
          <label className="form-label">金额（元）<Input inputMode="decimal" value={completionAmount} onChange={event => setCompletionAmount(event.target.value)} placeholder="例如 128.50" /></label>
          <div className="form-label"><span>账单日期</span><DatePicker label="账单日期" value={completionBillDate} disabled={!!completingId} onChange={setCompletionBillDate} onDraftChange={setCompletionBillDate} /></div>
          <label className="form-label full">完成备注<Textarea rows={3} value={completionNote} onChange={event => setCompletionNote(event.target.value)} placeholder="例如：已核对账单并完成付款" /></label>
          {completionExistingFiles.length > 0 && <div className="form-label full completion-attachment-list"><span>已有证明附件</span>{completionExistingFiles.map(file => <div key={file.id} className="completion-attachment-row"><button type="button" onClick={() => openAttachment(file)}><Paperclip size={13} />{file.originalName}</button><button type="button" className="icon-button" aria-label={`删除附件 ${file.originalName}`} onClick={() => { setCompletionExistingFiles(files => files.filter(current => current.id !== file.id)); setCompletionRemovedFileIds(ids => [...ids, file.id]); }}><Trash2 size={14} /></button></div>)}</div>}
          <label className="form-label full completion-file-picker"><span>完成证明附件</span>
            <span className="proof-choose">选择图片或 PDF<Input type="file" aria-label="完成证明附件" multiple accept="image/jpeg,image/png,image/webp,application/pdf" onChange={event => setCompletionFiles(Array.from(event.target.files || []).slice(0, Math.max(0, 5 - completionExistingFiles.length)))} /></span>
            {completionFiles.length > 0 && <small>{completionFiles.map((file,i) => <span key={i}>{file.name}</span>)}</small>}
          </label>
        </fieldset>
        <div className="modal-foot">
          <button className="secondary-button" onClick={close} disabled={!!completingId}>取消</button>
          <Button variant="primary" onClick={saveCompletionEdit} disabled={!!completingId}>{completingId ? '处理中…' : proofCheck ? '核对完成记录' : '保存修改'}</Button>
        </div>
      </div>
    </>}</OrbitDialog>}

    {completedDetail && !detailSchedule && <OrbitDialog label="已完成事项详情" busy={!!reopeningId} onClose={() => setCompletedDetail(null)}>{close => <>
      <div className="complete-modal action-detail-modal">
        <button type="button" className="icon-button modal-close" onClick={close} disabled={!!reopeningId} aria-label="关闭详情"><X size={16} /></button>
        <div className="send-schedule-icon"><CheckCircle2 size={23} /></div>
        <h2>{completedDetail.title}</h2>
        <div className="action-detail-meta">
          <span>{completedDetail.itemType === 'recurring' ? '周期事务' : completedDetail.itemType === 'todo' ? '待办' : '日程'}</span>
          <span>计划时间：{formatDate(completedDetail.dueAt, completedDetail.allDay)}</span>
          {completedDetail.completedAt && <span>完成时间：{formatDate(completedDetail.completedAt)}</span>}
        </div>
        {completedDetail.nextAction && <p className="action-detail-note">{completedDetail.nextAction}</p>}
        {completedDetail.proof?.note && <p className="action-detail-note">备注：{completedDetail.proof.note}</p>}
        {completedDetail.proof?.amountCents != null && <p className="action-detail-note">金额：{(completedDetail.proof.amountCents / 100).toFixed(2)} {completedDetail.proof.currency}</p>}
        {completedDetail.proof?.billDate && <p className="action-detail-note">账单日：{completedDetail.proof.billDate}</p>}
        {completedDetail.proof?.attachments.length ? <div className="proof-files">{completedDetail.proof.attachments.map(file => <button key={file.id} onClick={() => openAttachment(file)}><Paperclip size={13} />{file.originalName}</button>)}</div> : null}
        {actionError && <p className="orbit-inline-error" role="alert">{actionError}</p>}<div className="modal-foot">
          <button type="button" className="secondary-button" onClick={close} disabled={!!reopeningId}>关闭</button>
          <button type="button" className="secondary-button" onClick={() => openCompletionEditor(completedDetail)} disabled={!completedDetail.completionId}><Edit3 size={14} /> 编辑完成记录</button>
          <button type="button" className="primary-button" onClick={() => reopenCompleted(completedDetail)} disabled={reopeningId === completedDetail.id}>{reopeningId === completedDetail.id ? '处理中…' : '设为未完成'}</button>
        </div>
      </div>
    </>}</OrbitDialog>}

    {detailSchedule && <ScheduleDetailModal
      schedule={detailSchedule}
      completionProof={completedDetail?.proof}
      onEditCompletion={completedDetail?.completionId ? () => openCompletionEditor(completedDetail) : undefined}
      onClose={() => { setDetailSchedule(null); setCompletedDetail(null); }}
      onDelete={deleteScheduleFromDetails}
      onToggle={toggleScheduleFromDetails}
      onEdit={schedule => { setDetailSchedule(null); setCompletedDetail(null); setEditingSchedule(schedule); }}
    />}

    {editingSchedule && <ScheduleFormModal
      defaultDate={new Date(editingSchedule.start_time)}
      editingSchedule={editingSchedule}
      onSave={saveScheduleEdit}
      onClose={() => setEditingSchedule(null)}
    />}
  </div>;
}
