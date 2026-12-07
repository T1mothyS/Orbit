import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { BookOpen, ChartNoAxesCombined, HelpCircle, ListTodo, LogOut, Moon, Newspaper, Repeat2, Settings, Shield, Sun, TrendingUp, Wrench } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { APP_CONFIG } from '../config';
import { Button, ConfirmDialog, Drawer, IconButton, Tooltip } from '../ui';
import { AccountAvatar } from './AccountAvatar';
import '../styles/account-menu.css';

const interactive = 'a,button,input,textarea,select,label,[tabindex]:not([tabindex="-1"]),[contenteditable],[draggable="true"],[role="slider"],[data-no-drawer-gesture]';

function eligible(target: EventTarget | null, open: boolean): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const drawer = target.closest('.oui-drawer');
  if (open ? !drawer : !target.closest('.app-shell, .settings-workspace') || document.querySelector('[aria-modal="true"], dialog[open]')) return false;
  if (target.closest(interactive)) return false;
  for (let node: HTMLElement | null = target; node && node !== drawer; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return false;
  }
  return true;
}

function useDrawerSwipe(open: boolean, setOpen: (next: boolean) => void) {
  useEffect(() => {
    let start: { x: number; y: number; id: number } | undefined;
    function begin(target: EventTarget | null, x: number, y: number, id: number) {
      start = eligible(target, open) ? { x, y, id } : undefined;
    }
    function finish(x: number, y: number, id: number) {
      if (start?.id !== id) return;
      const dx = x - start.x, dy = y - start.y;
      start = undefined;
      if ((open ? dx : -dx) >= 48 && Math.abs(dx) > 1.5 * Math.abs(dy) && !window.getSelection()?.toString()) setOpen(!open);
    }
    const pointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' && event.isPrimary && event.button === 0) begin(event.target, event.clientX, event.clientY, event.pointerId);
    };
    const pointerUp = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') finish(event.clientX, event.clientY, event.pointerId);
    };
    const touchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) { start = undefined; return; }
      const touch = event.touches[0];
      begin(event.target, touch.clientX, touch.clientY, touch.identifier);
    };
    const touchEnd = (event: TouchEvent) => {
      for (const touch of event.changedTouches) finish(touch.clientX, touch.clientY, touch.identifier);
    };
    const cancel = () => { start = undefined; };
    document.addEventListener('pointerdown', pointerDown, { passive: true });
    document.addEventListener('pointerup', pointerUp, { passive: true });
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('touchstart', touchStart, { passive: true });
    document.addEventListener('touchend', touchEnd, { passive: true });
    document.addEventListener('touchcancel', cancel);
    return () => {
      document.removeEventListener('pointerdown', pointerDown);
      document.removeEventListener('pointerup', pointerUp);
      document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('touchstart', touchStart);
      document.removeEventListener('touchend', touchEnd);
      document.removeEventListener('touchcancel', cancel);
    };
  }, [open, setOpen]);
}

