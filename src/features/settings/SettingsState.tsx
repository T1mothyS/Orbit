import { createContext,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { accountRequest, sessionHeaders } from '../../services/session';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { useAuth } from '../../hooks/useAuth';
import { useUnsavedContext } from '../../hooks/useUnsavedContext';
import { ConfirmDialog, useToast } from '../../ui';
import { ContextStore,NotificationStore } from './state';

const SettingsState = createContext<ReturnType<typeof createState> | null>(null);
function createState(token: string | null, signal: AbortSignal) {
  const headers = sessionHeaders(token), request = accountRequest(token, signal);
  return {
    context: new ContextStore(headers, request, signal),
    notifications: new NotificationStore(headers, request, signal),
    request, authHeaders: () => ({ ...headers }),
  };
}
export function SettingsStateProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth();
  const [owner] = useState(() => { const controller = new AbortController(); return { controller, ...createState(token, controller.signal) }; });
  // StrictMode replays effects; the request lifetime is reset by a fresh account mount.
  useEffect(() => () => { queueMicrotask(() => { if (!mounted.current) owner.controller.abort(); }); }, [owner]);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return <SettingsState.Provider value={owner}><SettingsGuard>{children}</SettingsGuard></SettingsState.Provider>;
}
export function useSettingsState() { const owner = useContext(SettingsState); if (!owner) throw new Error('Settings must be inside its account-scoped parent.'); return owner; }
export function useContextState() { const owner = useSettingsState().context; return { ...useSyncExternalStore(owner.subscribe, owner.snapshot), owner }; }
export function useNotificationState() { const owner = useSettingsState().notifications; return { ...useSyncExternalStore(owner.subscribe, owner.snapshot), owner }; }

// URLs pasted from a provider can embed credentials in userinfo, a query or a fragment.
export function sensitiveEndpoint(value: string, baseline: string) {
  return value.trim() !== baseline.trim() && /[@?#]/.test(value);
}

const DirtyRegistry = createContext<(id: string, dirty: boolean) => void>(() => undefined);
const SettingsHasDraft = createContext(false);
export function useSettingsHasDraft() { return useContext(SettingsHasDraft); }
function SettingsGuard({ children }: { children: ReactNode }) {
  const context = useContextState(), notification = useNotificationState();
  const { user } = useAuth();
  const notificationDirty = notification.owner.dirty(user?.email);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const register = useCallback((id: string, value: boolean) => setDirty(current => current[id] === value ? current : { ...current, [id]: value }), []);
  const hasDraft = context.owner.dirty() || notificationDirty || Object.values(dirty).some(Boolean);
  const [pending, setPending] = useState<{ description: string; proceed: () => void; tabList?: Element | null } | null>(null);
  // A pending POP remembers a distance from the entry that opened the
  // dialog. An allowed move within Settings makes that distance obsolete.
  const location = useLocation();
  useLayoutEffect(() => { setPending(null); }, [location]);
  const sensitive = Object.keys(dirty).some(key => key.startsWith('credential:') && dirty[key]);
  const internalPath = (path: string) => path === '/settings' || path.startsWith('/settings/');
  useUnsavedContext(hasDraft, path => !sensitive && internalPath(path), (path, proceed) => {
    if (pending) return;
    const internal = internalPath(path);
    if (internal && !sensitive) return proceed();
    const sections = [context.owner.dirty('profile') && '个人资料', context.owner.dirty('report') && '日报个性化',
      notificationDirty && '通知设置', dirty['ai-connection'] && 'API 连接', dirty['ai-pricing'] && '用量与定价', dirty['mail'] && '邮箱', dirty['ai-key'] && '个人 API',
      sensitive && '凭据', Object.keys(dirty).some(k => dirty[k] && !k.startsWith('credential:') && !['ai-connection','ai-pricing','mail','ai-key'].includes(k)) && '其他设置'].filter(Boolean).join('、');
    // Tabs activate on focus. Restoring the blocked tab would request the same navigation again.
    const tabList = document.activeElement?.closest('[role="tab"]')?.closest('[role="tablist"]');
    setPending({ proceed, tabList, description: internal
      ? '返回或切换分区会清除刚输入的凭据，其他草稿会保留。'
      : '返回主应用会丢弃以下未保存的修改：' + sections + '。' });
  });
  return <DirtyRegistry.Provider value={register}><SettingsHasDraft.Provider value={hasDraft}>{children}
    {pending && <ConfirmDialog open className="oui-discard" title="放弃未保存的修改？" description={pending.description}
      returnFocus={pending.tabList ? () => pending.tabList?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? false : undefined}
      cancelLabel="继续编辑" confirmLabel="放弃修改" onOpenChange={() => setPending(null)}
      onConfirm={() => { setPending(null); pending.proceed(); }} />}
  </SettingsHasDraft.Provider></DirtyRegistry.Provider>;
}
export function useSettingsDirty(id: string, dirty: boolean) {
  const register = useContext(DirtyRegistry);
  useLayoutEffect(() => { register(id, dirty); return () => register(id, false); }, [id, dirty, register]);
}
const Activity = createContext(true);
export function SettingsActivity({ active, children }: { active: boolean; children: ReactNode }) { return <Activity.Provider value={active}>{children}</Activity.Provider>; }
export function useSettingsActive() { return useContext(Activity); }
// The shared store also has a subscriber outside the active category (the
// draft guard). Only a visible preferences view should initiate a new GET.
export function useNotificationView() {
  const state = useNotificationState(), active = useSettingsActive();
  const { owner, lastRead, readRequired, loading, pending } = state;
  useEffect(() => { if (active) void owner.ensure(); }, [active, owner]);
  const retry = useCallback(async () => { await owner.reload(); }, [owner]);
  useReconnectRead(active && readRequired && !loading && pending === 0, retry);
  const stale = readRequired && lastRead ? `上次读取于${lastRead.toLocaleString('zh-CN', { hour12: false })}。` : '';
  return { ...state, stale, retry };
}

/** Local request lifetime ends on category exit; credentials remain captured by the parent. */
export function useSettingsRequest() {
  const { request } = useSettingsState(), active = useSettingsActive();
  const lifetime = useRef(new AbortController());
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; if (!active) controller.abort(); return () => controller.abort(); }, [active]);
  return useMemo(() => {
    const scoped: typeof fetch = async (input, init = {}) => {
      const signal = lifetime.current.signal;
      signal.throwIfAborted();
      const response = await request(input, { ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
      signal.throwIfAborted();
      return response;
    };
    // JSON can finish after the response headers arrive and the user switches accounts.
    return Object.assign(scoped, { assertCurrent() {
      lifetime.current.signal.throwIfAborted();
      request.assertCurrent();
    } });
  }, [request]);
}
export function useClearSensitive(clear: () => void) {
  const active = useSettingsActive(), latest = useRef(clear); latest.current = clear;
  useEffect(() => { if (!active) latest.current(); }, [active]);
}
export function useSettingsFeedback(successId?: string) {
  const toast = useToast(), active = useSettingsActive();
  const current = useRef({ toast, active }); current.current = { toast, active };
  return useMemo(() => ({
    dismissSuccess: () => { if (successId) current.current.toast.dismiss(successId); },
    success: (title: string) => { if (current.current.active) current.current.toast.show({ id: successId, title }); },
    warning: (title: string) => { if (current.current.active) current.current.toast.show({ title, tone: 'warning' }); },
    error: (title: string) => { if (current.current.active) current.current.toast.show({ title, tone: 'danger' }); },
  }), [successId]);
}
