import { useLayoutEffect, useRef, type RefObject } from 'react';

type BackResult = 'handled' | 'exit';
type BackSource = 'system' | 'gesture';
type Overlay = { element: RefObject<HTMLElement>; close: () => void };
const overlays: Overlay[] = [];
let settingsBack: (() => void) | undefined;

declare global {
  interface Window {
    __orbitHandleBack?: (source?: BackSource) => BackResult;
  }
}

function topOverlay() {
  // Native dialogs live in the browser's top layer, above ordinary portals.
  const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
  const candidates = dialog ? overlays.filter(entry => dialog.contains(entry.element.current)) : overlays;
  return candidates.at(-1);
}

export function hasOpenOverlay() {
  return !!(overlays.length || document.querySelector('dialog[open]'));
}

export function isTopOverlay(element: HTMLElement) {
  return topOverlay()?.element.current === element;
}

export function useOverlayBackStack(open: boolean, element: RefObject<HTMLElement>, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    if (!open) return;
    const entry = { element, close: () => latest.current() };
    overlays.push(entry);
    return () => { overlays.splice(overlays.indexOf(entry), 1); };
  }, [element, open]);
}

export function useSettingsBack(close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    const closeSettings = () => latest.current();
    settingsBack = closeSettings;
    return () => { if (settingsBack === closeSettings) settingsBack = undefined; };
  }, []);
}

export function useOrbitBackBridge(onPageBack: () => BackResult) {
  const latest = useRef(onPageBack);
  latest.current = onPageBack;
  useLayoutEffect(() => {
    const handleBack = (source: BackSource = 'system'): BackResult => {
      if (source === 'system' && document.querySelector('[data-orbit-exiting]')) return 'handled';
      const overlay = topOverlay();
      if (overlay) {
        overlay.close();
        return 'handled';
      }
      const native = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
      if (native) {
        if (native.getAttribute('aria-busy') !== 'true') {
          if (typeof native.requestClose === 'function') native.requestClose();
          else if (native.dispatchEvent(new Event('cancel', { cancelable: true }))) native.close();
        }
        return 'handled';
      }
      if (settingsBack) {
        settingsBack();
        return 'handled';
      }
      return latest.current();
    };
    window.__orbitHandleBack = handleBack;
    return () => { if (window.__orbitHandleBack === handleBack) delete window.__orbitHandleBack; };
  }, []);
}

export function handleOrbitBack(source: BackSource = 'system') {
  return window.__orbitHandleBack?.(source);
}
