import { useEffect, useRef, type RefObject } from 'react';
import { handleOrbitBack, hasOpenOverlay, isTopOverlay } from './useOverlayBackStack';
import { useMobileLayout } from './useVisualViewport';

const edgeWidth = 24;
const dismissDistance = 88;
const editable = 'input,textarea,[contenteditable],[role=slider],[data-no-orbit-swipe]';
const control = 'button,a,select,label,[role=button],[draggable=true]';
const axisScroll = /^(auto|scroll)$/;

type Point = { clientX: number; clientY: number };
type Direction = 'left' | 'right' | 'down';
type Drag = {
  enabled: boolean; direction: Direction; surface?: RefObject<HTMLElement>; backdrop?: RefObject<HTMLElement>;
  start: (target: HTMLElement, point: Point) => boolean;
  complete: () => void; canTrack?: () => boolean;
};

function scrollsFrom(target: HTMLElement, boundary: HTMLElement | null, axis: 'x' | 'y', includeScrollStart = false) {
  for (let node: HTMLElement | null = target; node; node = node.parentElement) {
    const horizontal = axis === 'x';
    const position = horizontal ? Math.abs(node.scrollLeft) : node.scrollTop;
    if ((includeScrollStart || position > 0) && (horizontal ? node.scrollWidth > node.clientWidth + 1 : node.scrollHeight > node.clientHeight + 1)
      && axisScroll.test(horizontal ? getComputedStyle(node).overflowX : getComputedStyle(node).overflowY)) return true;
    if (node === boundary) break;
  }
  return false;
}

function useDrag(options: Drag) {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    if (!options.enabled) return;
    const { direction, surface, backdrop } = options;
    let drag: { x: number; y: number; time: number; id: number; touch: boolean; moved: boolean; distance: number } | undefined;
    let target: HTMLElement | null = null;
    let shade: HTMLElement | null = null;
    const clear = () => {
      if (target) {
        delete target.dataset.orbitDragging;
        target.style.removeProperty('--orbit-drag-translate');
        target.style.removeProperty('--orbit-drag-shade');
      }
      shade?.style.removeProperty('--orbit-drag-shade');
      drag = undefined;
      target = shade = null;
    };
    const begin = (event: Event, point: Point, id: number, touch: boolean) => {
      clear();
      let element = event.target instanceof Element ? event.target : null;
      while (element && !(element instanceof HTMLElement)) element = element.parentElement;
      if (!element || !latest.current.start(element, point)) return;
      target = surface?.current ?? null;
      shade = backdrop?.current ?? null;
      drag = { x: point.clientX, y: point.clientY, time: event.timeStamp, id, touch, moved: false, distance: 0 };
    };
    const move = (event: Event, point: Point, id: number, touch: boolean) => {
      if (!drag || drag.touch !== touch || drag.id !== id) return;
      if (latest.current.canTrack?.() === false) { clear(); return; }
      const x = point.clientX - drag.x, y = point.clientY - drag.y;
      const vertical = direction === 'down';
      const distance = vertical ? y : direction === 'left' ? -x : x;
      const sideways = Math.abs(vertical ? x : y);
      if (!drag.moved) {
        if (Math.max(Math.abs(distance), sideways) < 8) return;
        if (distance < sideways * 1.2 || (touch && !event.cancelable)) { clear(); return; }
        drag.moved = true;
      }
      if (event.cancelable) event.preventDefault();
      drag.distance = Math.max(0, distance);
      if (!target) return;
      target.dataset.orbitGestureSurface = '';
      target.dataset.orbitDragging = '';
      const offset = `${drag.distance * (direction === 'left' ? -1 : 1)}px`;
      target.style.setProperty('--orbit-drag-translate', vertical ? `0 ${offset}` : `${offset} 0`);
      const opacity = String(Math.max(0.18, 1 - drag.distance / 230));
      (shade ?? target).style.setProperty('--orbit-drag-shade', opacity);
    };
    const finish = (event: Event, id: number, touch: boolean) => {
      if (!drag || drag.touch !== touch || drag.id !== id) return;
      const accepted = drag.moved && (drag.distance >= dismissDistance
        || drag.distance >= 24 && drag.distance / Math.max(1, event.timeStamp - drag.time) >= 0.55);
      if (drag.moved) {
        if (touch && event.cancelable) event.preventDefault();
        const stopClick = (click: MouseEvent) => { click.preventDefault(); click.stopImmediatePropagation(); };
        document.addEventListener('click', stopClick, { capture: true, once: true });
        setTimeout(() => document.removeEventListener('click', stopClick, true), 0);
      }
      clear();
      if (accepted) latest.current.complete();
    };
    const touchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) { clear(); return; }
      const point = event.touches[0];
      begin(event, point, point.identifier, true);
    };
    const touchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) { clear(); return; }
      const point = event.touches[0];
      move(event, point, point.identifier, true);
    };
    const touchEnd = (event: TouchEvent) => {
      for (const point of event.changedTouches) finish(event, point.identifier, true);
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' && event.isPrimary && event.button === 0) begin(event, event, event.pointerId, false);
    };
    const pointerMove = (event: PointerEvent) => move(event, event, event.pointerId, false);
    const pointerUp = (event: PointerEvent) => finish(event, event.pointerId, false);
    document.addEventListener('touchstart', touchStart, { passive: true });
    document.addEventListener('touchmove', touchMove, { passive: false });
    document.addEventListener('touchend', touchEnd, { passive: false });
    document.addEventListener('touchcancel', clear);
    document.addEventListener('pointerdown', pointerDown);
    document.addEventListener('pointermove', pointerMove);
    document.addEventListener('pointerup', pointerUp);
    document.addEventListener('pointercancel', clear);
    window.addEventListener('blur', clear);
    return () => {
      clear();
      document.removeEventListener('touchstart', touchStart);
      document.removeEventListener('touchmove', touchMove);
      document.removeEventListener('touchend', touchEnd);
      document.removeEventListener('touchcancel', clear);
      document.removeEventListener('pointerdown', pointerDown);
      document.removeEventListener('pointermove', pointerMove);
      document.removeEventListener('pointerup', pointerUp);
      document.removeEventListener('pointercancel', clear);
      window.removeEventListener('blur', clear);
    };
  }, [options.enabled, options.direction, options.surface, options.backdrop]);
}

