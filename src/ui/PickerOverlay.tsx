import { cloneElement, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Popover, Sheet } from './Overlay';
import { OverlayDepth, depthAboveOverlay } from './overlayDepth';

const touchPicker = '(width < 768px), (pointer: coarse)';

export function useTouchPicker() {
  const [touch, setTouch] = useState(() => typeof window !== 'undefined' && window.matchMedia(touchPicker).matches);
  useEffect(() => {
    const query = window.matchMedia(touchPicker);
    const update = () => setTouch(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return touch;
}

export interface PickerTriggerProps {
  /** Custom trigger element. Use a button or a SettingRow with onPress. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Anchor and focus-return target when opening without a rendered trigger. */
  anchorRef?: RefObject<HTMLElement | null>;
}

export function usePickerOpen({ open: controlled, onOpenChange }: PickerTriggerProps, disabled: boolean) {
  const [local, setLocal] = useState(false);
  const open = controlled ?? local;
  const setOpen = (next: boolean) => {
    if (next && disabled) return;
    if (controlled === undefined) setLocal(next);
    if (open !== next) onOpenChange?.(next);
  };
  useEffect(() => { if (disabled && open) setOpen(false); }, [disabled, open]);
  return { open: !disabled && open, setOpen };
}

export function PickerOverlay({
  touch, title, trigger, open, setOpen, anchorRef, initialFocus, footer, children, className = '', disabled, align = 'start',
}: {
  touch: boolean; title: string; trigger?: ReactElement; open: boolean; setOpen: (next: boolean) => void;
  anchorRef?: PickerTriggerProps['anchorRef']; initialFocus?: RefObject<HTMLElement | null>;
  footer?: ReactNode; children: ReactNode; className?: string; disabled?: boolean; align?: 'start' | 'end';
}) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const marker = useRef<HTMLSpanElement>(null);
  const contextDepth = useContext(OverlayDepth);
  const [location, setLocation] = useState<{ portal: HTMLElement | null; depth: number }>({ portal: null, depth: 0 });
  useLayoutEffect(() => {
    // An overlay opened from a native dialog must stay in its browser top layer.
    const source = anchorRef?.current ?? marker.current;
    setLocation({ portal: source?.closest('dialog') ?? null, depth: depthAboveOverlay(source) });
  }, [anchorRef, open]);
  const portalMarker = <span hidden ref={marker} />;
  const portalContainer = location.portal;
  const depth = Math.max(contextDepth, location.depth);
  const returnFocus = anchorRef ?? triggerRef;
  const control = trigger && cloneElement(trigger, { disabled: disabled || trigger.props.disabled });
  if (!touch) return <OverlayDepth.Provider value={depth}><Popover trigger={control} title={title} open={open} onOpenChange={setOpen} align={align}
    anchor={anchorRef} portalContainer={portalContainer} initialFocus={initialFocus} returnFocus={anchorRef} dismissOnBack className={`oui-picker-popover ${className}`}>
    {children}{footer && <div className="oui-picker-footer">{footer}</div>}
  </Popover>{portalMarker}</OverlayDepth.Provider>;
  return <OverlayDepth.Provider value={depth}>
    {control && cloneElement(control, {
      'aria-haspopup': 'dialog', 'aria-expanded': open,
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        control.props.onClick?.(event);
        if (event.defaultPrevented || control.props.disabled) return;
        triggerRef.current = event.currentTarget;
        setOpen(true);
      },
    })}
    <Sheet portalContainer={portalContainer} position="bottom" open={open} onOpenChange={setOpen} title={title}
      initialFocus={initialFocus} returnFocus={returnFocus.current ? returnFocus : undefined}
      className={`oui-picker-sheet ${className}`} footer={footer}>{children}</Sheet>
    {portalMarker}
  </OverlayDepth.Provider>;
}
