import { createContext,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ReactNode } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useUnsavedContext } from '../../hooks/useUnsavedContext';
import { ConfirmDialog, useToast } from '../../ui';
import { ContextStore,NotificationStore } from './state';

const SettingsState = createContext<ReturnType<typeof createState> | null>(null);
function createState(headers: Record<string, string>, signal: AbortSignal) {
  const request: typeof fetch = async (input, init = {}) => {
    signal.throwIfAborted();
    const captured = new Headers(init.headers); for (const [name, value] of Object.entries(headers)) captured.set(name, value);
    const response = await fetch(input, { ...init, headers: captured, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
    signal.throwIfAborted(); return response;
  };
  return { context: new ContextStore(headers, request), notifications: new NotificationStore(headers, request), request, authHeaders: () => headers };
}
export function SettingsStateProvider({ children }: { children: ReactNode }) {
  const { authHeaders } = useAuth();
  const [owner] = useState(() => { const controller = new AbortController(); return { controller, ...createState(authHeaders(), controller.signal) }; });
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
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const register = useCallback((id: string, value: boolean) => setDirty(current => current[id] === value ? current : { ...current, [id]: value }), []);
  const hasDraft = context.owner.dirty() || notification.owner.dirty() || Object.values(dirty).some(Boolean);
  const [pending, setPending] = useState<{ description: string; proceed: () => void; tabList?: Element | null } | null>(null);
  const sensitive = Object.keys(dirty).some(key => key.startsWith('credential:') && dirty[key]);
  useUnsavedContext(hasDraft, (path, proceed) => {
    if (pending) return;
    const internal = path === '/settings' || path.startsWith('/settings/');
    if (internal && !sensitive) return proceed();
    const sections = [context.owner.dirty('profile') && '个人资料', context.owner.dirty('report') && '日报个性化',
      notification.owner.dirty() && '通知设置', dirty['ai-connection'] && 'API 连接', dirty['ai-pricing'] && '用量与定价', dirty['mail'] && '邮箱', dirty['ai-key'] && '个人 API',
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
/** Local request lifetime ends on category exit; credentials remain captured by the parent. */
export function useSettingsRequest(): typeof fetch {
  const { request } = useSettingsState(), active = useSettingsActive();
  const lifetime = useRef(new AbortController());
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; if (!active) controller.abort(); return () => controller.abort(); }, [active]);
  return useCallback(async (input, init = {}) => {
    const signal = lifetime.current.signal; signal.throwIfAborted();
    const response = await request(input, { ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
    signal.throwIfAborted(); return response;
  }, [request]);
}
export function useClearSensitive(clear: () => void) {
  const active = useSettingsActive(), latest = useRef(clear); latest.current = clear;
  useEffect(() => { if (!active) latest.current(); }, [active]);
}
export function useSettingsFeedback() {
  const toast = useToast(), active = useSettingsActive();
  const current = useRef({ toast, active }); current.current = { toast, active };
  return useMemo(() => ({
    success: (title: string) => { if (current.current.active) current.current.toast.show({ title }); },
    warning: (title: string) => { if (current.current.active) current.current.toast.show({ title, tone: 'warning' }); },
    error: (title: string) => { if (current.current.active) current.current.toast.show({ title, tone: 'danger' }); },
  }), []);
}
