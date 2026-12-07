import { useEffect, useSyncExternalStore } from 'react';

const mobileQuery = '(max-width: 767px)';
function subscribeMobile(update: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}

export function useMobileLayout() {
  return useSyncExternalStore(subscribeMobile, () => window.matchMedia(mobileQuery).matches, () => false);
}

export function useVisualViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    const update = () => {
      const android = root.dataset.orbitAndroid === 'true';
      const height = viewport?.height ?? window.innerHeight;
      root.style.setProperty('--orbit-vv-height', `${android ? Math.min(window.innerHeight, height) : height}px`);
      root.style.setProperty('--orbit-vv-offset-top', `${android ? 0 : viewport?.offsetTop ?? 0}px`);
    };
    update();
    window.addEventListener('resize', update);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      root.style.removeProperty('--orbit-vv-height');
      root.style.removeProperty('--orbit-vv-offset-top');
    };
  }, []);
}
