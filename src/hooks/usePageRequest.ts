import { useLayoutEffect, useMemo } from 'react';
import { accountRequest } from '../services/session';
import { useAuth } from './useAuth';

/** A feature owns only the requests it started. Recreate the lifetime on an effect replay. */
export function usePageRequest(transport: typeof fetch = fetch) {
  const { token } = useAuth();
  const owner = useMemo(() => {
    let request: ReturnType<typeof accountRequest> | undefined;
    function active() {
      if (!request) throw new DOMException('页面已关闭', 'AbortError');
      return request;
    }
    const fetcher = Object.assign((input: string, init: RequestInit) => active()(input, init), {
      assertCurrent: () => active().assertCurrent(),
    });
    function open() {
      const controller = new AbortController();
      request = accountRequest(token, controller.signal, transport);
      return () => {
        request = undefined;
        controller.abort();
      };
    }
    return { fetcher, open };
  }, [token, transport]);
  useLayoutEffect(owner.open, [owner]);
  return owner.fetcher;
}
