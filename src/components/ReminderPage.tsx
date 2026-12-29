import { definiteRejection } from '../utils/writeRecovery';
import { ReminderCompletion } from '../features/reminders/ReminderCompletion';
import { OrbitDialog } from './OrbitDialog';
import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  CreditCard,
  Edit3,
  PauseCircle,
  PlayCircle,
  Plus,
  Repeat2,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { useVisibleMinute } from '../hooks/useVisibleMinute';
import { useAuth } from '../hooks/useAuth';
import { dateKeyDay } from '../utils/date-key';
import { cycleDay, editableTask, openPeriod } from '../features/reminders/reminderForm';
import { ReminderEditor } from '../features/reminders/ReminderEditor';
import { useReminderTasks } from '../features/reminders/useReminderTasks';
import type { CreditCardConfig, GenericReminderConfig, ReminderTask, ReminderTaskType, SimConfig } from '../reminder-types';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, ErrorState, IconButton, InlineNotice, SurfaceButton, useActionConfirmation } from '../ui';

function statusLabel(status: string | undefined, remaining: number | null): { label: string; tone: string } {
  if (status === 'completed') return { label: '已完成', tone: 'success' };
  if (status === 'expired' || (status === 'pending' && remaining !== null && remaining < 0)) return { label: '已逾期', tone: 'danger' };
  if (status === 'cancelled') return { label: '已停用', tone: 'muted' };
  return { label: '待处理', tone: 'info' };
}

function daysUntil(date: string | undefined, day: string): number | null {
  const start = dateKeyDay(day);
  const end = date && dateKeyDay(date);
  return start && end ? (end.getTime() - start.getTime()) / 86_400_000 : null;
}

function formatDue(date: string | null): string {
  return date ? date.replace(/-/g, '.') : '尚未生成';
}

