import { createContext, type CSSProperties } from 'react';

export const OverlayDepth = createContext(0);

export function depthAboveOverlay(element: Element | null | undefined) {
  const parent = element?.closest<HTMLElement>('[data-orbit-overlay-depth]');
  return parent ? Number(parent.dataset.orbitOverlayDepth) + 1 : 0;
}

export function overlayDepthProps(depth: number) {
  return {
    'data-orbit-overlay-depth': depth,
    style: { '--orbit-overlay-depth': depth } as CSSProperties,
  };
}
