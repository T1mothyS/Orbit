import { useEffect } from 'react';
import { useAuth } from '../hooks/useAuth';
import { isAndroid } from '../services/android-bridge';
import { watchBrowserNotifications } from '../services/browser-receipts';

export function BrowserNotifications() {
  const { authHeaders, user, token } = useAuth();
  const userId = user?.id;
  useEffect(() => {
    if (isAndroid() || !userId || !token) return;
    const current = () => authHeaders().Authorization === `Bearer ${token}`;
    return watchBrowserNotifications(userId, authHeaders, current);
  }, [authHeaders, userId, token]);
  return null;
}
