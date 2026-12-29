import { cloneElement, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type ReactElement, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Dialog as PrimitiveDialog } from '@base-ui/react/dialog';
import { Menu as PrimitiveMenu } from '@base-ui/react/menu';
import { Popover as PrimitivePopover } from '@base-ui/react/popover';
import { Tooltip as PrimitiveTooltip } from '@base-ui/react/tooltip';
import { Button, IconButton } from './Button';
import { useDrawerSwipe, useSheetSwipeDismiss } from '../hooks/useMobileGesture';
import { useOverlayBackStack } from '../hooks/useOverlayBackStack';
import { OverlayDepth, depthAboveOverlay, overlayDepthProps } from './overlayDepth';

type OverlayFinalFocus = PrimitivePopover.Popup.Props['finalFocus'];
type FocusInteraction = Parameters<Exclude<OverlayFinalFocus, boolean | RefObject<HTMLElement | null> | undefined>>[0];

function renderOverlayPanel(props: ComponentPropsWithRef<'div'>, state: { open: boolean }) {
  // A closing popup can still be painted, but Base UI's pending focus repair must not target it.
  const closingAttributes = { inert: state.open ? undefined : '' };
  return <div {...props} {...closingAttributes} />;
}

function useOverlayOpener(open: boolean | undefined, panel: RefObject<HTMLDivElement | null>) {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && !panel.current?.contains(active) ? active : null;
  }, [open, panel]);
  return opener;
}

