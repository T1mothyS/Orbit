import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePageRequest } from '../../hooks/usePageRequest';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { readSchedule, setScheduleCompleted } from '../../services/schedules';
import type { DotDay } from '../../utils/dot-reader';
import { requestError } from '../../utils/request-error';
import { uncertainWrite } from '../../utils/writeRecovery';

type Task = Pick<DotDay['tasks'][number], 'id' | 'title'>;
type Feedback = { task: Task } & ({ pending: true } | { pending: false; message: string });

export function useReaderTodos(day: DotDay | undefined, refresh: () => void, reloadFailed: boolean) {
  const request = usePageRequest();
  const active = useRef(false), lock = useRef(false);
  const [busy, setBusy] = useState('');
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const pending = feedback.filter(item => item.pending).map(item => item.task);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const checked = (id: string) => confirmed.includes(id);
  // A day can arrive while the submission is still pending. Release the
  // completion indicator only on the next snapshot after its receipt.
  useLayoutEffect(() => { setConfirmed(old => old.length ? [] : old); }, [day]);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  // Success for one task must not erase a different task's failure when
  // several outstanding results are checked in sequence.
  function update(id: string, next?: Feedback) {
    setFeedback(list => {
      const rest = list.filter(item => item.task.id !== id);
      return next ? [...rest, next] : rest;
    });
  }

  function accept(id: string) {
    // Prevent a second click while the containing issue is refreshing.
    update(id);
    setConfirmed(old => [...old, id]);
    window.dispatchEvent(new Event('orbit:data-change'));
  }

  async function check(task: Task) {
    const { id } = task;
    try {
      const { schedule } = await readSchedule(request, id);
      if (!active.current) return;
      if (schedule.is_completed) accept(id);
      else {
        update(id, { task, pending: false, message: '目前仍未完成。' });
        refresh();
      }
    } catch {
      if (!active.current) return;
      update(id, { task, pending: true });
      // The agenda contains at most six tasks. Its absence cannot confirm a write.
      refresh();
    }
  }

  async function run({ id, title }: Task, readOnly = false) {
    const task = { id, title };
    if (lock.current || (!readOnly && (checked(id) || pending.some(t => t.id === id)))) return;
    lock.current = true;
    setBusy(id);
    try {
      if (readOnly) return await check(task);
      await setScheduleCompleted(request, id, true);
      if (active.current) accept(id);
    } catch (cause) {
      if (!active.current) return;
      if (uncertainWrite(cause)) await check(task);
      else {
        update(id, { task, pending: false, message: requestError(cause, '暂未完成待办，请刷新核对。', true) });
        refresh();
      }
    } finally {
      lock.current = false;
      if (active.current) setBusy('');
    }
  }

  useReconnectRead((!!day || reloadFailed) && !busy && !!pending.length, async () => {
    for (const task of pending) {
      if (!active.current) return;
      await run(task, true);
    }
  });
  return { busy, feedback, pending, checked, run };
}
