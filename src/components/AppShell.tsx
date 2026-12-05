import { ArrowLeft, BookOpen, CalendarDays, ClipboardCheck, Grid2X2Plus, House, ListTodo, MessageCircle, Newspaper, Repeat2, Wrench, type LucideIcon } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import '../styles/account-menu.css';
import { IconButton, IconLink, Sheet, ToastProvider, Tooltip, TooltipProvider } from '../ui';
import { AccountMenu } from './AccountMenu';
import { AndroidNotifications } from './AndroidNotifications';
import { BrowserNotifications } from './BrowserNotifications';
import { GlobalSearch } from './GlobalSearch';
import './shell-controls.css';

type Section = 'home' | 'schedule' | 'checkin' | 'assistant' | 'reminders' | 'reports' | 'library' | 'tools';

const productNavItems: Array<{ section: Section; label: string; Icon: LucideIcon; inMore?: boolean }> = [
  { section: 'home', label: '首页', Icon: House },
  { section: 'assistant', label: 'AI 对话', Icon: MessageCircle },
  { section: 'schedule', label: '日程', Icon: CalendarDays },
  { section: 'checkin', label: '打卡', Icon: ClipboardCheck },
  { section: 'reminders', label: '周期提醒', Icon: Repeat2, inMore: true },
  { section: 'reports', label: '日报', Icon: Newspaper, inMore: true },
  { section: 'library', label: '知识库', Icon: BookOpen, inMore: true },
  { section: 'tools', label: 'Tools 工具中心', Icon: Wrench, inMore: true },
];

interface AppShellProps {
  mobileReader?: boolean;
  activeSection: Section | null;
  onSectionChange: (section: Section) => void;
  theme: string;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenAdmin?: () => void;
  user?: { email: string; role: 'admin' | 'user' } | null;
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
  const { pathname } = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const home = pathname === '/';
  const today = pathname === '/today';
  return (
    <TooltipProvider><ToastProvider><div className={`oui-root app-shell${mobileReader ? ' app-shell-mobile-reader' : ''}`} data-home={home || undefined}>
      <header className="orbit-app-header">
        {home || today
          ? <Tooltip content={home ? '今日明细' : '返回首页'}><IconLink className="orbit-header-circle" to={home ? '/today' : '/'} label={home ? '今日明细' : '返回首页'}>{home ? <ListTodo size={21} /> : <ArrowLeft size={21} />}</IconLink></Tooltip>
          : <Link to="/" className="orbit-header-circle orbit-header-mark" aria-label="Orbit 首页"><img src="/orbit-logo.png" alt="" /></Link>}
        <div className="orbit-header-actions">
          <GlobalSearch />
          <AccountMenu theme={theme} onToggleTheme={onToggleTheme} onOpenSettings={onOpenSettings} onOpenAdmin={onOpenAdmin} user={user} onLogout={onLogout}/>
        </div>
      </header>
      <BrowserNotifications/><AndroidNotifications/><main className="app-shell-body">{children}</main>
      <div className="orbit-dock-area">
        <nav className="orbit-dock orbit-product-nav" aria-label="产品导航">
          {productNavItems.map(({ section, label, Icon, inMore }) => <div className={inMore ? 'orbit-dock-desktop' : undefined} key={section}>
            <Tooltip content={label}><IconButton className="orbit-dock-item" label={label} variant="quiet" aria-current={activeSection === section ? 'page' : undefined}
              onClick={() => onSectionChange(section)}><Icon size={22} strokeWidth={activeSection === section ? 2.4 : 1.8} aria-hidden="true" /></IconButton></Tooltip>
          </div>)}
          <div className="orbit-dock-mobile">
            <IconButton ref={moreButton} className="orbit-dock-item" label="更多" variant="quiet" aria-expanded={moreOpen}
              aria-haspopup="dialog" data-current={productNavItems.some(item => item.section === activeSection && item.inMore) || undefined}
              onClick={() => setMoreOpen(true)}><Grid2X2Plus size={22} strokeWidth={1.8} aria-hidden="true" /></IconButton>
          </div>
        </nav>
      </div>
      <Sheet open={moreOpen} onOpenChange={setMoreOpen} title="更多" returnFocus={moreButton}>
        <div className="orbit-more-tiles">
          <Link to="/today" onClick={() => setMoreOpen(false)}><span><ListTodo size={23} aria-hidden="true" /></span>今日明细</Link>
          {productNavItems.filter(item => item.inMore).map(({ section, label, Icon }) => <Link key={section} to={`/${section}`} onClick={() => setMoreOpen(false)}><span><Icon size={23} aria-hidden="true" /></span>{label}</Link>)}
        </div>
      </Sheet>
    </div></ToastProvider></TooltipProvider>
  );
}
