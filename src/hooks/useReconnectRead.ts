import { useEffect } from 'react';

// Only mount for a failed GET. Never replay a submission on reconnect.
export function useReconnectRead(failed: boolean, read: () => Promise<void>) {
  useEffect(() => {
    if (!failed) return;
    function retry() {
      if (document.visibilityState === 'visible') void read();
    }
    window.addEventListener('online', retry, { once: true });
    return () => window.removeEventListener('online', retry);
  }, [failed, read]);
}
