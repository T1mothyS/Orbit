import { ReturnToToday } from './ReturnToToday';
import { ArrowLeft, BookOpen, CalendarDays, ClipboardCheck, House, ListTodo, MessageCircle, Newspaper, Repeat2, Wrench, type LucideIcon } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import '../styles/account-menu.css';
import { Button, IconLink, ToastProvider, Tooltip, TooltipProvider } from '../ui';
import { useEdgeBack, useRouteArrival } from '../hooks/useMobileGesture';
import { useMobileLayout } from '../hooks/useVisualViewport';
import { EdgeBackDepth } from '../layouts/SecondaryPageHeader';
import { AccountMenu } from './AccountMenu';
import { AndroidNotifications } from './AndroidNotifications';
import { BrowserNotifications } from './BrowserNotifications';
import { GlobalSearch } from './GlobalSearch';
import './shell-controls.css';

type Section = 'home' | 'schedule' | 'checkin' | 'assistant' | 'reminders' | 'reports' | 'library' | 'tools';

const productNavItems: Array<{ section: Section; label: string; Icon: LucideIcon; desktopOnly?: boolean }> = [
  { section: 'home', label: '首页', Icon: House },
  { section: 'assistant', label: 'AI 对话', Icon: MessageCircle },
  { section: 'schedule', label: '日程', Icon: CalendarDays },
  { section: 'checkin', label: '打卡', Icon: ClipboardCheck },
  { section: 'reminders', label: '周期提醒', Icon: Repeat2, desktopOnly: true },
  { section: 'reports', label: '日报', Icon: Newspaper, desktopOnly: true },
  { section: 'library', label: '知识库', Icon: BookOpen, desktopOnly: true },
  { section: 'tools', label: 'Tools 工具中心', Icon: Wrench, desktopOnly: true },
];

interface AppShellProps {
  mobileReader?: boolean;
  activeSection: Section | null;
  onSectionChange: (section: Section) => void;
  theme: string;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenAdmin?: () => void;
  user?: { id: string; email: string; role: 'admin' | 'user' } | null;
  onLogout?: () => void;
  children: ReactNode;
}

export function AppShell({
  mobileReader = false,
  activeSection,
  onSectionChange,
  theme,
  onToggleTheme,
  onOpenSettings,
  onOpenAdmin,
  user,
  onLogout,
  children,
}: AppShellProps) {
  const { pathname, state } = useLocation();
  const mobile = useMobileLayout();
  const shell = useRef<HTMLDivElement>(null);
  const depth = useRef<HTMLDivElement>(null);
  const secondary = !['/', '/assistant', '/schedule', '/checkin'].includes(pathname);
  const ownHeader = ['/tools', '/project', '/help', '/research'].includes(pathname);
  const title = pathname === '/import' ? '邮箱导入' : pathname === '/library/experience' ? '记录经历' : '';
  const mobileBack = mobile && ['/reminders', '/reports', '/library'].includes(pathname);
  const returnTo = typeof state?.moduleReturnTo === 'string' && state.moduleReturnTo.startsWith('/') && !state.moduleReturnTo.startsWith('//')
    ? state.moduleReturnTo : '/';
  useEdgeBack(shell, { enabled: secondary, backdrop: depth });
  useRouteArrival(shell);
  const current = pathname === '/today' || pathname === '/research' ? null : activeSection;
  const home = pathname === '/';
  const actions = <div className="orbit-header-actions">
          <GlobalSearch />
          <AccountMenu theme={theme} onToggleTheme={onToggleTheme} onOpenSettings={onOpenSettings} onOpenAdmin={onOpenAdmin} user={user} onLogout={onLogout}/>
        </div>;
  const today = pathname === '/today';
  return (
    <TooltipProvider><ToastProvider>{mobile && secondary && <EdgeBackDepth layer={depth} />}
      <div ref={shell} className={`oui-root app-shell${mobileReader ? ' app-shell-mobile-reader' : ''}`} data-home={home || undefined} data-orbit-edge-page={secondary || undefined}>
      {title ? <ReturnToToday title={title} actions={actions}/> : <header className="orbit-app-header" hidden={ownHeader}>
        {home || today || mobileBack
          ? <Tooltip content={home ? '今日明细' : returnTo === '/' ? '返回首页' : '返回来源页'}><IconLink className="orbit-header-circle" to={home ? '/today' : today ? '/' : returnTo} state={home ? undefined : { orbitBack: true }} label={home ? '今日明细' : returnTo === '/' ? '返回首页' : '返回来源页'}>{home ? <ListTodo size={21} /> : <ArrowLeft size={21} />}</IconLink></Tooltip>
          : <Link to="/" className="orbit-header-circle orbit-header-mark" aria-label="Orbit 首页"><img className="orbit-brand-o-small" src={new URL("../../docs/assets/orbit-brand/o-small-light.svg", import.meta.url).href} alt="" /></Link>}
        {actions}
      </header>}
      <BrowserNotifications/><AndroidNotifications/><main className="app-shell-body" onMouseDownCapture={event => {
        // Keep the composer in place between pointer down and click on its controls.
        if (!mobile || !(event.target instanceof Element)) return;
        const control = event.target.closest('button, .orbit-composer-save-as-one');
        const composer = control?.closest('.home-composer, .orbit-composer-content');
        if (composer?.querySelector('.home-composer input:focus, .schedule-ai-composer textarea:focus')) event.preventDefault();
      }}>{children}</main>
      <div className="orbit-dock-area">
        <nav className="orbit-dock orbit-product-nav" aria-label="产品导航">
          {productNavItems.map(({ section, label, Icon, desktopOnly }) => <div className={desktopOnly ? 'orbit-dock-desktop' : undefined} key={section}>
            <Tooltip content={label}><Button className="orbit-dock-item" aria-label={label} variant="quiet" aria-current={current === section ? 'page' : undefined}
              onClick={() => onSectionChange(section)}><span className="dock-symbol"><Icon size={21} strokeWidth={current === section ? 2.3 : 1.8} aria-hidden="true" /></span>
                <span className="dock-label">{label}</span></Button></Tooltip>
          </div>)}
          <span className="dock-current" aria-hidden="true">{current === 'tools' ? '工具中心' : productNavItems.find(item => item.section === current)?.label}</span>
        </nav>
      </div>
    </div></ToastProvider></TooltipProvider>
  );
}
