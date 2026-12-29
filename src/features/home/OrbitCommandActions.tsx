import { lazy, Suspense, useId, useRef, useState, type ReactNode } from 'react';
import { ScheduleFormModal } from '../../components/calendar/ScheduleFormModal';
import { usePageRequest } from '../../hooks/usePageRequest';
import { useInlineDraft } from '../../hooks/useInlineDraft';
import { createCalendarSchedule } from '../../services/schedules';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { readNoteLineMatches, saveNoteLines } from '../../services/quick-note';
import { requestError } from '../../utils/request-error';
import { uncertainWrite } from '../../utils/writeRecovery';
import { Button, Dialog, LoadingState, Textarea, useActionConfirmation } from '../../ui';
import { HomeCheckinPicker } from '../checkin/HomeCheckinPicker';
import { RecordSheet } from '../checkin/RecordSheet';
import type { RecordTarget } from '../checkin/api';
import { ActionResultCard } from './CommandResultCard';

const ReminderPage = lazy(() => import('../../components/ReminderPage').then(module => ({ default: module.ReminderPage })));
export type OrbitCommandAction = { kind: 'schedule' } | { kind: 'checkin' } | { kind: 'reminder'; taskId?: string } | { kind: 'note'; text: string };

export type OrbitActionResult = { id: string; at: string } & ({ title: string; detail: string } | { command: string; content: ReactNode });

export function OrbitActionResultCard({ result }: { result: OrbitActionResult }) {
  if ('command' in result) return <div className="home-command-turn">
    <div className="home-command-message">{result.command}</div>
    {result.content}
  </div>;
  return <ActionResultCard state="success" title={result.title} body={result.detail} />;
}

export function OrbitCommandActions({ action, onClose, onSaved }: {
  action: OrbitCommandAction;
  onClose: () => void;
  onSaved: (title: string, detail: string) => void;
}) {
  const request = usePageRequest();
  const [record, setRecord] = useState<RecordTarget>();
  function saved(title: string, detail: string) {
    window.dispatchEvent(new Event('orbit:data-change'));
    onSaved(title, detail);
    onClose();
  }
  if (action.kind === 'schedule') return <ScheduleFormModal defaultDate={new Date()} onClose={onClose}
    onSave={async fields => {
      const schedule = await createCalendarSchedule(request, fields);
      saved(schedule.type === 'todo' ? '待办已创建' : '日程已创建', schedule.title);
    }} />;
  if (action.kind === 'reminder') return <Suspense fallback={<Dialog open title="周期提醒" onOpenChange={open => { if (!open) onClose(); }}><LoadingState label="正在打开周期提醒…" /></Dialog>}>
    <ReminderPage inline={{ taskId: action.taskId, onClose, onSaved: name => saved(action.taskId ? '周期提醒已更新' : '周期提醒已创建', name) }} />
  </Suspense>;
  if (action.kind === 'checkin') return record ? <RecordSheet target={record} onClose={onClose}
    onSaved={() => onSaved('打卡已记录', record.config.name)} /> : <HomeCheckinPicker onClose={onClose} onSelect={setRecord} />;
  return <NoteCommand text={action.text} onClose={onClose} onSaved={saved} request={request} />;
}

type Comparison = Awaited<ReturnType<typeof readNoteLineMatches>>;
function NoteCommand({ text, request, onClose, onSaved }: {
  text: string;
  request: ReturnType<typeof usePageRequest>;
  onClose: () => void;
  onSaved: (title: string, detail: string) => void;
}) {
  const [note, setNote] = useState(text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [matches, setMatches] = useState<Comparison>();
  const lock = useRef(false);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const form = useId();
  const retry = matches?.length === 0;
  const confirmation = useActionConfirmation();
  const dirty = !!matches || note.trim() !== text.trim();
  useInlineDraft(dirty || busy);
  const dismiss = () => {
    if (lock.current || confirmation.open) return;
    if (confirmation.discard(dirty, onClose, '关闭速记会丢失弹窗内未保存的修改，已经保存的记事不受影响。')) onClose();
  };

  async function check() {
    try {
      const rows = await readNoteLineMatches(request, note);
      if (rows.some(row => row.dates.length)) {
        setMatches(rows);
        setError('');
      } else {
        setMatches(undefined);
        setError('记事板中暂未找到相同内容，请核对后再保存。');
      }
    } catch {
      setMatches([]);
      setError('暂时无法核对记事，正文已保留。请先核对再保存。');
    }
  }

  async function submit(checkOnly: boolean) {
    if (lock.current || confirmation.open || !note.trim() || (checkOnly ? !retry : !!matches)) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (checkOnly) return await check();
      await saveNoteLines(request, note);
      window.dispatchEvent(new Event('orbit:notes-change'));
      onSaved('速记已保存', note.trim());
    } catch (cause) {
      if (uncertainWrite(cause)) await check();
      else setError(requestError(cause, '记事保存失败，请重试。'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  useReconnectRead(retry && !busy && !confirmation.open, () => submit(true));
  return <Dialog open title="速记" initialFocus={noteField} busy={busy}
    canClose={dirty ? () => { dismiss(); return false; } : undefined}
    onOpenChange={open => { if (!open) dismiss(); }}
    footer={<>
      <Button variant="quiet" disabled={busy} onClick={dismiss}>取消</Button>
      {/* A click on the comparison control must never turn into a form submission. */}
      {retry ? <Button key="check" variant="primary" loading={busy} onClick={() => void submit(true)}>核对记事</Button>
        : matches ? <Button key="edit" disabled={busy} onClick={() => { setError(''); setMatches(undefined); noteField.current?.focus(); }}>已核对，继续编辑</Button>
        : <Button key="save" variant="primary" form={form} type="submit" disabled={!note.trim()} loading={busy}>保存速记</Button>}
    </>}>
    {confirmation.dialog}
    <form id={form} onSubmit={event => { event.preventDefault(); void submit(false); }}>
      <Textarea ref={noteField} aria-label="速记内容" rows={5} value={note} readOnly={busy || !!matches}
        onChange={event => setNote(event.target.value)} />
      <p className="oui-help">每个非空行保存为一条记事。</p>
      {error && <p role="alert" className="orbit-inline-error">{error}</p>}
      {!!matches?.length && <div role="status">
        <p>记事板中有相同内容，无法确认是否来自本次保存。请先核对，避免重复添加。</p>
        {matches.map(row => <p key={row.positions[0]}>
          第 {row.positions.join('、')} 条，已有 {row.dates.length} 条相同内容
          {row.dates.slice(0, 3).map((date, n) => <span key={n}> · {date
            ? <time dateTime={date}>{new Date(date).toLocaleString('zh-CN', { hour12: false })}</time> : '时间未知'}</span>)}
          {row.dates.length > 3 && ' 等'}
        </p>)}
      </div>}
    </form>
  </Dialog>;
}