function restoreOverlayFocus(panel: RefObject<HTMLDivElement | null>, fallback: HTMLElement | null, target: OverlayFinalFocus, interaction: FocusInteraction) {
  const closingPanel = panel.current;
  const doc = closingPanel?.ownerDocument ?? fallback?.ownerDocument ?? document;
  const resolved = typeof target === 'function' ? target(interaction) : target;
  if (resolved === false || (typeof target === 'function' && resolved === undefined)) return false;
  const destination = resolved instanceof HTMLElement ? resolved
    : typeof resolved === 'object' && resolved ? resolved.current ?? fallback : fallback;
  if (!destination) return false;
  queueMicrotask(() => {
    const active = doc.activeElement;
    if (panel.current?.hasAttribute('data-open') || !destination.isConnected
      || (active && active !== doc.body && !closingPanel?.contains(active))) return;
    const options = { preventScroll: true, focusVisible: interaction === 'keyboard' ? true : undefined };
    destination.focus(options);
  });
  return false;
}

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  headerActions?: ReactNode;
  footer?: ReactNode;
  busy?: boolean;
  canClose?: () => boolean;
  size?: 'default' | 'wide';
  initialFocus?: RefObject<HTMLElement | null>;
  className?: string;
  returnFocus?: React.ComponentProps<typeof PrimitiveDialog.Popup>['finalFocus'];
  portalContainer?: HTMLElement | null;
  disableSwipeDismiss?: boolean;
}
function Overlay({ open, onOpenChange, title, description, children, headerActions, footer, busy = false, canClose, size = 'default', initialFocus, className, returnFocus, portalContainer, disableSwipeDismiss = false, placement = 'center' }: DialogProps & { placement?: 'center' | 'sheet' | 'sheet-bottom' | 'drawer' | 'drawer-left' }) {
  const close = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null), backdrop = useRef<HTMLDivElement>(null);
  const opener = useOverlayOpener(open, panel);
  const contextDepth = useContext(OverlayDepth);
  const [openerDepth, setOpenerDepth] = useState(0);
  const depth = Math.max(contextDepth, openerDepth, depthAboveOverlay(portalContainer));
  const layer = overlayDepthProps(depth);
  useLayoutEffect(() => {
    if (open) {
      panel.current?.removeAttribute('data-orbit-swipe-dismissed');
      backdrop.current?.removeAttribute('data-orbit-swipe-dismissed');
      const active = document.activeElement;
      const opener = typeof returnFocus === 'object' ? returnFocus.current : null;
      setOpenerDepth(depthAboveOverlay(opener ?? (panel.current?.contains(active) ? null : active)));
    }
  }, [open]);
  const dismiss = () => { if (!busy && canClose?.() !== false) onOpenChange(false); };
  const dismissBySwipe = (swiped?: boolean) => {
    if (swiped) {
      panel.current?.setAttribute('data-orbit-swipe-dismissed', '');
      backdrop.current?.setAttribute('data-orbit-swipe-dismissed', '');
    }
    dismiss();
  };
  const canExit = () => !canClose;
  const drawer = placement === 'drawer' || placement === 'drawer-left';
  useOverlayBackStack(open, panel, dismiss);
  useSheetSwipeDismiss({ open: open && !drawer, surface: panel, backdrop, dismiss: dismissBySwipe, blocked: () => busy, canExit, dismissible: !disableSwipeDismiss });
  useDrawerSwipe({ open: open && drawer && !disableSwipeDismiss && !busy, side: placement === 'drawer-left' ? 'left' : 'right', surface: panel, backdrop, dismiss: dismissBySwipe, canExit });
  const closeButton = <PrimitiveDialog.Close render={<IconButton ref={close} label={`关闭${title}`} variant="quiet" disabled={busy}><X size={19} /></IconButton>} />;
  return <PrimitiveDialog.Root open={open} onOpenChange={(next, details) => {
    if (!next && (busy || canClose?.() === false)) details.cancel(); else onOpenChange(next);
  }} disablePointerDismissal={busy}>
    <PrimitiveDialog.Portal container={portalContainer ?? undefined}>
      <PrimitiveDialog.Backdrop {...layer} forceRender={className === "oui-discard"} ref={backdrop} data-drawer={drawer || undefined} className="oui-backdrop" />
      <PrimitiveDialog.Viewport {...layer} className={`oui-overlay ${placement !== 'center' ? 'oui-overlay--' + placement : ''}`}>
        <PrimitiveDialog.Popup ref={panel} render={renderOverlayPanel} className={`oui-root oui-popup${size === 'wide' ? ' oui-popup--wide' : ''}${placement === 'drawer-left' ? ' oui-drawer' : ''}${placement !== 'center' ? ' oui-' + placement : ''}${className ? ' ' + className : ''}`} aria-busy={busy || undefined}
          initialFocus={initialFocus || close} finalFocus={interaction => restoreOverlayFocus(panel, opener.current, returnFocus, interaction)} onKeyDown={event => { if (event.key === 'Escape' && portalContainer) { event.preventDefault(); event.stopPropagation(); dismiss(); } }}>
          <OverlayDepth.Provider value={depth + 1}>
            <header className={`oui-popup-header${headerActions ? ' oui-popup-header--with-actions' : ''}`}>
              <div>
                <PrimitiveDialog.Title className="oui-popup-title">{title}</PrimitiveDialog.Title>
                {description && <PrimitiveDialog.Description className="oui-help">{description}</PrimitiveDialog.Description>}
              </div>
              {headerActions ? <div className="oui-popup-header-actions">{headerActions}{closeButton}</div> : closeButton}
            </header>
            <div className="oui-popup-body">{children}</div>
            {footer && <footer className="oui-popup-footer">{footer}</footer>}
          </OverlayDepth.Provider>
        </PrimitiveDialog.Popup>
      </PrimitiveDialog.Viewport>
    </PrimitiveDialog.Portal>
  </PrimitiveDialog.Root>;
}
export function Dialog(props: DialogProps) { return <Overlay {...props} />; }
export function Sheet({ position, ...props }: DialogProps & { position?: 'bottom' }) {
  return <Overlay {...props} placement={position === 'bottom' ? 'sheet-bottom' : 'sheet'} />;
}
export function Drawer({ side = 'right', ...props }: DialogProps & { side?: 'left' | 'right' }) {
  return <Overlay {...props} placement={side === 'left' ? 'drawer-left' : 'drawer'} />;
}
export function ConfirmDialog({ onConfirm, confirmLabel, confirmDisabled, cancelLabel = '取消', children, ...props }: Omit<DialogProps, 'footer' | 'children'> & {
  onConfirm: () => void; confirmLabel: string; confirmDisabled?: boolean; cancelLabel?: string; children?: ReactNode;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return <Dialog {...props} disableSwipeDismiss initialFocus={cancel} footer={<>
    <Button ref={cancel} variant={props.className === 'oui-discard' ? 'quiet' : undefined} onClick={() => props.onOpenChange(false)} disabled={props.busy}>{cancelLabel}</Button>
    <Button variant="danger" onClick={onConfirm} disabled={confirmDisabled} loading={props.busy}>{confirmLabel}</Button>
  </>}>{children}</Dialog>;
}

export interface MenuItem { id: string; label: string; onSelect: () => void; icon?: ReactNode; disabled?: boolean; danger?: boolean; separatorBefore?: boolean }
export function Menu({ trigger, label, items, header, footer, navigation = false, open: controlledOpen, onOpenChange }: { trigger: ReactElement; label: string; items: MenuItem[]; header?: ReactNode; footer?: ReactNode; navigation?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const depth = useContext(OverlayDepth);
  const [mobile, setMobile] = useState(() => navigation && window.matchMedia('(max-width: 767px)').matches);
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = (next: boolean) => { setLocalOpen(next); onOpenChange?.(next); };
  useEffect(() => {
    if (!navigation) return;
    const query = window.matchMedia('(max-width: 767px)'), change = () => { setMobile(query.matches); setOpen(false); };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, [navigation]);
  if (navigation && mobile) return <>
    {cloneElement(trigger as ReactElement<Record<string, unknown>>, { onClick: () => setOpen(true), 'aria-haspopup': 'dialog', 'aria-expanded': open })}
    <Sheet open={open} onOpenChange={setOpen} title={label} footer={footer}>
      {header && <div className="oui-menu-caption">{header}</div>}
      <nav className="oui-navigation-menu" aria-label={label}>{items.map(item => <div key={item.id}>
        {item.separatorBefore && <hr className="oui-menu-separator" />}
        <Button variant={item.danger ? 'danger' : 'quiet'} leadingIcon={item.icon} disabled={item.disabled} onClick={() => { setOpen(false); item.onSelect(); }}>{item.label}</Button>
      </div>)}</nav>
    </Sheet>
  </>;
  return <PrimitiveMenu.Root open={open} onOpenChange={setOpen}><PrimitiveMenu.Trigger render={trigger} />
    <PrimitiveMenu.Portal><PrimitiveMenu.Positioner {...overlayDepthProps(depth)} sideOffset={6} align="end" className="oui-positioner">
      <PrimitiveMenu.Popup className={`oui-menu${navigation ? ' oui-menu--navigation' : ''}`} aria-label={label}>
        <OverlayDepth.Provider value={depth + 1}>
          {header && <div className="oui-menu-caption">{header}</div>}
          {items.map(item => <div key={item.id} role="presentation">
            {item.separatorBefore && <PrimitiveMenu.Separator className="oui-menu-separator" />}
            <PrimitiveMenu.Item className={`oui-menu-item ${item.danger ? 'oui-menu-item--danger' : ''}`} disabled={item.disabled} onClick={item.onSelect}>
              {item.icon}<span>{item.label}</span>
            </PrimitiveMenu.Item>
          </div>)}
          {footer && <div className="oui-menu-caption">{footer}</div>}
        </OverlayDepth.Provider>
      </PrimitiveMenu.Popup>
    </PrimitiveMenu.Positioner></PrimitiveMenu.Portal>
  </PrimitiveMenu.Root>;
}
export function TooltipProvider({ children }: { children: ReactNode }) {
  return <PrimitiveTooltip.Provider delay={400}>{children}</PrimitiveTooltip.Provider>;
}
export function Tooltip({ children, content, portalContainer }: {
  children: ReactElement; content: string; portalContainer?: RefObject<HTMLElement | null>;
}) {
  const id = useId(), [open, setOpen] = useState(false);
  const depth = useContext(OverlayDepth);
  return <PrimitiveTooltip.Root open={open} onOpenChange={setOpen}><PrimitiveTooltip.Trigger render={children} aria-describedby={open ? id : undefined} />
    <PrimitiveTooltip.Portal container={portalContainer}><PrimitiveTooltip.Positioner {...overlayDepthProps(depth)} sideOffset={6} className="oui-positioner"><PrimitiveTooltip.Popup id={id} role="tooltip" aria-hidden={!open || undefined} className="oui-tooltip">{content}</PrimitiveTooltip.Popup></PrimitiveTooltip.Positioner></PrimitiveTooltip.Portal>
  </PrimitiveTooltip.Root>;
}
export function Popover({
  trigger, title, children, headerAction, openOnHover = false, open, onOpenChange,
  align = 'center', side = 'bottom', positionMethod, dismissOnBack = false, className = '', portalContainer, anchor, initialFocus, returnFocus,
}: {
  trigger?: ReactElement; title: string; children: ReactNode; headerAction?: ReactNode;
  openOnHover?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void;
  align?: PrimitivePopover.Positioner.Props['align']; side?: PrimitivePopover.Positioner.Props['side'];
  positionMethod?: PrimitivePopover.Positioner.Props['positionMethod']; dismissOnBack?: boolean;
  className?: string; portalContainer?: HTMLElement | null;
  anchor?: PrimitivePopover.Positioner.Props['anchor'];
  initialFocus?: PrimitivePopover.Popup.Props['initialFocus'];
  returnFocus?: PrimitivePopover.Popup.Props['finalFocus'];
}) {
  const panel = useRef<HTMLDivElement>(null);
  const triggerElement = useRef<HTMLButtonElement>(null);
  const opener = useOverlayOpener(open, panel);
  const depth = Math.max(useContext(OverlayDepth), depthAboveOverlay(portalContainer));
  useOverlayBackStack(dismissOnBack && !!open, panel, () => onOpenChange?.(false));
  const heading = <PrimitivePopover.Title className="oui-label">{title}</PrimitivePopover.Title>;
  return <PrimitivePopover.Root open={open} onOpenChange={onOpenChange}>{trigger && <PrimitivePopover.Trigger ref={triggerElement} render={trigger} openOnHover={openOnHover} />}
    <PrimitivePopover.Portal container={portalContainer ?? undefined}><PrimitivePopover.Positioner {...overlayDepthProps(depth)} anchor={anchor} side={side} align={align} positionMethod={positionMethod} sideOffset={8} className="oui-positioner">
      <PrimitivePopover.Popup ref={panel} render={renderOverlayPanel} initialFocus={initialFocus} finalFocus={interaction => restoreOverlayFocus(panel, triggerElement.current ?? opener.current, returnFocus, interaction)} className={`oui-menu oui-popover ${className}`}
        onKeyDown={event => {
          if (event.key === 'Escape' && portalContainer && dismissOnBack) { event.preventDefault(); event.stopPropagation(); onOpenChange?.(false); }
        }}>
        <OverlayDepth.Provider value={depth + 1}>
          {headerAction ? <header>{heading}{headerAction}</header> : heading}{children}
        </OverlayDepth.Provider>
      </PrimitivePopover.Popup>
    </PrimitivePopover.Positioner></PrimitivePopover.Portal>
  </PrimitivePopover.Root>;
}

/** Lightweight confirmation anchored to a persistent control, including inside native dialogs. */
export function ConfirmPopover({ open, onOpenChange, title, description, confirmLabel, onConfirm, confirmDisabled, anchor, portalContainer, busy, error, returnFocus }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; description: string; confirmLabel: string;
  onConfirm: () => void; confirmDisabled?: boolean; anchor: HTMLElement; portalContainer?: HTMLElement | null; busy?: boolean; error?: string; returnFocus: RefObject<HTMLElement | null>;
}) {
  const cancel = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const depth = Math.max(useContext(OverlayDepth), depthAboveOverlay(anchor), depthAboveOverlay(portalContainer));
  useOverlayBackStack(open, panel, () => { if (!busy) onOpenChange(false); });
  return <PrimitivePopover.Root open={open} modal onOpenChange={(next, details) => { if (!next && busy) details.cancel(); else onOpenChange(next); }}>
    <PrimitivePopover.Portal container={portalContainer ?? undefined}><PrimitivePopover.Positioner {...overlayDepthProps(depth)} anchor={anchor} align="end" sideOffset={8} className="oui-positioner">
      <PrimitivePopover.Popup ref={panel} render={renderOverlayPanel} className="oui-root oui-menu oui-confirm-popover" initialFocus={cancel} finalFocus={interaction => restoreOverlayFocus(panel, anchor, returnFocus, interaction)} aria-busy={busy || undefined} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onOpenChange(false); } }}>
        <PrimitivePopover.Title className="oui-label">{title}</PrimitivePopover.Title><PrimitivePopover.Description className="oui-help">{description}</PrimitivePopover.Description>
        {error && <p role="alert" className="oui-confirm-error">{error}</p>}
        <div className="oui-confirm-actions"><PrimitivePopover.Close render={<Button ref={cancel} disabled={busy}>取消</Button>} /><Button variant="danger" onClick={onConfirm} disabled={confirmDisabled} loading={busy}>{confirmLabel}</Button></div>
      </PrimitivePopover.Popup>
    </PrimitivePopover.Positioner></PrimitivePopover.Portal>
  </PrimitivePopover.Root>;
}
