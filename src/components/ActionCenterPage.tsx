import { useActionSchedule } from '../features/actions/useActionSchedule';
import { changeAction, type ActionChange } from '../services/action-mutations';
import { setScheduleCompleted } from '../services/schedules';
import { uncertainWrite } from '../utils/writeRecovery';
import { CompletionEditor } from '../features/actions/CompletionEditor';
import { actionPlan, actionTime, type ActionCalendar } from '../features/actions/actionDates';
import { useActionCenter } from '../features/actions/useActionCenter';
import type { ActionItem } from '../types/action-center';
import { downloadProof } from '../services/completion-proof';
import { usePageRequest } from '../hooks/usePageRequest';
import { monitoredFetch } from '../utils/browser-performance';
import { requestError } from '../utils/request-error';
import { OrbitDialog } from './OrbitDialog';
import { ArrowUpRight, CalendarClock, CheckCircle2, ChevronDown, Edit3, MoreVertical, Paperclip, RefreshCw, Trash2, X } from 'lucide-react';
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { ActionRow, Button, ErrorState, IconButton, InlineNotice, LoadingState, Menu, Select, SurfaceButton, useActionConfirmation } from '../ui';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { ScheduleDetailModal } from './calendar/ScheduleDetailModal';
import { ScheduleEditModal } from './calendar/ScheduleEditModal';
import { UnscheduledTodoDrawer } from './UnscheduledTodoDrawer';

function itemKind(item: ActionItem) {
  if (item.isUnscheduled) return '挂起待办';
  return item.itemType === 'recurring' ? '周期事务' : item.itemType === 'todo' ? '待办' : '日程';
}

function TaskDescription({ item, calendar }: { item: ActionItem; calendar: ActionCalendar }) {
  const priority = { high: '高', medium: '中', low: '低' }[item.priority];
  const plan = actionPlan(item, calendar);
  return <>
    <span aria-label={priority + '优先级'}><span className={'priority-dot ' + item.priority} aria-hidden="true" />{priority}</span>
    {' · ' + itemKind(item)}
    {plan && <span className="action-plan"> · {plan}</span>}
    {item.nextAction && (item.sourceType === 'schedule'
      ? <span className="action-guidance">{item.nextAction}</span> : ' · ' + item.nextAction)}
  </>;
}

function CompletedDates({ item, calendar, detail }: { item: ActionItem; calendar: ActionCalendar; detail?: boolean }) {
  const plan = actionPlan(item, calendar);
  return <>
    <span>{itemKind(item)}</span>
    {plan && <span className="action-plan">{detail && '计划时间：'}{plan}</span>}
    {item.completedAt && <span>{detail ? '完成时间：' : '完成于 '}{actionTime(item.completedAt, calendar)}</span>}
  </>;
}

type ActionMenuAction = 'edit' | Exclude<ActionChange, 'complete' | 'reopen'>;

