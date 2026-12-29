import { createContext, useCallback, useContext, useLayoutEffect, useState } from 'react';
import type { ActionConfirmation } from '../ui';

// A result card owns its values. Its host only needs to know whether any
// mounted form still needs confirmation before the results are cleared.
export const InlineDraftScope = createContext<(() => () => void) | null>(null);

export function useInlineDraft(dirty: boolean) {
  const register = useContext(InlineDraftScope);
  useLayoutEffect(() => {
    if (dirty && register) return register();
  }, [dirty, register]);
}

// A command may already have cleared its composer while the card chunk
// is loading. The Suspense fallback hands protection to the mounted form.
export function PendingInlineDraft({ dirty }: { dirty: boolean }) {
  useInlineDraft(dirty);
  return null;
}

export function useInlineDrafts(confirmation: ActionConfirmation, description: string) {
  const [count, setCount] = useState(0);
  const register = useCallback(() => {
    setCount(value => value + 1);
    return () => setCount(value => value - 1);
  }, []);
  const dirty = count > 0;
  function leave(proceed: () => void) {
    // The account drawer unmounts its menu item when it asks to navigate.
    // Its opener remains available for focus if the user decides to stay.
    const menu = document.querySelector<HTMLElement>('[data-account-menu-trigger][aria-expanded="true"]');
    if (confirmation.discard(dirty, proceed, description, menu)) proceed();
  }
  return { register, dirty, leave };
}
