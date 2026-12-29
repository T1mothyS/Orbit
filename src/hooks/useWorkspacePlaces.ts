import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { isValidDateKey } from '../utils/date-key';

export type SchedulePlace = {
  date: string;
  mode: import('../components/calendar/CalendarViewSwitch').ViewMode;
  categories: string[];
  offset: { top: number; left: number; frameTop: number };
};

type CheckinPlace = { search: string; date: string; top: number };

// This instance belongs to an authenticated app lifetime. We store just the
// display selection, never a location, a form, account data or a server reply.
export function createWorkspacePlaces() {
  return { checkin: new Map<string, CheckinPlace>(), schedule: new Map<string, SchedulePlace>() };
}

export const WorkspacePlaces = createContext<ReturnType<typeof createWorkspacePlaces> | null>(null);

export function remember<T>(places: Map<string, T>, key: string, value: T) {
  places.delete(key);
  places.set(key, value);
  if (places.size > 32) places.delete(places.keys().next().value!);
}

export function useWorkspaceNavigation() {
  const places = useContext(WorkspacePlaces);
  const location = useLocation(), navigate = useNavigate();
  return (section: string) => {
    const path = section === 'home' ? '/' : '/' + section;
    if (path !== location.pathname && path === '/checkin' && places) {
      const last = Array.from(places.checkin.entries()).at(-1);
      if (last) {
        const [key, place] = last;
        navigate(path + place.search, { state: { workspaceFrom: key } });
        return;
      }
    }
    if (path !== location.pathname && path === '/schedule' && places) {
      const key = Array.from(places.schedule.keys()).at(-1);
      if (key) {
        navigate(path, { state: { workspaceFrom: key } });
        return;
      }
    }
    navigate(path);
  };
}

function checkinSearch(tab: string, search: URLSearchParams) {
  if (tab === 'today') return '';
  const next = new URLSearchParams({ view: tab });
  if (tab === 'statistics') {
    const month = search.get('month'), project = search.get('project');
    if (month && isValidDateKey(month + '-01')) next.set('month', month);
    if (project && /^[a-zA-Z0-9_-]{1,80}$/.test(project)) next.set('project', project);
  }
  return '?' + next;
}

export function useCheckinPlace(tab: string, search: URLSearchParams) {
  const places = useContext(WorkspacePlaces)?.checkin;
  const { key, state } = useLocation();
  const navigation = useNavigationType();
  const query = checkinSearch(tab, search);
  // POP resolves the exact history entry. Only an explicit dock action may
  // borrow a different entry. A deep link starts with its own selection.
  const initial = useMemo(() => {
    const entry = navigation === 'POP' ? key : state?.workspaceFrom;
    const found = typeof entry === 'string' ? places?.get(entry) : undefined;
    if (found && found.search === query) return { ...found };
  }, [key, navigation, places, query, state]);
  const [picked, setPicked] = useState({ key, date: initial?.date ?? '' });
  if (picked.key !== key) setPicked({ key, date: initial?.date ?? '' });
  const date = tab === 'history' ? picked.date : '';
  function changesDate(entryKey?: string) {
    if (tab !== 'history') return false;
    const target = entryKey ? places?.get(entryKey) : undefined;
    return date !== (target?.search === query ? target.date : '');
  }
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!places || !node) return;
    const place = { search: query, date, top: initial?.date === date ? initial.top : 0 };
    remember(places, key, place);
    const save = () => { place.top = Math.max(0, node.scrollTop); };
    const target = place.top;
    let observer: ResizeObserver | undefined;
    const stop = () => {
      observer?.disconnect();
      observer = undefined;
      node.removeEventListener('wheel', cancel);
      node.removeEventListener('touchstart', cancel);
      node.removeEventListener('keydown', cancel);
      node.removeEventListener('pointerdown', cancel);
    };
    // A gesture at the top can cancel restoration without causing a scroll event.
    const cancel = () => { save(); stop(); };
    const restore = () => {
      node.scrollTop = target;
      if (node.scrollTop >= target - 1) stop();
    };
    if (target && node.firstElementChild) {
      // The selected day or month may arrive after the frame. A new user
      // gesture always supersedes the pending scroll.
      observer = new ResizeObserver(restore);
      observer.observe(node.firstElementChild);
      node.addEventListener('wheel', cancel, { passive: true });
      node.addEventListener('touchstart', cancel, { passive: true });
      node.addEventListener('keydown', cancel);
      node.addEventListener('pointerdown', cancel);
    }
    restore();
    node.addEventListener('scroll', save, { passive: true });
    return () => { stop(); node.removeEventListener('scroll', save); };
  }, [places, key, query, date, initial]);
  return { date, setDate: (value: string) => setPicked({ key, date: value }), changesDate, viewport };
}
