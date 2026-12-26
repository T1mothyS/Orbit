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

// BrowserRouter has no data-router blocker. Guard its navigator and indexed POPs locally.
// Nothing from the form is stored in browser storage or history.
export function useUnsavedContext(dirty: boolean, options: { preserveWithin?: string; message?: string } = {}) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const optionsRef = useRef(options); optionsRef.current = options;
  useEffect(() => {
    const allowPath = (pathname: string | undefined) => {
      const within = optionsRef.current.preserveWithin;
      return !!within && !!pathname && (pathname === within || pathname.startsWith(within + '/'));
    };
    const confirm = () => window.confirm(optionsRef.current.message || '资料尚未保存，离开会丢弃当前修改。是否离开？');
    const originalPush = navigator.push, originalReplace = navigator.replace;
    const permitted = (to: Parameters<typeof navigator.push>[0]) => {
      const pathname = typeof to === 'string' ? new URL(to, window.location.href).pathname : to.pathname;
      return !dirtyRef.current || !pathname || allowPath(pathname) || pathname === window.location.pathname || confirm();
    };
    let current = position();
    navigator.push = (...args) => { if (permitted(args[0])) { originalPush.apply(navigator, args); current = position(); } };
    navigator.replace = (...args) => { if (permitted(args[0])) { originalReplace.apply(navigator, args); current = position(); } };
    let restoring = 0, remaining = 0;
    const pop = (event: PopStateEvent) => {
      const next = position();
      const distance = current.entry && next.entry ? current.entry.index - next.entry.index : undefined;
      const delta = distance ?? (current.index !== undefined && next.index !== undefined
        ? current.index - next.index || (fragmentOrder.get(current.key) ?? 0) - (fragmentOrder.get(next.key) ?? 0)
        : 0);
      if (restoring) {
        event.stopImmediatePropagation();
        const reached = distance !== undefined ? distance === 0
          : current.index === next.index && current.key === next.key && current.href === next.href;
        if (!reached && remaining-- > 0) {
          // Recheck direction if another traversal interrupted the return.
          if (distance !== undefined) restoring = distance;
          else if (current.index !== undefined && next.index !== undefined && next.index !== current.index) {
            restoring = Math.sign(current.index - next.index);
          }
          window.history.go(restoring);
          return;
        }
        restoring = 0;
      } else if (dirtyRef.current && !allowPath(window.location.pathname) && next.path !== current.path && delta && !confirm()) {
        event.stopImmediatePropagation();
        // With ambiguous legacy fragments stop at the exact original
        // entry, even when there were multiple steps with the same idx.
        remaining = current.length;
        restoring = distance ?? (fragmentSequence ? Math.sign(delta) : delta);
        window.history.go(restoring);
        return;
      }
      current = next;
    };

    activePopGuard = pop;
    return () => {
      navigator.push = originalPush; navigator.replace = originalReplace;
      if (activePopGuard === pop) activePopGuard = undefined;
    };
  }, [navigator]);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => { if (dirtyRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [dirty]);
}
