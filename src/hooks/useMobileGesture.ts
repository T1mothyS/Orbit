import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react';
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
  complete: () => void; canTrack?: () => boolean; canExit?: () => boolean;
  commitExit?: Direction; resetKey?: string;
};

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const RouteMotion = createContext<{ key: string; direction?: 'push' | 'pop' }>({ key: '' });

export function useRouteArrival(surface: RefObject<HTMLElement>) {
  const { key, direction } = useContext(RouteMotion);
  useLayoutEffect(() => {
    const page = surface.current;
    if (!page || !direction || reducedMotion()) return;
    page.dataset.orbitArriving = direction;
    const clear = () => { delete page.dataset.orbitArriving; };
    const arrival = page.getAnimations().find(
      animation => animation instanceof CSSAnimation && animation.animationName === 'orbit-route-arrive'
    );
    if (!arrival) {
      clear();
      return;
    }
    // A cancelled previous arrival can still dispatch events on this same surface.
    arrival.addEventListener('finish', clear);
    arrival.addEventListener('cancel', clear);
    return () => {
      arrival.removeEventListener('finish', clear);
      arrival.removeEventListener('cancel', clear);
      if (page.hasAttribute('data-orbit-arriving')) {
        clear();
        // Resolve the removal before the next route applies the same CSS animation name.
        page.getAnimations();
      }
    };
  }, [direction, key, surface]);
}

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
  useLayoutEffect(() => {
    if (!options.enabled) return;
    const { direction, surface, backdrop, commitExit } = options;
    let drag: { x: number; y: number; time: number; id: number; touch: boolean; moved: boolean; distance: number } | undefined;
    let target: HTMLElement | null = null;
    let shade: HTMLElement | null = null;
    let stopWaiting: (() => void) | undefined;
    // A queued transitionend can belong to a previous gesture on this same node.
    const translations = (page: HTMLElement) => page.getAnimations().filter(animation => {
      const effect = animation.effect;
      return animation instanceof CSSTransition && animation.transitionProperty === 'translate'
        && effect instanceof KeyframeEffect && effect.target === page && !effect.pseudoElement;
    });
    const waitForTranslate = (page: HTMLElement, previous: Animation[], timeout: number, done: () => void) => {
      const exiting = page.hasAttribute('data-orbit-exiting');
      const active = translations(page);
      const animation = active[0];
      if (active.length !== 1 || previous.includes(animation) || animation.playState !== 'running'
        || !animation.effect || !Number.isFinite(animation.currentTime) || animation.playbackRate <= 0) return clear();
      const effect = animation.effect;
      const { endTime: end, activeDuration } = effect.getComputedTiming();
      if (typeof animation.currentTime !== 'number' || animation.currentTime < 0 || !(Number(activeDuration) > 0)) return clear();
      if (typeof end !== 'number' || !Number.isFinite(end) || end <= animation.currentTime) return clear();

      const deadline = performance.now() + Math.max(timeout * 4, end + timeout);
      const stop = () => {
        window.clearTimeout(timer);
        animation.removeEventListener('finish', check);
        animation.removeEventListener('cancel', abort);
        stopWaiting = undefined;
      };
      const abort = () => { if (stopWaiting === stop) clear(); };
      const check = (event?: Event) => {
        if (stopWaiting !== stop) return;
        if (!page.isConnected || surface?.current !== page || target !== page
          || !(exiting ? page.hasAttribute('data-orbit-exiting') : page.hasAttribute('data-orbit-returning'))) return clear();
        // A completed transition may already have disappeared from getAnimations().
        const current = translations(page);
        if (current.some(other => other !== animation) || animation.effect !== effect
          || !(effect instanceof KeyframeEffect) || effect.target !== page || effect.pseudoElement
          || effect.getComputedTiming().endTime !== end || animation.playbackRate <= 0) return clear();
        const time = animation.currentTime;
        if (animation.playState === 'finished' && typeof time === 'number' && Number.isFinite(time) && time >= end - 0.01) {
          // Allow the browser to deliver the native completion before the watchdog takes over.
          if (!event && performance.now() < deadline) {
            timer = window.setTimeout(check, 50);
            return;
          }
          stop();
          done();
        } else if (animation.playState === 'running' && current.includes(animation) && performance.now() < deadline) {
          window.clearTimeout(timer);
          timer = window.setTimeout(check, 50);
        } else clear();
      };
      let timer = window.setTimeout(check, timeout);
      stopWaiting = stop;
      animation.addEventListener('finish', check);
      animation.addEventListener('cancel', abort);
    };
    const clear = () => {
      stopWaiting?.();
      if (target) {
        delete target.dataset.orbitDragging;
        delete target.dataset.orbitGestureSurface;
        delete target.dataset.orbitExiting;
        delete target.dataset.orbitReturning;
        delete target.dataset.orbitReady;
        target.style.removeProperty('--orbit-drag-translate');
        target.style.removeProperty('--orbit-drag-progress');
      }
      if (shade) {
        delete shade.dataset.orbitGestureShade;
        shade.style.removeProperty('--orbit-drag-progress');
        shade.style.removeProperty('--orbit-drag-shade');
      }
      drag = undefined;
      target = shade = null;
    };
    const settle = () => {
      drag = undefined;
      if (!target?.hasAttribute('data-orbit-dragging') || reducedMotion()) { clear(); return; }
      const previous = translations(target);
      delete target.dataset.orbitDragging;
      delete target.dataset.orbitReady;
      target.dataset.orbitReturning = '';
      target.style.removeProperty('--orbit-drag-translate');
      target.style.removeProperty('--orbit-drag-progress');
      if (shade) {
        shade.dataset.orbitGestureShade = 'returning';
        shade.style.removeProperty('--orbit-drag-progress');
        shade.style.removeProperty('--orbit-drag-shade');
      }
      waitForTranslate(target, previous, 300, clear);
    };
    const begin = (event: Event, point: Point, id: number, touch: boolean) => {
      if (target?.hasAttribute('data-orbit-exiting')) return;
      let element = event.target instanceof Element ? event.target : null;
      while (element && !(element instanceof HTMLElement)) element = element.parentElement;
      if (!element || !latest.current.start(element, point)) return;
      clear();
      target = surface?.current ?? null;
      shade = backdrop?.current ?? target;
      drag = { x: point.clientX, y: point.clientY, time: event.timeStamp, id, touch, moved: false, distance: 0 };
    };
    const move = (event: Event, point: Point, id: number, touch: boolean) => {
      if (!drag || drag.touch !== touch || drag.id !== id) return;
      if (latest.current.canTrack?.() === false) { settle(); return; }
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
      if (!target || reducedMotion()) return;
      target.dataset.orbitGestureSurface = '';
      target.dataset.orbitDragging = '';
      const offset = `${drag.distance * (direction === 'left' ? -1 : 1)}px`;
      target.style.setProperty('--orbit-drag-translate', vertical ? `0 ${offset}` : `${offset} 0`);
      target.toggleAttribute('data-orbit-ready', drag.distance >= dismissDistance);
      if (shade) {
        shade.dataset.orbitGestureShade = 'dragging';
        const travel = target.hasAttribute('data-orbit-edge-page') ? window.innerWidth
          : vertical ? target.offsetHeight : target.offsetWidth;
        const progress = Math.min(1, drag.distance / Math.max(1, travel));
        target.style.setProperty('--orbit-drag-progress', String(progress));
        shade.style.setProperty('--orbit-drag-progress', String(progress));
        shade.style.setProperty('--orbit-drag-shade', String(1 - progress));
      }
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
      if (!accepted || latest.current.canTrack?.() === false) { settle(); return; }
      if (!target || !commitExit || reducedMotion() || latest.current.canExit?.() === false) {
        clear();
        latest.current.complete();
        return;
      }
      const page = target;
      // Commit the last dragged position before changing the destination and enabling transitions.
      const previous = translations(page);
      const rect = page.getBoundingClientRect();
      const travel = direction === 'down' ? rect.height : rect.width;
      const offset = getComputedStyle(page).translate.split(' ')[direction === 'down' ? 1 : 0];
      const atDestination = travel > 0 && offset === `${direction === 'left' ? -travel : travel}px`;
      drag = undefined;
      delete page.dataset.orbitDragging;
      page.dataset.orbitExiting = commitExit;
      page.style.setProperty('--orbit-drag-progress', '1');
      if (shade) {
        shade.dataset.orbitGestureShade = 'exiting';
        shade.style.setProperty('--orbit-drag-progress', '1');
        shade.style.setProperty('--orbit-drag-shade', '0');
      }
      const completeExit = () => {
        // Leave the surface offscreen until React commits the navigation or overlay dismissal.
        if (latest.current.canTrack?.() === false || latest.current.canExit?.() === false) {
          clear();
          if (latest.current.canTrack?.() !== false) latest.current.complete();
          return;
        }
        const timer = window.setTimeout(clear, 240);
        stopWaiting = () => { window.clearTimeout(timer); stopWaiting = undefined; };
        latest.current.complete();
      };
      // An exact full-distance drag can have no remaining translate to animate.
      if (atDestination && page.isConnected && surface?.current === page && !translations(page).length) completeExit();
      else waitForTranslate(page, previous, 240, completeExit);
    };
    const touchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) { if (drag) settle(); return; }
      const point = event.touches[0];
      begin(event, point, point.identifier, true);
    };
    const touchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) { if (drag) settle(); return; }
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
    const cancel = () => { if (drag) settle(); };
    document.addEventListener('touchcancel', cancel);
    document.addEventListener('pointerdown', pointerDown);
    document.addEventListener('pointermove', pointerMove);
    document.addEventListener('pointerup', pointerUp);
    document.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    return () => {
      clear();
      document.removeEventListener('touchstart', touchStart);
      document.removeEventListener('touchmove', touchMove);
      document.removeEventListener('touchend', touchEnd);
      document.removeEventListener('touchcancel', cancel);
      document.removeEventListener('pointerdown', pointerDown);
      document.removeEventListener('pointermove', pointerMove);
      document.removeEventListener('pointerup', pointerUp);
      document.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
    };
  }, [options.enabled, options.direction, options.surface, options.backdrop, options.commitExit, options.resetKey]);
}