function ActionItemMenu({ item, open, menuId, disabled, onToggle, onAction }: {
  menuId: string;
  disabled: boolean;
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

  return <Menu label={`${item.title} 的更多设置`} open={open}
    onOpenChange={next => { if (!disabled && next !== open) onToggle(); }}
    trigger={<IconButton data-confirm-anchor={menuId} label={`打开 ${item.title} 的更多操作`} variant="quiet" disabled={disabled}>
      <MoreVertical size={19} aria-hidden="true" />
    </IconButton>}
    items={entries.map(entry => ({ id: entry.action, label: entry.label, danger: entry.danger, disabled,
      icon: entry.icon ? <entry.icon size={16} /> : undefined, onSelect: () => onAction(entry.action) }))} />;
}

interface ActionListControls {
  calendar: ActionCalendar;
  onComplete: (item: ActionItem) => void;
  onEdit: (item: ActionItem) => void;
  onMenuAction: (item: ActionItem, action: ActionMenuAction, menuId: string) => void;
  blocked: boolean;
  openMenuId: string | null;
  setOpenMenuId: (id: string | null) => void;
  completingId: string | null;
}

function TaskRow({ item, menuId, calendar, onComplete, onEdit, onMenuAction, openMenuId,
  setOpenMenuId, completingId, blocked }: ActionListControls & { item: ActionItem; menuId: string }) {
  const description = useId();
  const completing = completingId === item.id;
  const open = openMenuId === menuId;
  const suspended = item.isUnscheduled;
  const details = <TaskDescription item={item} calendar={calendar} />;
  return <article className={'action-row action-row--task' + (suspended ? ' suspended-todo-row' : '')}>
    <div className={suspended ? 'suspended-todo-actions' : 'action-row-actions'}>
      <IconButton variant="quiet" label={`${completing ? '正在完成' : '完成'}：${item.title}`}
        title={completing ? '完成中' : '完成'} onClick={() => onComplete(item)} disabled={blocked}>
        {completing ? <RefreshCw size={17} className="spin" aria-hidden="true" /> : <CheckCircle2 size={17} aria-hidden="true" />}
      </IconButton>
    </div>
    {item.sourceType === 'schedule'
      ? <ActionRow compact className="action-row-main" aria-label={`编辑${suspended ? '待办' : '日程'}：${item.title}`}
          title={item.title} disabled={blocked} onClick={() => onEdit(item)}
          aria-describedby={description} description={<span id={description}>{details}</span>} />
      : <div className="action-row-label"><strong>{item.title}</strong><span>{details}</span></div>}
    <ActionItemMenu item={item} open={open} menuId={menuId} disabled={blocked}
      onToggle={() => setOpenMenuId(open ? null : menuId)}
      onAction={action => { setOpenMenuId(null); onMenuAction(item, action, menuId); }} />
  </article>;
}

function ActionList({
  title, hint, items, tone, menuScope, headerControl, feedback, ...controls
}: ActionListControls & {
  title: string;
  hint?: string;
  items: ActionItem[];
  tone: 'normal' | 'warning' | 'danger';
  menuScope: string;
  headerControl?: ReactNode;
  feedback?: ReactNode;
}) {
  return <section className={'action-section ' + tone}>
    <div className="action-section-head"><div><h2>{title}</h2>{items.length > 0 && hint && <span>{hint}</span>}</div><div className="action-section-head-tools">{headerControl}<strong>{items.length}</strong></div></div>
    {feedback}
    {items.length > 0 && <div className="action-list">
      {items.map(item => <TaskRow key={item.id} item={item} menuId={menuScope + ':' + item.id} {...controls} />)}
    </div>}
  </section>;
}

function SuspendedTodoSection({
  items, onViewAll, ...controls
}: ActionListControls & { items: ActionItem[]; onViewAll: () => void }) {
  return <section id="suspended-todos" className="action-section suspended-todo-section">
    <div className="suspended-todo-head">
      <div className="suspended-todo-title">
        <div className="suspended-todo-icon"><CalendarClock size={19} /></div>
        <div><div className="suspended-todo-title-row"><h2>挂起待办</h2><IconButton label="查看全部挂起待办" variant="quiet" disabled={controls.blocked} onClick={onViewAll}><ArrowUpRight size={18} aria-hidden="true" /></IconButton></div>{items.length > 0 && <span>没有具体执行日期，完成前会一直保留在这里</span>}</div>
      </div>
      <strong>{items.length}</strong>
    </div>
    {items.length > 0 && <div className="action-list">
      {items.map(item => <TaskRow key={item.id} item={item} menuId={'suspended:' + item.id} {...controls} />)}
    </div>}
  </section>;
}

function CompletedRow({ item, calendar, blocked, reopening, onDetails, onReopen, onAttachment }: {
  item: ActionItem;
  calendar: ActionCalendar;
  blocked: boolean;
  reopening: boolean;
  onDetails: () => void;
  onReopen: (keyboard: boolean) => void;
  onAttachment: (attachment: { id: string; originalName: string }) => void;
}) {
  const description = useId();
  const title = useId();
  return <article className="action-row completed">
    <CheckCircle2 size={16} aria-hidden="true" />
    <div className="action-row-main">
      <SurfaceButton className="completed-row-summary" onClick={onDetails} disabled={blocked}
        aria-label={`查看已完成事项：${item.title}`} aria-describedby={description}>
        <span className="action-row-title" id={title}>{item.title}</span>
        <span className="action-row-meta" id={description}>
          <CompletedDates item={item} calendar={calendar} />
          {item.nextAction && <span>{item.nextAction}</span>}
          {item.proof?.note && <span>备注：{item.proof.note}</span>}
          {item.proof?.amountCents != null && <span>金额：{(item.proof.amountCents / 100).toFixed(2)} {item.proof.currency}</span>}
          {item.proof?.billDate && <span>账单日：{item.proof.billDate}</span>}
        </span>
      </SurfaceButton>
      {item.proof?.attachments.length ? <div className="proof-files">{item.proof.attachments.map(file =>
        <SurfaceButton key={file.id} onClick={() => onAttachment(file)}>
          <Paperclip size={13} aria-hidden="true" />{file.originalName}
        </SurfaceButton>)}</div> : null}
    </div>
    <div className="completed-row-actions">
      <Button disabled={blocked} onClick={onDetails} aria-describedby={title}>详情</Button>
      <Button onClick={event => onReopen(event.detail === 0)} aria-describedby={title}
        disabled={blocked || (!item.completionId && item.sourceType !== 'schedule')}>
        {reopening ? '处理中…' : '设为未完成'}
      </Button>
    </div>
  </article>;
}

export function ActionCenterPage() {
  const { user } = useAuth();
  return <DailyActions key={user?.id} />;
}

function DailyActions() {
  const confirmation = useActionConfirmation();
  const { user } = useAuth();
  const request = usePageRequest(monitoredFetch);
  const navigate = useNavigate();
  const { data, days, setDays, loading, error: readError, load: loadActions, lastRead, invalidated, invalidate } = useActionCenter(request);
  const [actionError, setActionError] = useState('');
  const selection = useActionSchedule(request);
  const detailSchedule = selection.detail?.entry?.schedule;
  const completedDetail = selection.detail?.item;
  const [writing, setWriting] = useState<{ id: string; action: ActionChange }>();
  const writingNow = useRef(false);
  const completingId = writing?.action === 'complete' ? writing.id : null;
  const reopeningId = writing?.action === 'reopen' ? writing.id : null;
  const blocked = !!writing || !!invalidated;
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const completedId = useId();
  const [showUnscheduled, setShowUnscheduled] = useState(false);
  const [completionEditTarget, setCompletionEditTarget] = useState<ActionItem | null>(null);
  const notice = useRef<HTMLDivElement>(null);
  const problem = selection.state?.phase === 'error' ? selection.state : null;
  useLayoutEffect(() => {
    if (!problem && !actionError && !invalidated?.message) return;
    notice.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [problem, actionError, invalidated]);

  const openScheduleEditor = (item: ActionItem) => {
    setActionError('');
    void selection.open(item, 'edit');
  };
  const openCompletedDetails = (item: ActionItem) => {
    setActionError('');
    void selection.open(item, 'detail');
  };
  const openCompletionEditor = (item: ActionItem) => {
    if (!item.completionId || !item.proof) return setActionError('当前事项没有可编辑的完成记录。');
    selection.close();
    setActionError('');
    setCompletionEditTarget(item);
  };

  // Keep both projections of an upcoming task locked until a later read.
  // A confirmed dialog owns its own rejection. An unknown result must leave
  // the dialog and offer a read instead of a second confirmation.
  const update = async (item: ActionItem, action: ActionChange, confirmed = false) => {
    if (writingNow.current || blocked) return false;
    writingNow.current = true;
    setWriting({ id: item.id, action });
    if (!selection.detail) selection.close();
    setActionError('');
    try {
      await changeAction(request, user?.id ?? '', item, action);
      selection.close();
      invalidate();
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (cause) {
      if (uncertainWrite(cause)) {
        selection.close();
        invalidate(`“${item.title}”的处理结果尚未确认，请核对最新状态。`);
      } else if (confirmed) {
        throw cause;
      } else {
        setActionError(requestError(cause, '操作失败'));
        return false;
      }
    } finally {
      setWriting(undefined);
      writingNow.current = false;
    }
  };

  const handleMenuAction = (item: ActionItem, action: ActionMenuAction, menuId: string) => {
    if (action === 'edit') {
      if (item.sourceType === 'schedule') openScheduleEditor(item);
      else navigate('/reminders?edit=' + encodeURIComponent(item.sourceId));
      return;
    }
    selection.close();
    if (action === 'defer-one-day') { void update(item, action); return; }
    const deleting = action === 'delete';
    const warning = item.sourceType === 'schedule' ? '删除后无法从行动中心恢复。' : '周期事务及历史记录将被删除，无法撤销。';
    void confirmation.run({
      title: deleting ? '删除事项？' : '转为无固定期限待办？',
      description: deleting ? `确定删除“${item.title}”吗？${warning}` : `将“${item.title}”转为无固定期限待办？原日期会被清除。`,
      confirmLabel: deleting ? '删除事项' : '确认转换', kind: item.sourceType === 'schedule' ? 'popover' : 'dialog',
      anchor: document.querySelector<HTMLElement>(`[data-confirm-anchor="${CSS.escape(menuId)}"]`),
    }, () => update(item, action, true));
  };

  const toggleScheduleFromDetails = async (id: string) => {
    if (!completedDetail || !detailSchedule || detailSchedule.id !== id) return false;
    if (detailSchedule.is_completed) return update(completedDetail, 'reopen', true);
    try {
      await setScheduleCompleted(request, id, true);
      invalidate();
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch (cause) {
      if (!uncertainWrite(cause)) throw cause;
      invalidate(`“${detailSchedule.title}”的处理结果尚未确认，请核对最新状态。`);
    }
    selection.close();
  };

  const openAttachment = async (attachment: { id: string; originalName: string }) => {
    try { await downloadProof(request, attachment); }
    catch { setActionError('附件读取失败，请重试。'); }
  };

  const empty = data && [data.unscheduled, data.today, data.tomorrow, data.upcoming, data.overdue, data.completedToday]
    .every(group => group.length === 0);
  const stale = data && lastRead
    ? `上次更新于 ${lastRead.toLocaleString('zh-CN', { hour12: false })}，即将到期仍显示未来 ${data.upcomingDays} 天。` : '';

  const changingRange = data && data.upcomingDays !== days;
  const filterId = useId();
  const status = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (loading || !readError) return;
    if (invalidated) {
      // All visible actions are waiting for a fresh list, even at the very bottom.
      status.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      return;
    }
    if (!changingRange) return;
    const filter = document.getElementById(filterId)?.getBoundingClientRect();
    const page = status.current?.closest('.action-center-page')?.getBoundingClientRect();
    // Keep the retry button above the bottom bar unless the reader has moved on.
    if (filter && page && filter.bottom > page.top && filter.top < page.bottom) {
      status.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }, [changingRange, loading, readError, filterId, invalidated]);
  const feedback = (loading || readError) && <div className="action-feedback" ref={status}>
    {loading ? <LoadingState label={data ? '正在更新今日事项…' + stale : '正在整理今天的行动…'} />
      : <ErrorState title={invalidated && !invalidated.message ? '操作已完成，今日事项未更新'
          : data ? '今日事项未更新' : '暂时无法读取今日事项'}
        description={readError + (stale && (/[。！？.!?]$/.test(readError) ? ' ' : '。') + stale)} onRetry={() => {
          if (changingRange) document.getElementById(filterId)?.focus({ preventScroll: true });
          void loadActions();
        }} />}
  </div>;
  const calendar: ActionCalendar = { date: data?.date, timezone: data?.timezone };
  const controls: ActionListControls = {
    calendar,
    blocked, onComplete: item => void update(item, 'complete'), onEdit: openScheduleEditor, onMenuAction: handleMenuAction,
    openMenuId, completingId, setOpenMenuId: id => {
      if (id) selection.close();
      setOpenMenuId(id);
    },
  };

  return <div className="action-center-page">{confirmation.dialog}
    <header className="action-center-header">
      <div><div className="eyebrow">TODAY COMMAND CENTER</div><h1>今日行动中心</h1></div>

    </header>

    {selection.state?.phase === 'reading' && <div className="action-feedback">
      <LoadingState label={`正在读取“${selection.state.item.title}”…`} />
      <Button variant="link" onClick={selection.close}>取消读取</Button>
    </div>}
    {problem && <div className="action-feedback" ref={notice}>
      <ErrorState title={`无法打开日程“${problem.item.title}”`} description={problem.message}
        onRetry={() => void selection.open(problem.item, problem.mode)} />
    </div>}
    {invalidated?.message && <div className="action-feedback" ref={notice}>
      <InlineNotice tone="warning" title={invalidated.message} />
      {!readError && <Button disabled={loading} onClick={() => void loadActions()}>核对今日事项</Button>}
    </div>}
    {actionError && !completedDetail && !completionEditTarget && <div className="action-feedback" ref={notice}>
      <InlineNotice tone="danger" title={actionError} />
      {!readError && <Button variant="link" disabled={loading} onClick={() => {
        setActionError('');
        void loadActions();
      }}>重新读取</Button>}
    </div>}
    {showUnscheduled && <UnscheduledTodoDrawer onClose={() => setShowUnscheduled(false)} />}

    {!changingRange && feedback}
    {data && <div className="action-agenda" aria-busy={loading}>
      <SuspendedTodoSection items={data.unscheduled} onViewAll={() => { selection.close(); setShowUnscheduled(true); }} {...controls} />
      <ActionList title="今天" items={data.today} tone="normal" menuScope="today" {...controls} />
      <ActionList title="明天" items={data.tomorrow} tone="normal" menuScope="tomorrow" {...controls} />
      <ActionList title="即将到期" items={data.upcoming} tone="warning" menuScope="upcoming" {...controls}
        feedback={changingRange && feedback}
        headerControl={<Select id={filterId} variant="inline" label="即将到期筛选范围" value={String(days)}
          options={[3, 7, 14].map(days => ({ value: String(days), label: `未来 ${days} 天` }))}
          onValueChange={value => { if (value) setDays(Number(value)); }} />} />
      <ActionList title="已经逾期" hint="逾期周期仍可手动完成，不会消失"
        items={data.overdue} tone="danger" menuScope="overdue" {...controls} />
      <section className="completed-section">
        <SurfaceButton id={completedId} aria-expanded={showCompleted} onClick={() => { selection.close(); setShowCompleted(value => !value); }}>
          <CheckCircle2 size={17} /> 今天已完成 {data.completedToday.length} 项 <ChevronDown size={15} className={showCompleted ? 'rotated' : ''} />
        </SurfaceButton>
        {showCompleted && <div className="action-list">
          {data.completedToday.map(item => <CompletedRow key={item.id} item={item} calendar={calendar}
            blocked={blocked} reopening={reopeningId === item.id} onDetails={() => openCompletedDetails(item)}
            onReopen={keyboard => {
              // This control is about to be disabled and the row can disappear.
              if (keyboard) document.getElementById(completedId)?.focus();
              void update(item, 'reopen');
            }} onAttachment={openAttachment} />)}
        </div>}
      </section>
      {empty && <p role="status" className="action-agenda-empty">暂无待处理或已完成的事项。</p>}
    </div>}

    {completionEditTarget?.proof && completionEditTarget.completionId && <CompletionEditor
      title={completionEditTarget.title} initial={completionEditTarget.proof} request={request}
      target={{ owner: user?.id ?? '', sourceType: completionEditTarget.sourceType, sourceId: completionEditTarget.sourceId,
        instanceId: completionEditTarget.instanceId, completionId: completionEditTarget.completionId }}
      onClose={refresh => { setCompletionEditTarget(null); if (refresh) void loadActions(); }} />}

    {completedDetail && !detailSchedule && <OrbitDialog label="已完成事项详情" busy={!!reopeningId} onClose={selection.close}>{close => <>
      <div className="complete-modal action-detail-modal">
        <IconButton className="modal-close" variant="quiet" label="关闭详情" onClick={close} disabled={!!reopeningId}><X size={16} /></IconButton>
        <div className="send-schedule-icon"><CheckCircle2 size={23} /></div>
        <h2>{completedDetail.title}</h2>
        <div className="action-detail-meta">
          <CompletedDates item={completedDetail} calendar={calendar} detail />
        </div>
        {completedDetail.nextAction && <p className="action-detail-note">{completedDetail.nextAction}</p>}
        {completedDetail.proof?.note && <p className="action-detail-note">备注：{completedDetail.proof.note}</p>}
        {completedDetail.proof?.amountCents != null && <p className="action-detail-note">金额：{(completedDetail.proof.amountCents / 100).toFixed(2)} {completedDetail.proof.currency}</p>}
        {completedDetail.proof?.billDate && <p className="action-detail-note">账单日：{completedDetail.proof.billDate}</p>}
        {completedDetail.proof?.attachments.length ? <div className="proof-files">{completedDetail.proof.attachments.map(file => <SurfaceButton key={file.id} onClick={() => openAttachment(file)}><Paperclip size={13} />{file.originalName}</SurfaceButton>)}</div> : null}
        {actionError && <p className="orbit-inline-error" role="alert">{actionError}</p>}<div className="modal-foot">
          <Button onClick={close} disabled={!!reopeningId}>关闭</Button>
          <Button onClick={() => openCompletionEditor(completedDetail)} disabled={blocked || !completedDetail.completionId || !completedDetail.proof}
            leadingIcon={<Edit3 size={14} />}>编辑完成记录</Button>
          <Button variant="primary" onClick={() => void update(completedDetail, 'reopen')} disabled={blocked || !completedDetail.completionId}>
            {reopeningId === completedDetail.id ? '处理中…' : '设为未完成'}
          </Button>
        </div>
      </div>
    </>}</OrbitDialog>}

    {detailSchedule && completedDetail && <ScheduleDetailModal
      schedule={detailSchedule}
      timeLabel={!detailSchedule.is_unscheduled ? actionPlan({
        ...completedDetail, itemType: detailSchedule.type, isUnscheduled: false,
        allDay: detailSchedule.all_day, dueAt: detailSchedule.start_time,
        endAt: detailSchedule.type === 'event' ? detailSchedule.end_time : null,
      }, calendar) : undefined}
      completionProof={detailSchedule.is_completed ? completedDetail.proof : undefined}
      onEditCompletion={detailSchedule.is_completed && completedDetail.completionId && completedDetail.proof ? () => openCompletionEditor(completedDetail) : undefined}
      closeAfterAction={false}
      onClose={selection.close}
      onDelete={() => update(completedDetail, 'delete', true)}
      onToggle={toggleScheduleFromDetails}
      onEdit={selection.editDetail}
    />}

    {selection.editing && <ScheduleEditModal key={selection.editing.schedule.id}
      entry={selection.editing} request={request} accountTimezone={calendar.timezone}
      onSaved={() => {
        selection.close();
        invalidate();
        window.dispatchEvent(new Event('orbit:data-change'));
      }}
      onClose={refresh => { selection.close(); if (refresh) void loadActions(); }}
    />}
  </div>;
}
