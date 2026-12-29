import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { JsonFetcher } from '../../services/json-client';
import { readSchedule, type ScheduleSnapshot } from '../../services/schedules';
import type { ActionItem } from '../../types/action-center';
import { requestError } from '../../utils/request-error';

type Selection = { item: ActionItem; mode: 'detail' | 'edit' };
type State = Selection & (
  | { phase: 'reading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; entry?: ScheduleSnapshot }
);

// Details and editing share a single selection. A late first read must
// never change the save target underneath an already mounted form.
export function useActionSchedule(request: JsonFetcher) {
  const [state, setState] = useState<State>();
  const pending = useRef<AbortController>();
  const close = useCallback(() => {
    pending.current?.abort();
    pending.current = undefined;
    setState(undefined);
  }, []);
  useLayoutEffect(() => {
    close();
    return () => pending.current?.abort();
  }, [close, request]);

  async function open(item: ActionItem, mode: Selection['mode']) {
    close();
    if (item.sourceType !== 'schedule') {
      setState({ item, mode: 'detail', phase: 'ready' });
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setState({ item, mode, phase: 'reading' });
    try {
      const entry = await readSchedule(request, item.sourceId, controller.signal);
      if (!controller.signal.aborted) setState({ item, mode, phase: 'ready', entry });
    } catch (error) {
      if (!controller.signal.aborted) {
        setState({ item, mode, phase: 'error', message: requestError(error, '读取日程失败') });
      }
    } finally {
      if (pending.current === controller) pending.current = undefined;
    }
  }
  const ready = state?.phase === 'ready' ? state : undefined;
  return {
    open, close, state,
    editing: ready?.mode === 'edit' ? ready.entry : undefined,
    detail: ready?.mode === 'detail' ? ready : undefined,
    editDetail() {
      if (ready?.entry) setState({ ...ready, mode: 'edit' });
    },
  };
}
