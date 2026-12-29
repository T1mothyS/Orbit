import { useCallback, useContext, useLayoutEffect, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { remember, WorkspacePlaces, type SchedulePlace } from './useWorkspacePlaces';
import { parseDateKey } from '../components/calendar/schedule-presentation';
import { toLocalDateKey } from '../components/calendar/calendarMeta';
import { SCHEDULE_CATEGORIES } from '../utils/scheduleCategories';

// Keep the selected day for the agenda (which follows its own scroll), and
// the grid offsets for the fixed day, week and month views.
export function useSchedulePlace(now: Date) {
  const places = useContext(WorkspacePlaces)?.schedule;
  const { key, state, search } = useLocation();
  const navigation = useNavigationType();
  function open() {
    const from = navigation === 'POP' ? key : state?.workspaceFrom;
    const source = !search && typeof from === 'string' ? places?.get(from) : undefined;
    const date = parseDateKey(new URLSearchParams(search).get('date') ?? source?.date ?? '') ?? now;
    return {
      key, places, date, mode: source?.mode ?? 'agenda',
      categories: source?.categories ?? SCHEDULE_CATEGORIES.map(item => item.id),
      offset: source ? { ...source.offset } : { top: 0, left: 0, frameTop: 0 },
    };
  }
  const [visit, change] = useState(open);
  if (visit.key !== key || visit.places !== places) {
    const params = new URLSearchParams(search);
    // An item link can be ignored while a form is open. Without a date hint,
    // keep the mounted calendar until the item itself selects a day.
    change(visit.places === places && params.get('schedule') && !params.has('date')
      ? { ...visit, key, offset: { ...visit.offset } } : open());
  }
  useLayoutEffect(() => {
    if (places) remember(places, visit.key, {
      date: toLocalDateKey(visit.date), mode: visit.mode, categories: visit.categories, offset: visit.offset,
    });
  }, [places, visit]);
  const setDate = useCallback((date: Date) => change(current => ({ ...current, date })), []);
  const setCategories = useCallback((categories: string[]) => change(current => ({ ...current, categories })), []);
  const setMode = useCallback((mode: SchedulePlace['mode']) => change(current =>
    current.mode === mode ? current : { ...current, mode, offset: { top: 0, left: 0, frameTop: 0 } }), []);
  return { ...visit, setDate, setCategories, setMode };
}
