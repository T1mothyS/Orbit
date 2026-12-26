/** Single application owner for Orbit login state; credentials never enter feature stores. */
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clearAccountComposerDrafts } from '../utils/composer-draft';
import { androidLogout } from '../services/android-bridge';
import { createSession, getStoredAuthHeaders, identifySession, sendRegistrationCode, sessionRejected, TOKEN_KEY, type User } from '../services/session';

export { getStoredAuthHeaders, type User };
interface AuthState { user: User | null; token: string | null; isLoading: boolean; isAuthenticated: boolean }
interface AuthContextValue extends AuthState {
  notice: string;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, code: string, invite_code: string) => Promise<void>;
  sendRegisterCode: (email: string, password: string, invite_code: string) => Promise<void>;
  logout: () => void;
  endSession: (notice?: string) => void;
  checkAuth: () => Promise<void>;
  authHeaders: () => Record<string, string>;
}
const AuthContext = createContext<AuthContextValue | null>(null);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(() => ({ user: null, token: localStorage.getItem(TOKEN_KEY), isLoading: true, isAuthenticated: false }));
  const current = useRef(state), revision = useRef(0);
  const validationRequest = useRef<AbortController>(), loginRequest = useRef<AbortController>(), codeRequest = useRef<AbortController>();
  const [notice, setNotice] = useState('');
  const commit = useCallback((next: AuthState) => { current.current = next; setState(next); }, []);
  const endSession = useCallback((message = '') => {
    revision.current++;
    // Prevent a late identity response from renewing a Tools cookie after logout.
    validationRequest.current?.abort(); loginRequest.current?.abort(); codeRequest.current?.abort();
    androidLogout();
    if (current.current.user?.id) clearAccountComposerDrafts(current.current.user.id);
    localStorage.removeItem(TOKEN_KEY);
    setNotice(message);
    commit({ user: null, token: null, isLoading: false, isAuthenticated: false });
  }, [commit]);
  const checkAuth = useCallback(async () => {
    const token = localStorage.getItem(TOKEN_KEY), request = ++revision.current;
    validationRequest.current?.abort();
    const controller = new AbortController(); validationRequest.current = controller;
    if (current.current.token !== token) {
      loginRequest.current?.abort(); codeRequest.current?.abort();
      if (current.current.user?.id) clearAccountComposerDrafts(current.current.user.id);
      commit({ user: null, token, isLoading: !!token, isAuthenticated: false });
    }
    if (!token) { commit({ user: null, token: null, isLoading: false, isAuthenticated: false }); return; }
    const active = () => revision.current === request && localStorage.getItem(TOKEN_KEY) === token;
    try {
      const user = await identifySession(token, controller.signal);
      if (!active()) return;
      if (current.current.user && current.current.user.id !== user.id) {
        // A still-active credential cannot move an existing surface to another account.
        endSession('账号信息已变化，请重新登录。');
        return;
      }
      commit({ user, token, isLoading: false, isAuthenticated: true });
    } catch (error) {
      if (!active()) return;
      if (sessionRejected(error, 'me')) endSession('登录状态已失效，请重新登录。');
      else commit({ ...current.current, token, isLoading: false });
    }
  }, [commit, endSession]);
  useEffect(() => {
    void checkAuth();
    const storage = (event: StorageEvent) => { if (event.key === TOKEN_KEY || event.key === null) void checkAuth(); };
    const focus = () => { if (localStorage.getItem(TOKEN_KEY) && !loginRequest.current) void checkAuth(); };
    window.addEventListener('storage', storage); window.addEventListener('focus', focus);
    return () => { revision.current++; validationRequest.current?.abort(); loginRequest.current?.abort(); codeRequest.current?.abort(); window.removeEventListener('storage', storage); window.removeEventListener('focus', focus); };
  }, [checkAuth]);
  const authenticate = useCallback(async (url: '/api/auth/login' | '/api/auth/register', body: Record<string, string>) => {
    const request = ++revision.current, previous = localStorage.getItem(TOKEN_KEY);
    validationRequest.current?.abort(); loginRequest.current?.abort(); codeRequest.current?.abort();
    const controller = new AbortController(); loginRequest.current = controller;
    try {
      const data = await createSession(url, body, controller.signal);
      if (request !== revision.current || previous !== localStorage.getItem(TOKEN_KEY)) throw new Error('登录状态已变化，请重试。');
      if (current.current.user?.id !== data.user.id) {
        if (current.current.user?.id) clearAccountComposerDrafts(current.current.user.id);
      }
      localStorage.setItem(TOKEN_KEY, data.token);
      setNotice(''); commit({ user: data.user, token: data.token, isLoading: false, isAuthenticated: true });
    } finally { if (loginRequest.current === controller) loginRequest.current = undefined; }
  }, [commit]);
  const login = useCallback((email: string, password: string) => authenticate('/api/auth/login', { email, password }), [authenticate]);
  const register = useCallback((email: string, password: string, code: string, invite_code: string) => authenticate('/api/auth/register', { email, password, code, invite_code }), [authenticate]);
  const sendRegisterCode = useCallback(async (email: string, password: string, invite_code: string) => {
    codeRequest.current?.abort();
    const controller = new AbortController(); codeRequest.current = controller;
    try { await sendRegistrationCode({ email, password, invite_code }, controller.signal); }
    finally { if (codeRequest.current === controller) codeRequest.current = undefined; }
  }, []);
  const logout = useCallback(() => {
    void fetch('/api/auth/logout', { method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', keepalive: true }).catch(() => undefined);
    endSession();
  }, [endSession]);
  const authHeaders = useCallback(getStoredAuthHeaders, []);
  const value = useMemo(() => ({ ...state, notice, login, register, sendRegisterCode, logout, endSession, checkAuth, authHeaders }), [state, notice, login, register, sendRegisterCode, logout, endSession, checkAuth, authHeaders]);
  return createElement(AuthContext.Provider, { value }, children);
}
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth requires the application AuthProvider.');
  return context;
}
