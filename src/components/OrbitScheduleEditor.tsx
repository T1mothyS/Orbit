import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { CalendarDays, Check, MapPin, Pencil, Trash2, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { JsonRequestError } from '../services/json-client';
import { deleteSchedule, readCycleDate, readSchedule, readScheduleForComparison, saveCycleDate, setScheduleCompleted } from '../services/schedules';
import { uncertainWrite } from '../utils/writeRecovery';
import { Button, ButtonLink, ConfirmDialog, DatePicker, Dialog, IconButton, ReadFailure, Tooltip, isCalendarDate } from '../ui';
import { getScheduleCategory } from '../utils/scheduleCategories';
import { requestError } from '../utils/request-error';
import { scheduleDisplayDate, scheduleRangeText } from '../utils/schedule-time';
import { ScheduleCompletionButton } from './calendar/ScheduleCompletionButton';
import { ScheduleEditModal } from './calendar/ScheduleEditModal';
import { OrbitReminderSettings } from './OrbitReminderSettings';
import { OrbitDialog } from './OrbitDialog';

export function OrbitScheduleEditor({ id, startEditing = false, onClose, onSaved, returnFocus }: {
  id: string;
  startEditing?: boolean;
  onClose: () => void;
  onSaved?: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const request = usePageRequest();
  const navigate = useNavigate();
  const linked = id.startsWith('reminder-cycle:');
  // This editor is keyed by item. The first display may use legacy defaults,
  // but comparisons and retries must never drop a version already observed.
  const required = useRef({ version: false, reminders: false });
  const read = useCallback(async (signal: AbortSignal) => {
    if (linked) return readCycleDate(request, id, signal);
    const get = required.current.reminders ? readScheduleForComparison : readSchedule;
    const current = await get(request, id, signal);
    signal.throwIfAborted();
    if (required.current.version && !current.expectedState) throw new Error('缺少日程版本，请稍后重试。');
    if (current.expectedState) required.current.version = true;
    return current;
  }, [request, id, linked]);
  const { data: entry, error: loadError, loading, load, lastRead } = useSnapshotRead(read);
  const [editing, setEditing] = useState(startEditing);
  const [deleting, setDeleting] = useState(false);
  const [draftDate, setDate] = useState<string>();
  const deleteButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const savingRef = useRef(false);

  // The native editor can replace the detail dialog and remount after a
  // comparison. Its own opener is then gone. Keep the original card.
  useEffect(() => {
    const trigger = returnFocus?.current;
    return () => {
      if (trigger?.isConnected && document.activeElement === document.body) trigger.focus({ preventScroll: true });
    };
  }, [returnFocus]);

  function notify() {
    window.dispatchEvent(new Event('orbit:data-change'));
    onSaved?.();
  }
  function refresh() {
    notify();
    onClose();
  }

  async function planDate(date: string | null) {
    if (!entry || entry.schedule.is_completed || !linked || blocked || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    setVerifying(false);
    try {
      await saveCycleDate(request, entry, date);
      refresh();
    } catch (cause) {
      const conflict = cause instanceof JsonRequestError && cause.status === 409;
      if (conflict || uncertainWrite(cause)) {
        setVerifying(true);
        setError(conflict ? '事项已变化，未保存本次修改。' : '未能确认保存结果，请核对。');
        notify();
        await load();
      } else setError(requestError(cause, '安排日期未保存，请核对后重试。'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const [reminderSaving, setReminderSaving] = useState(false);
  const blocked = saving || reminderSaving || loading || !!loadError;
  async function act(goal: boolean | 'delete') {
    if (!entry || linked || blocked || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setVerifying(false);
    setError('');
    try {
      if (goal === 'delete') await deleteSchedule(request, id);
      else await setScheduleCompleted(request, id, goal);
      refresh();
    } catch (cause) {
      if (uncertainWrite(cause)) {
        // The old prompt may name an item that is gone or has changed.
        setDeleting(false);
        setVerifying(true);
        notify();
        await load();
      } else setError(requestError(cause, '操作未完成，请核对后重试。'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  if (!entry) return <Dialog key="loading" open title="打开事项" onOpenChange={open => { if (!open) onClose(); }} returnFocus={returnFocus}>
    {loadError ? <ReadFailure message={loadError} onRetry={() => void load()} /> : <p role="status">正在加载…</p>}
  </Dialog>;

  const { schedule } = entry;
  const initialDate = schedule.start_time.slice(0, 10);
  const date = draftDate ?? initialDate;
  const stale = loadError && lastRead ? `上次读取于 ${lastRead.toLocaleString('zh-CN', { hour12: false })}。` : '';
  const planError = error + (schedule.is_completed ? '本期已完成，不能调整安排日期。' : '');
  if (linked) return <OrbitDialog label="本周期安排日期" busy={saving} error={loading ? undefined : loadError || planError} onClose={onClose}
    discardMessage="放弃修改后，尚未保存的内容将丢失。是否继续？" canClose={() => date === initialDate}>
    {(close, canLeave) => <section className="orbit-modal orbit-cycle-plan">
      <IconButton label="关闭" variant="quiet" className="orbit-modal-close" onClick={close} disabled={saving}><X size={19} aria-hidden="true" /></IconButton>
      <h3>{schedule.title}</h3>
      {loading ? <p role="status">正在核对本周期安排…</p>
        : loadError ? <ReadFailure message={error + loadError + stale} onRetry={() => void load()} />
        : planError && <p className="orbit-inline-error" role="alert">
          {planError}{verifying && <><br />当前安排为 <time dateTime={initialDate}>{initialDate}</time>。</>}
        </p>}
      <p className="orbit-cycle-description">{schedule.description}</p>
      <fieldset className="orbit-form-fields" disabled={blocked || schedule.is_completed}>
        <div className="form-label"><span>本周期安排日期</span><DatePicker label="本周期安排日期" value={date} required onChange={setDate} onDraftChange={setDate} /></div>
        <p>只调整本周期的安排日期。</p>
        <div className="orbit-cycle-actions">
          <Button variant="primary" disabled={!isCalendarDate(date)} loading={saving}
            onClick={event => { if (event.detail <= 1) void planDate(date); }}>保存安排日期</Button>
          <Button onClick={event => { if (event.detail <= 1) void planDate(null); }}>恢复按到期日安排</Button>
        </div>
        <OrbitReminderSettings entry={entry} request={request} blocked onBusy={setReminderSaving} refresh={load} />
      </fieldset>
      <ButtonLink to="/reminders" variant="link" aria-disabled={saving || undefined} onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        if (!canLeave(() => navigate('/reminders'))) event.preventDefault();
      }}>编辑周期规则或登记完成</ButtonLink>
    </section>}
  </OrbitDialog>;

  if (editing) return <ScheduleEditModal entry={entry} method="PATCH" request={request}
    onSaved={refresh} onClose={reason => reason ? refresh() : onClose()} />;

  const category = getScheduleCategory(schedule.category);
  const busy = saving || reminderSaving;
  const when = schedule.is_unscheduled ? '无固定日期' :
    `${scheduleDisplayDate(schedule).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })} · ${schedule.all_day ? '全天' : scheduleRangeText(schedule.start_time, schedule.end_time)}`;

  return <Dialog open title={schedule.title} busy={busy} returnFocus={returnFocus} onOpenChange={open => { if (!open) onClose(); }}
    headerActions={<div className="orbit-chat-detail-actions" role="group" aria-label="日程操作">
      <Tooltip content="删除"><IconButton ref={deleteButton} label="删除" variant="quiet" disabled={blocked} onClick={() => { setError(''); setDeleting(true); }}>
        <Trash2 className="orbit-chat-detail-delete" size={19} aria-hidden="true" />
      </IconButton></Tooltip>
      <ScheduleCompletionButton completed={schedule.is_completed} disabled={blocked} onChange={completed => void act(completed)} />
      <Tooltip content="编辑"><IconButton label="编辑" variant="quiet" disabled={blocked} onClick={() => setEditing(true)}><Pencil size={19} aria-hidden="true" /></IconButton></Tooltip>
    </div>}>
    <div className="orbit-chat-detail">
      <div className="orbit-chat-detail-meta">
        <span><CalendarDays size={17} aria-hidden="true" />{when}</span>
        <span className="orbit-chat-detail-category" style={{ '--schedule-category': category.color } as CSSProperties}>{category.name}</span>
        {schedule.is_completed && <span className="orbit-chat-detail-done"><Check size={15} aria-hidden="true" />已完成</span>}
      </div>
      {schedule.location && <p className="orbit-chat-detail-place"><MapPin size={17} aria-hidden="true" />{schedule.location}</p>}
      {schedule.notes && <p className="orbit-chat-detail-note">{schedule.notes}</p>}
      {schedule.description && <p className="orbit-chat-detail-note">{schedule.description}</p>}
      {verifying && (loading ? <p role="status">正在核对最新日程…</p>
        : loadError ? <ReadFailure message={'暂时无法核对操作结果。' + loadError + stale} onRetry={() => void load()} />
          : <p role="status">已重新读取日程，请核对当前内容和完成状态。</p>)}
      {!verifying && loadError && <ReadFailure message={'日程未能刷新。' + loadError + stale} onRetry={() => void load()} />}
      {(!verifying || (!loading && !loadError)) && <OrbitReminderSettings entry={entry} request={request}
        blocked={blocked || deleting} onBusy={value => {
          if (value) {
            required.current.reminders = true;
            setError('');
            setVerifying(false);
          }
          setReminderSaving(value);
        }} refresh={reason => {
          if (reason === 'verify') notify();
          return load();
        }} />}
      {error && !deleting && <p className="orbit-inline-error" role="alert">{error}</p>}
    </div>
    <ConfirmDialog open={deleting} onOpenChange={setDeleting} title="删除这条日程？"
      description={`「${schedule.title}」删除后无法撤销。`} confirmLabel="删除日程"
      busy={saving} returnFocus={deleteButton} onConfirm={() => void act('delete')}>
      {error && deleting && <p className="orbit-inline-error" role="alert">{error}</p>}
    </ConfirmDialog>
  </Dialog>;
}