export function ReminderPage({ inline }: { inline?: { taskId?: string; presentation?: 'card'; initialName?: string; onClose: () => void; onSaved: (name: string) => void } } = {}) {
  const confirmation = useActionConfirmation();
  const { user } = useAuth();
  const location = useLocation(), navigate = useNavigate();
  const standalone = !inline;
  const inlineTaskId = inline?.taskId;
  const { tasks, loading, loaded, api, request, readError, retryable, lastRead, needsRead, reconcile, load: loadTasks, refresh, linkedCycle } =
    useReminderTasks(standalone || !!inlineTaskId, standalone ? location.search : '');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [editor, setEditor] = useState<{ task: ReminderTask | null; type: ReminderTaskType } | null>(
    inline && !inline.taskId ? { task: null, type: 'generic' } : null);
  const actionBusy = useRef(false);
  const [pendingTask, setPendingTask] = useState<string | null>(null);
  const [completion, setCompletion] = useState<{ task: ReminderTask; day: string } | null>(null);
  const { now, sample } = useVisibleMinute((standalone && tasks.length > 0) || !!editor || !!completion);
  const openCompletion = (task: ReminderTask) => {
    setNotice(null);
    setCompletion({ task, day: cycleDay(task.timezone, sample()) });
  };

  const openCreate = (type: ReminderTaskType = 'credit_card') => {
    sample();
    setNotice(null);
    setEditor({ task: null, type });
  };
  const openEdit = (task: ReminderTask) => {
    if (!editableTask(task)) {
      setNotice({ type: 'error', message: '提醒设置不完整，请重新读取后再编辑。' });
      return;
    }
    sample();
    setNotice(null);
    setEditor({ task, type: task.type });
  };

  useEffect(() => {
    if (!standalone || location.state?.homeCreate !== 'reminder') return;
    openCreate('generic');
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [standalone, location.state, location.pathname, location.search, navigate]);

  const params = new URLSearchParams(location.search);
  const taskId = standalone ? params.get('edit') : inlineTaskId;
  useEffect(() => {
    if (!taskId || !loaded || loading || editor || readError) return;
    const task = tasks.find(item => item.id === taskId);
    if (task) openEdit(task);
    else setNotice({ type: 'error', message: '周期事项不存在或无权访问' });
    if (standalone) navigate(location.pathname, { replace: true });
  }, [standalone, taskId, editor, loading, loaded, readError, tasks, location.pathname, navigate]);

  const selected = standalone && params.get('task');
  const present = selected && tasks.some(t => t.id === selected);
  useEffect(() => {
    if (!present) return;
    const element = document.getElementById('reminder-task-' + selected);
    element?.scrollIntoView({ block: 'center' });
    element?.classList.add('setting-search-target');
    return () => element?.classList.remove('setting-search-target');
  }, [selected, present]);

  const changeStatus = async (task: ReminderTask, remove: boolean) => {
    if (actionBusy.current) return;
    actionBusy.current = true;
    setPendingTask(task.id);
    setNotice(null);
    try {
      const change = remove ? task.id : await api.save(task, { enabled: !task.enabled });
      if (remove) await api.remove(task);
      window.dispatchEvent(new Event('orbit:data-change'));
      setNotice({ type: 'success', message: remove ? '提醒任务已删除' : task.enabled ? '已暂停提醒' : '已启用提醒' });
      await refresh(change);
    } catch (error) {
      const rejected = definiteRejection(error);
      if (rejected && error.status !== 404 && error.status !== 409) {
        if (remove) throw error;
        setNotice({ type: 'error', message: error.message });
        return;
      }
      const rows = await reconcile();
      if (!rows) return;
      const found = rows.find(t => t.id === task.id);
      const state = !found ? '列表中已无此提醒。' : found.enabled ? '目前已启用。' : '目前已暂停。';
      setNotice({ type: 'error', message: (rejected ? error.message : '操作结果未确认。') + state });
    } finally { actionBusy.current = false; setPendingTask(null); }
  };

  const deleteTask = (task: ReminderTask) => {
    if (actionBusy.current) return;
    void confirmation.run({
      title: '删除周期事务及历史？', description: '确定删除“' + task.name + '”及其历史记录吗？',
      confirmLabel: '删除周期事务',
    }, () => changeStatus(task, true));
  };

  const editing = editor && <ReminderEditor now={now} api={api} load={loadTasks} task={editor.task}
    initialType={editor.type} initialName={inline?.initialName} inCard={inline?.presentation === 'card'}
    onClose={inline?.onClose ?? (() => setEditor(null))} onSaved={(saved, checked) => {
      if (inline) return inline.onSaved(saved.name);
      setEditor(null);
      setNotice({ type: 'success', message: checked ? '已核对提醒' : editor.task ? '提醒任务已更新' : '提醒任务已创建' });
      if (!checked) void refresh(saved);
    }} />;
  if (inline?.presentation === 'card') return editing;
  const retry = retryable && <Button disabled={loading} onClick={() => void loadTasks()}>{loading ? '正在读取…' : '重新读取'}</Button>;
  return (
    <div className="reminder-page">{confirmation.dialog}
      {!inline && <main className="reminder-content">
        <section className="reminder-hero"><h1>周期提醒</h1>{tasks.length > 0 && <Button className="reminder-create" variant="quiet" tone="brand" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => openCreate()}>新建提醒</Button>}</section>

        {notice && !completion && <div className={'notice ' + notice.type} role={notice.type === 'error' ? 'alert' : 'status'}>
          {notice.type === 'success' ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
          <span>{notice.message}</span><IconButton variant="quiet" onClick={() => setNotice(null)} label="关闭提示"><X size={15} /></IconButton>
        </div>}
        {readError && (loading || !retryable
          ? <InlineNotice tone={loading ? 'warning' : 'danger'} title={loading ? '正在重新读取…' : readError} />
          : <ErrorState title="暂时无法读取周期提醒"
            description={(needsRead ? '上次操作结果待核对。' : '') + readError + (lastRead ? ' 上次读取于 ' + lastRead.toLocaleString('zh-CN', { hour12: false }) + '，请核对最新内容。' : '')}
            onRetry={() => void loadTasks()} />)}

        {loaded && <section className="reminder-toolbar"><div><h2>我的提醒</h2></div></section>}

        {!loaded ? loading && <div className="empty-panel" role="status"><div className="loading-dot" /><span>正在加载提醒...</span></div> : tasks.length === 0 ? <div className="empty-panel"><div className="empty-icon"><BellRing size={23} /></div><h3>还没有周期提醒</h3><p>记录订阅、账单或定期事务，到期前及时提醒。</p><SurfaceButton className="primary-button" onClick={() => openCreate()}><Plus size={17} /> 新建第一条提醒</SurfaceButton></div> : (
          <section className="task-grid" aria-busy={loading}>{tasks.map(task => {
            const cycle = task.currentCycle;
            const day = cycleDay(task.timezone, now);
            const remaining = daysUntil(cycle?.dueDate, day);
            const status = statusLabel(cycle?.status, remaining);
            const cardConfig = task.config as CreditCardConfig;
            const simConfig = task.config as SimConfig;
            const genericConfig = task.config as GenericReminderConfig;
            return <article id={'reminder-task-'+task.id} className={!task.enabled ? 'task-card disabled' : 'task-card'} key={task.id}>
              {linkedCycle?.taskId===task.id&&<div className="settings-status" role="status">已定位周期：{linkedCycle.periodStart} — {linkedCycle.dueDate} · {statusLabel(linkedCycle.status, daysUntil(linkedCycle.dueDate, day)).label}{linkedCycle.completedAt&&' · 完成 '+linkedCycle.completedAt.slice(0,10)}</div>}<div className="task-card-head"><div className={'task-type-icon ' + (task.type === 'credit_card' ? 'card' : task.type === 'sim' ? 'sim' : 'generic')}>{task.type === 'credit_card' ? <CreditCard size={20} /> : task.type === 'sim' ? <Smartphone size={20} /> : <Repeat2 size={20} />}</div><div className="task-title-wrap"><h3>{task.name}</h3></div><span className={'status-badge ' + status.tone}>{status.label}</span></div>
              <div className="task-due-block"><span>{task.type === 'credit_card' ? '本期还款日' : task.type === 'sim' ? '本次保号截止' : '本周期到期日'}</span><strong>{formatDue(cycle?.dueDate || null)}</strong><em>{remaining === null ? '—' : remaining < 0 ? '已逾期 ' + Math.abs(remaining) + ' 天' : remaining === 0 ? '今天到期' : '还有 ' + remaining + ' 天'}</em></div>
              <div className="task-details">{task.type === 'credit_card' ? <><span>账单日每月 {cardConfig.statementDay} 日</span><span>{cardConfig.paymentMonthOffset === 1 ? '次月' : '当月'} {cardConfig.paymentDay} 日还款</span><span>提前提醒：{(cardConfig.reminderOffsets || [15, 7, 1, 0]).map(value => value + ' 天').join(' · ')}</span></> : task.type === 'sim' ? <><span>{simConfig.provider || '未填写运营商'} · {simConfig.numberMasked || '未填写号码'}</span><span>每 {simConfig.intervalDays} 天检查一次</span><span>提前提醒：{(simConfig.reminderOffsets || [30, 15, 7, 1, 0]).map(value => value + ' 天').join(' · ')}</span></> : <><span>{genericConfig.actionGuide}</span><span>{(genericConfig.reminderOffsets || []).map(value => '提前 ' + value + ' 天').join(' · ')}</span></>}</div>
              <div className="task-card-foot">
                <div className="task-reminder-meta">
                  <span className="next-reminder">{task.enabled && task.nextReminderDate ? '下一提醒 ' + formatDue(task.nextReminderDate) : task.enabled ? '暂无待发送提醒' : '已暂停提醒'}</span>
                  <small className="last-reminder">{task.lastReminderDate ? '上次提醒 ' + formatDue(task.lastReminderDate) : '上次提醒：尚未发送'}</small>
                </div>
                <div className="card-actions">
                  {task.enabled && cycle?.id && openPeriod(task) &&
                    <SurfaceButton className="complete-button" disabled={!!pendingTask || needsRead} onClick={() => openCompletion(task)}>
                      <CheckCircle2 size={15} /> 标记完成
                    </SurfaceButton>}
                  <IconButton variant="quiet" disabled={!!pendingTask || needsRead} onClick={() => openEdit(task)} label="编辑周期提醒"><Edit3 size={15} /></IconButton>
                  <IconButton variant="quiet" disabled={!!pendingTask || needsRead} onClick={() => changeStatus(task, false)} label={task.enabled ? '暂停周期提醒' : '启用周期提醒'}>
                    {task.enabled ? <PauseCircle size={15} /> : <PlayCircle size={15} />}
                  </IconButton>
                  <IconButton variant="quiet" disabled={!!pendingTask || needsRead} className="danger-button" onClick={() => deleteTask(task)} label="删除周期提醒"><Trash2 size={15} /></IconButton>
                </div>
              </div>
            </article>;
          })}</section>
        )}
      </main>}

      {inlineTaskId && !editor && <OrbitDialog label="周期提醒" onClose={inline!.onClose}>{close =>
        <div className="reminder-modal">
          <p role={loading ? 'status' : 'alert'}>{loading ? '正在读取周期提醒…' : readError || notice?.message || '周期事项不存在或无权访问'}</p>
          {retry}<Button onClick={close}>关闭</Button>
        </div>}
      </OrbitDialog>}
      {editing}

      {completion && <ReminderCompletion task={completion.task} today={cycleDay(completion.task.timezone, now)} initialDay={completion.day}
        owner={user?.id ?? ''} request={request}
        onClose={refresh => { setCompletion(null); if (refresh) void loadTasks(); }}
        onDone={message => { setCompletion(null); setNotice({ type: 'success', message }); void loadTasks(); }} />}
    </div>
  );
}