export function useSheetSwipeDismiss({ open, surface, layer, backdrop, dismiss, blocked, dismissible = true, fullscreen = false }: {
  open: boolean; surface: RefObject<HTMLElement>; layer?: RefObject<HTMLElement>;
  backdrop?: RefObject<HTMLElement>; dismiss: () => void; blocked?: () => boolean;
  dismissible?: boolean; fullscreen?: boolean;
}) {
  const mobile = useMobileLayout();
  const available = () => !!surface.current && isTopOverlay(layer?.current ?? surface.current)
    && !blocked?.() && (!fullscreen || (window.visualViewport?.scale ?? 1) <= 1.01);
  useDrag({
    enabled: open && mobile && dismissible, direction: 'down', surface, backdrop,
    start: target => available() && !!surface.current?.contains(target) && !target.closest(`${editable},${control}`)
      && (!!target.closest('header,[data-orbit-sheet-handle],.modal-head') || !scrollsFrom(target, surface.current, 'y'))
      && !window.getSelection()?.toString(),
    canTrack: available,
    complete: () => {
      const active = document.activeElement;
      const viewport = window.visualViewport;
      if (active instanceof HTMLElement && surface.current?.contains(active) && active.matches(editable)
        && viewport && window.innerHeight - viewport.height > 100) {
        active.blur();
        return;
      }
      dismiss();
    },
  });
}

export function useDrawerSwipe({ open, side, surface, layer, backdrop, dismiss, reveal }: {
  open: boolean; side: 'left' | 'right'; surface?: RefObject<HTMLElement>; layer?: RefObject<HTMLElement>;
  backdrop?: RefObject<HTMLElement>; dismiss: () => void; reveal?: () => void;
}) {
  useDrag({
    enabled: open || !!reveal, direction: open ? side : 'left', surface: open ? surface : undefined, backdrop,
    start: (target, point) => {
      if (target.closest(`${editable},[data-no-drawer-gesture]`) || scrollsFrom(target, surface?.current ?? null, 'x')) return false;
      if (open) return !!surface?.current?.contains(target) && isTopOverlay(layer?.current ?? surface.current);
      if (target.closest(control)) return false;
      return point.clientX >= window.innerWidth - edgeWidth && !hasOpenOverlay() && !!target.closest('.app-shell');
    },
    complete: open ? dismiss : () => reveal?.(),
  });
}

export function useEdgeBack(surface: RefObject<HTMLElement>, enabled = true, startArea: 'edge' | 'left-half' = 'edge') {
  const mobile = useMobileLayout();
  const wide = startArea === 'left-half';
  useDrag({
    enabled: mobile && enabled, direction: 'right', surface,
    start: (target, point) => point.clientX <= (wide ? window.innerWidth / 2 : edgeWidth) && !!surface.current?.contains(target) && !hasOpenOverlay()
      && !target.closest(`${editable},select,[data-no-edge-back]`) && !window.getSelection()?.toString()
      && !scrollsFrom(target, surface.current, 'x', wide),
    canTrack: () => !hasOpenOverlay(),
    complete: handleOrbitBack,
  });
}