export function useSheetSwipeDismiss({ open, surface, layer, backdrop, dismiss, blocked, canExit, dismissible = true, fullscreen = false }: {
  open: boolean; surface: RefObject<HTMLElement>; layer?: RefObject<HTMLElement>;
  backdrop?: RefObject<HTMLElement>; dismiss: (swiped?: boolean) => void; blocked?: () => boolean; canExit?: () => boolean;
  dismissible?: boolean; fullscreen?: boolean;
}) {
  const mobile = useMobileLayout();
  const available = () => !!surface.current && isTopOverlay(layer?.current ?? surface.current)
    && !blocked?.() && (!fullscreen || (window.visualViewport?.scale ?? 1) <= 1.01);
  const keyboardOpen = () => document.activeElement instanceof HTMLElement && surface.current?.contains(document.activeElement)
    && document.activeElement.matches(editable) && window.innerHeight - (window.visualViewport?.height ?? window.innerHeight) > 100;
  useDrag({
    enabled: open && mobile && dismissible, direction: 'down', commitExit: 'down', surface, backdrop,
    start: target => available() && !!surface.current?.contains(target) && !target.closest(`${editable},${control}`)
      && (!!target.closest('header,[data-orbit-sheet-handle],.modal-head') || !scrollsFrom(target, surface.current, 'y'))
      && !window.getSelection()?.toString(),
    canTrack: available,
    canExit: () => !keyboardOpen() && canExit?.() !== false,
    complete: () => {
      if (keyboardOpen()) (document.activeElement as HTMLElement).blur();
      else dismiss(surface.current?.hasAttribute('data-orbit-exiting'));
    },
  });
}

