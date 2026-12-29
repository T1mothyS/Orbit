import { useEffect } from 'react';

// Only mount for a failed GET. Never replay a submission on reconnect.
export function useReconnectRead(failed: boolean, read: () => Promise<void>) {
  useEffect(() => {
    if (!failed) return;
    let pending = false;
    function stop() {
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', retry);
    }
    function retry() {
      if (!pending || document.visibilityState !== 'visible' || !navigator.onLine) return;
      stop();
      void read();
    }
    function online() {
      pending = true;
      retry();
    }
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', retry);
    return stop;
  }, [failed, read]);
}
