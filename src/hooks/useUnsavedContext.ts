import { useContext, useEffect, useRef } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';

let activePopGuard: ((event: PopStateEvent) => void) | undefined;
let installed = false;
// Install before BrowserRouter subscribes: POP is not cancelable, and listeners on
// window run in registration order. A late listener cannot undo a scheduled render.
export function initializeUnsavedContextGuard() {
  if (installed) return;
  installed = true;
  window.addEventListener('popstate', event => activePopGuard?.(event), true);
}

// BrowserRouter has no data-router blocker. Guard its navigator and indexed POPs locally.
// Nothing from the form is stored in browser storage or history.
export function useUnsavedContext(dirty: boolean, guard: (path: string, proceed: () => void) => void) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const optionsRef = useRef(guard); optionsRef.current = guard;
  useEffect(() => {
    const originalPush = navigator.push, originalReplace = navigator.replace;
    let index: number | undefined = window.history.state?.idx;
    let current = window.location.pathname;
    let replay: number | undefined;
    let restore: (() => void) | undefined;
    const wrap = (method: typeof navigator.push): typeof navigator.push => (...args) => {
      if (restore || replay !== undefined) return;
      const to = args[0];
      const path = typeof to === 'string' ? new URL(to, window.location.href).pathname : to.pathname;
      const proceed = () => {
        method.apply(navigator, args);
        index = window.history.state?.idx;
        current = window.location.pathname;
      };
      if (!dirtyRef.current || !path || path === current) proceed();
      else optionsRef.current(path, proceed);
    };
    navigator.push = wrap(originalPush);
    navigator.replace = wrap(originalReplace);
    // POP already changed the URL. Restore its index before presenting the dialog,
    // then replay only the requested step, without creating a history entry.
    const pop = (event: PopStateEvent) => {
      const next: number | undefined = event.state?.idx;
      const path = window.location.pathname;
      if (restore) {
        event.stopImmediatePropagation();
        if (next === index) { const done = restore; restore = undefined; done(); }
        else if (next !== undefined && index !== undefined) window.history.go(index - next);
        return;
      }
      if (dirtyRef.current && path !== current && next !== undefined && index !== undefined && next !== index && replay !== next) {
        event.stopImmediatePropagation();
        const delta = next - index;
        restore = () => optionsRef.current(path, () => { replay = next; window.history.go(delta); });
        window.history.go(-delta);
        return;
      }
      replay = undefined; index = next; current = path;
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
