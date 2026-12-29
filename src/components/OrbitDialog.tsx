import { useActionConfirmation } from '../ui';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useOverlayBackStack } from '../hooks/useOverlayBackStack';
import { useSheetSwipeDismiss } from '../hooks/useMobileGesture';
import { useDialogLifecycle } from '../hooks/useDialogLifecycle';

type CanLeave = (afterDiscard: () => void) => boolean;

/** Navigation and dismissal share the same busy and unsaved draft checks. */
export function OrbitDialog({ label, onClose, busy = false, error, canClose, children, className = '', discardMessage }: {
  label: string; onClose: () => void; busy?: boolean; canClose?: () => boolean; discardMessage?: string;
  children: ReactNode | ((close: () => void, canLeave: CanLeave) => ReactNode); className?: string; error?: string;
}) {
  const confirmation = useActionConfirmation();
  const dialog = useRef<HTMLDialogElement>(null), surface = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  const [closing, setClosing] = useState(false);
  const id = useId();
  useDialogLifecycle(dialog);
  useLayoutEffect(() => {
    if (!error || busy) return;
    const alert = dialog.current?.querySelector<HTMLElement>('[role="alert"]');
    if (alert) { alert.tabIndex = -1; alert.focus({ preventScroll: true }); alert.scrollIntoView({ block: 'nearest', behavior: 'auto' }); }
  }, [error, busy]);
  const canLeave: CanLeave = afterDiscard => {
    if (busy || closingRef.current || confirmation.open) return false;
    if (canClose?.() === false) {
      if (discardMessage) void confirmation.run({ title: '放弃未保存的修改？', description: discardMessage, confirmLabel: '放弃修改', portalContainer: dialog.current }, afterDiscard);
      return false;
    }
    return true;
  };
  const close = () => {
    if (!canLeave(onClose)) return;
    closingRef.current = true;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { onClose(); return; }
    // Inert removes focus on the next frame. Move it now so a rapid
    // Escape then Enter cannot activate the button we just dismissed.
    dialog.current?.focus({ preventScroll: true });
    setClosing(true);
  };
  useOverlayBackStack(true, dialog, close);
  useSheetSwipeDismiss({ open: true, surface, layer: dialog, backdrop: dialog, dismiss: close, blocked: () => busy || closingRef.current || confirmation.open });
  const closingAttributes = { inert: closing ? '' : undefined };
  return createPortal(<dialog ref={dialog} id={id} aria-label={label} aria-busy={busy}
    className={`orbit-dialog-frame ${className}${closing ? ' is-closing' : ''}`}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    {confirmation.dialog}
    <div ref={surface} className="orbit-dialog-content" {...closingAttributes} onAnimationEnd={event => {
      if (closing && event.target === event.currentTarget) onClose();
    }}>{typeof children === 'function' ? children(close, canLeave) : children}</div>
  </dialog>, document.body);
}
