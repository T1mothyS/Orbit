import { useContext, useEffect, useRef } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';

let activePopGuard: ((event: PopStateEvent) => void) | undefined;
let installed = false;

function browserEntry() {
  const navigation = (window as Window & { navigation?: { currentEntry?: { readonly index: number } | null } }).navigation;
  const entry = navigation?.currentEntry;
  // Keep the entry, not a copy of its index. A push can evict the oldest
  // entry and shift the indexes after a synchronous navigation callback.
  return entry && entry.index >= 0 ? entry : undefined;
}

function position() {
  const { pathname, search, href } = window.location;
  const { idx, key } = window.history.state ?? {};
  return { path: pathname + search, href, key, length: window.history.length,
    index: Number.isSafeInteger(idx) ? idx as number : undefined, entry: browserEntry() };
}

let lastRoute: ReturnType<typeof position> | undefined;
let fragmentSequence = 0;
// A router replace can move a same-index fragment to another page. Keep
// its order in memory without adding fields to router or application state.
const fragmentOrder = new Map<string, number>();
export function rememberHistoryEntry(replaced = false) {
  const next = position();
  if (replaced && lastRoute && !next.entry && next.index === lastRoute.index) {
    const order = fragmentOrder.get(lastRoute.key);
    if (order && next.key !== lastRoute.key) {
      fragmentOrder.delete(lastRoute.key);
      fragmentOrder.set(next.key, order);
    }
  }
  lastRoute = next;
}

// Install before BrowserRouter subscribes: POP is not cancelable, and listeners on
// window run in registration order. A late listener cannot undo a scheduled render.
export function initializeUnsavedContextGuard() {
  if (installed) return;
  installed = true;
  window.addEventListener('popstate', event => {
    const { pathname, search, href } = window.location;
    if (lastRoute && !lastRoute.entry && lastRoute.index !== undefined
        && event.state === null && window.history.state === null
        && lastRoute.path === pathname + search && lastRoute.href !== href) {
      // Older WebViews have no browser index. Both a native replacement
      // and a new fragment can leave history.length unchanged. Give these
      // same-page entries distinct keys and use idx only for direction.
      const idx = lastRoute.index + Number(window.history.length !== lastRoute.length);
      const key = 'orbit-fragment-' + ++fragmentSequence;
      window.history.replaceState({ idx, key }, '');
      if (idx === lastRoute.index) {
        // A replace after going back is still before any forward entries.
        // Insert beside the source, never after the entire forward branch.
        const rank = (fragmentOrder.get(lastRoute.key) ?? 0) + 1;
        for (const [other, value] of fragmentOrder) {
          if (value >= rank) fragmentOrder.set(other, value + 1);
        }
        fragmentOrder.set(key, rank);
        if (fragmentOrder.size > window.history.length) fragmentOrder.delete(fragmentOrder.keys().next().value!);
      }
    }

    activePopGuard?.(event);
    rememberHistoryEntry();
  }, true);
}

interface DraftSelection {
  queryKey?: string;
  onAcceptedNavigation?: () => void;
  changesSelection?: (entryKey?: string) => boolean;
  // A legacy query can redirect away from the current editor. This path
  // is only for the discard decision. Replay always uses the original URL.
  pathForGuard?: (pathname: string, search: string) => string;
}

// BrowserRouter has no data-router blocker. Guard its navigator and indexed POPs locally.
// Nothing from the form is stored in browser storage or history.
export function useUnsavedContext(dirty: boolean, preserve: (path: string) => boolean, guard: (path: string, proceed: () => void) => void,
  { queryKey, changesSelection, pathForGuard, onAcceptedNavigation }: DraftSelection = {}) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const preserveRef = useRef(preserve); preserveRef.current = preserve;
  const optionsRef = useRef(guard); optionsRef.current = guard;
  const acceptedRef = useRef(onAcceptedNavigation); acceptedRef.current = onAcceptedNavigation;
  const selectionRef = useRef(changesSelection); selectionRef.current = changesSelection;
  useEffect(() => {
    const originalPush = navigator.push, originalReplace = navigator.replace;
    let current = position();
    let replay: ReturnType<typeof position> | undefined;
    let restore: { target: ReturnType<typeof position>; path: string; steps: number; remaining: number } | undefined;
    const destination = (path: string, search = '') => pathForGuard?.(path, search) ?? path;
    const sameEntry = (a: ReturnType<typeof position>, b: ReturnType<typeof position>) =>
      a.entry && b.entry ? a.entry.index === b.entry.index
        : a.index === b.index && a.key === b.key && a.href === b.href;
    // Only a caller whose draft belongs to a particular query value opts in.
    // Changing a message anchor in the same conversation keeps the editor.
    const needsGuard = (path: string, search = '', entryKey?: string) => {
      if (!dirtyRef.current || preserveRef.current(path)) return false;
      const from = new URL(current.href);
      return path !== from.pathname
        || (queryKey && from.searchParams.get(queryKey) !== new URLSearchParams(search).get(queryKey))
        || selectionRef.current?.(entryKey);
    };
    const wrap = (method: typeof navigator.push): typeof navigator.push => (...args) => {
      if (restore || replay) return;
      const to = typeof args[0] === 'string' ? new URL(args[0], window.location.href) : args[0];
      const path = destination(to.pathname || window.location.pathname, to.search);
      const proceed = () => {
        method.apply(navigator, args);
        current = position();
        acceptedRef.current?.();
      };
      if (needsGuard(path, to.search)) optionsRef.current(path, proceed);
      else proceed();
    };
    navigator.push = wrap(originalPush);
    navigator.replace = wrap(originalReplace);
    // Restore the exact entry before showing the dialog. Legacy fragments
    // may share idx, so count the actual steps needed for a confirmed replay.
    const pop = (event: PopStateEvent) => {
      const next = position();
      const distance = current.entry && next.entry ? current.entry.index - next.entry.index : undefined;
      const delta = distance ?? (current.index !== undefined && next.index !== undefined
        ? current.index - next.index || (fragmentOrder.get(current.key) ?? 0) - (fragmentOrder.get(next.key) ?? 0)
        : 0);
      if (restore) {
        event.stopImmediatePropagation();
        if (!sameEntry(current, next)) {
          if (restore.remaining-- <= 0) { restore = undefined; return; }
          const step = distance ?? (Math.sign(delta) || Math.sign(restore.steps));
          restore.steps += step;
          window.history.go(step);
          return;
        }
        const { target, path, steps } = restore;
        restore = undefined;
        optionsRef.current(path, () => {
          replay = target;
          window.history.go(-steps);
        });
        return;
      }
      const approved = replay && sameEntry(replay, next);
      replay = undefined;
      // BrowserRouter calls the initial history entry "default" before it has a key.
      const path = destination(window.location.pathname, window.location.search);
      if (!approved && delta && needsGuard(path, window.location.search, next.key ?? 'default')) {
        event.stopImmediatePropagation();
        const steps = distance ?? (fragmentSequence ? Math.sign(delta) : delta);
        restore = { target: next, path, steps, remaining: current.length };
        window.history.go(steps);
        return;
      }
      current = next;
      acceptedRef.current?.();
    };

    activePopGuard = pop;
    return () => {
      navigator.push = originalPush; navigator.replace = originalReplace;
      if (activePopGuard === pop) activePopGuard = undefined;
    };
  }, [navigator, queryKey, pathForGuard]);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => { if (dirtyRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [dirty]);
}