export function AccountMenu({ theme, onToggleTheme, onOpenSettings, onOpenAdmin, user, onLogout }: {
  theme: string; onToggleTheme: () => void; onOpenSettings?: () => void; onOpenAdmin?: () => void;
  user?: { email: string; role: 'admin' | 'user' } | null; onLogout?: () => void;
}) {
  const navigate = useNavigate(), location = useLocation();
  const [open, setOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 768px)').matches);
  const trigger = useRef<HTMLButtonElement>(null);
  const logoutButton = useRef<HTMLButtonElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const restoreTrigger = useRef(true);
  const changeOpen = useCallback((next: boolean) => {
    if (next) restoreTrigger.current = true;
    setOpen(next);
  }, []);
  useDrawerSwipe(open, changeOpen);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 768px)');
    const update = () => setDesktop(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const go = (to: string) => {
    const from = location.pathname + location.search;
    navigate(to, { state: { settingsReturnTo: from, helpReturnTo: from, importReturnTo: from } });
  };
  const run = (action: () => void) => {
    restoreTrigger.current = false;
    setOpen(false);
    action();
  };
  const withTooltip = (content: string, button: ReactElement) => desktop
    ? <Tooltip content={content} portalContainer={footer}>{button}</Tooltip>
    : button;
  return <>
    <IconButton ref={trigger} label="个人菜单" variant="quiet" data-account-menu-trigger aria-expanded={open} aria-haspopup="dialog"
      onClick={() => changeOpen(true)}><AccountAvatar email={user?.email || 'O'} /></IconButton>
    <Drawer open={open} onOpenChange={changeOpen} title="个人菜单" returnFocus={() => restoreTrigger.current ? trigger.current : false} footer={<div className="account-drawer-footer" ref={footer}>
      <div className="account-drawer-footer-preferences">
        {withTooltip('设置', <IconButton label="设置" onClick={() => run(onOpenSettings || (() => go('/settings')))}>
          <Settings size={19} aria-hidden="true" />
        </IconButton>)}
        {withTooltip(theme === 'light' ? '切换到暗色主题' : '切换到浅色主题', <IconButton label="切换主题" onClick={onToggleTheme}>
          {theme === 'light' ? <Moon size={19} aria-hidden="true" /> : <Sun size={19} aria-hidden="true" />}
        </IconButton>)}
      </div>
      {withTooltip('退出登录', <IconButton ref={logoutButton} label="退出登录" className="account-drawer-logout" aria-haspopup="dialog"
        onClick={() => setConfirmLogout(true)}><LogOut size={19} aria-hidden="true" /></IconButton>)}
    </div>}>
      <div className="account-drawer-identity">
        <AccountAvatar email={user?.email || 'O'} />
        <div><strong>{user?.email}</strong><span>Orbit {APP_CONFIG.version}</span></div>
      </div>
      <section className="account-drawer-links" aria-labelledby="account-workspace-heading">
        <h3 id="account-workspace-heading">事务与资料</h3>
        <Button variant="quiet" leadingIcon={<ListTodo size={20} />} onClick={() => run(() => go('/today'))}>今日明细</Button>
        <Button variant="quiet" leadingIcon={<Repeat2 size={20} />} onClick={() => run(() => go('/reminders'))}>周期提醒</Button>
        <Button variant="quiet" leadingIcon={<Newspaper size={20} />} onClick={() => run(() => go('/reports'))}>日报</Button>
        <Button variant="quiet" leadingIcon={<BookOpen size={20} />} onClick={() => run(() => go('/library'))}>知识库</Button>
      </section>
      <section className="account-drawer-links" aria-labelledby="account-tools-heading">
        <h3 id="account-tools-heading">工具与支持</h3>
        <Button variant="quiet" leadingIcon={<Wrench size={20} />} onClick={() => run(() => go('/tools'))}>Tools 工具中心</Button>
        <Button variant="quiet" leadingIcon={<ChartNoAxesCombined size={20} />} onClick={() => run(() => go('/project?view=statistics'))}>使用统计</Button>
        <Button variant="quiet" leadingIcon={<TrendingUp size={20} />} onClick={() => run(() => go('/project'))}>项目成长</Button>
        <Button variant="quiet" leadingIcon={<HelpCircle size={20} />} onClick={() => run(() => go('/help'))}>使用指南</Button>
      </section>
      {user?.role === 'admin' && <div className="account-drawer-links account-drawer-admin">
        <Button variant="quiet" leadingIcon={<Shield size={20} />} onClick={() => run(() => onOpenAdmin?.())}>管理面板</Button>
      </div>}
      <ConfirmDialog open={confirmLogout} onOpenChange={setConfirmLogout} title="退出当前登录？"
        description="本机的未发送对话草稿将清空。" confirmLabel="退出登录" returnFocus={logoutButton}
        onConfirm={() => {
          setConfirmLogout(false);
          run(() => { onLogout?.(); navigate('/login', { replace: true }); });
        }}>{null}</ConfirmDialog>
    </Drawer>
  </>;
}
