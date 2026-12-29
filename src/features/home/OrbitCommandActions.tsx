import { lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { ScheduleFormModal } from '../../components/calendar/ScheduleFormModal';
import { usePageRequest } from '../../hooks/usePageRequest';
import { createCalendarSchedule } from '../../services/schedules';
import { useAuth } from '../../hooks/useAuth';
import { Button, Dialog, LoadingState, Textarea } from '../../ui';
import { HomeCheckinPicker } from '../checkin/HomeCheckinPicker';
import { RecordSheet } from '../checkin/RecordSheet';
import type { RecordTarget } from '../checkin/api';
import { ActionResultCard } from './CommandResultCard';

const ReminderPage = lazy(() => import('../../components/ReminderPage').then(module => ({ default: module.ReminderPage })));
export type OrbitCommandAction = { kind: 'schedule' | 'checkin' } | { kind: 'reminder'; taskId?: string } | { kind: 'note'; text: string };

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
  const { authHeaders } = useAuth();
  const request = usePageRequest();
  const [record, setRecord] = useState<RecordTarget>();
  const [note, setNote] = useState(action.kind === 'note' ? action.text : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const noteField = useRef<HTMLTextAreaElement>(null);
  function saved(title: string, detail: string) {
    window.dispatchEvent(new Event('orbit:data-change'));
    onSaved(title, detail);
    onClose();
  }
  async function post(path: string, body: unknown) {
    const response = await fetch(path, {
      method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '保存失败，请重试');
    return result;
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
  return <Dialog open title="速记" initialFocus={noteField} onOpenChange={open => { if (!open && !lock.current) onClose(); }}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (lock.current || !note.trim()) return;
      lock.current = true;
      setSaving(true);
      setError('');
      try {
        await post('/api/note-items', { content: note.trim() });
        saved('速记已保存', note.trim());
      } catch (cause) { setError((cause as Error).message); }
      finally { lock.current = false; setSaving(false); }
    }}>
      <Textarea ref={noteField} aria-label="速记内容" rows={5} value={note} disabled={saving} onChange={event => setNote(event.target.value)} />
      {error && <p role="alert" className="orbit-inline-error">{error}</p>}
      <div className="settings-actions">
        <Button variant="quiet" type="button" disabled={saving} onClick={onClose}>取消</Button>
        <Button variant="primary" type="submit" disabled={saving || !note.trim()}>保存速记</Button>
      </div>
    </form>
  </Dialog>;
}
