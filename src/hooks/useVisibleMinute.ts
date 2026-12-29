import { useCallback, useLayoutEffect, useState } from 'react';

/** One wall-clock sample per visible minute. Interaction can precede the next tick after sleep. */
export function useVisibleMinute(active: boolean) {
  const [now, setNow] = useState(() => new Date());
  const sample = useCallback(() => {
    const current = new Date();
    setNow(current);
    return current;
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const refresh = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const current = sample();
      timer = window.setTimeout(refresh, 60_000 - current.getTime() % 60_000);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, sample]);

  return { now, sample };
}