export function useDrawerSwipe({ open, side, surface, layer, backdrop, dismiss, reveal, canExit }: {
  open: boolean; side: 'left' | 'right'; surface?: RefObject<HTMLElement>; layer?: RefObject<HTMLElement>;
  backdrop?: RefObject<HTMLElement>; dismiss: (swiped?: boolean) => void; reveal?: () => void; canExit?: () => boolean;
}) {
  useDrag({
    enabled: open || !!reveal, direction: open ? side : 'left', surface: open ? surface : undefined, backdrop,
    commitExit: open ? side : undefined, canExit,
    canTrack: open ? () => !!surface?.current && isTopOverlay(layer?.current ?? surface.current) : () => !hasOpenOverlay(),
    start: (target, point) => {
      if (target.closest(`${editable},[data-no-drawer-gesture]`) || scrollsFrom(target, surface?.current ?? null, 'x')) return false;
      if (open) return !!surface?.current?.contains(target) && isTopOverlay(layer?.current ?? surface.current);
      if (target.closest(control)) return false;
      return point.clientX >= window.innerWidth - edgeWidth && !hasOpenOverlay() && !!target.closest('.app-shell');
    },
    complete: open ? () => dismiss(surface?.current?.hasAttribute('data-orbit-exiting')) : () => reveal?.(),
  });
}

export function useEdgeBack(surface: RefObject<HTMLElement>, { enabled = true, wide = false, backdrop, canExit }: {
  enabled?: boolean; wide?: boolean; backdrop: RefObject<HTMLElement>; canExit?: () => boolean;
}) {
  const mobile = useMobileLayout();
  const { key } = useContext(RouteMotion);
  useDrag({
    enabled: mobile && enabled, direction: 'right', commitExit: 'right', surface, backdrop, resetKey: key, canExit,
    start: (target, point) => point.clientX <= (wide ? window.innerWidth / 2 : edgeWidth) && !!surface.current?.contains(target) && !hasOpenOverlay()
      && !target.closest(`${editable},select,[data-no-edge-back]`) && !window.getSelection()?.toString()
      && !scrollsFrom(target, surface.current, 'x', wide),
    canTrack: () => !hasOpenOverlay(),
    complete: () => handleOrbitBack('gesture'),
  });
}
