import { createContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import { IconButton } from '../ui';
import type { SettingsCategory } from '../features/settings/navigation';
import { EdgeBackDepth, SecondaryPageHeader } from './SecondaryPageHeader';
import { useEdgeBack, useRouteArrival } from '../hooks/useMobileGesture';
import SettingsHomePage from '../features/settings/SettingsHomePage';
import { useSettingsHasDraft } from '../features/settings/SettingsState';
import { useSettingsBack } from '../hooks/useOverlayBackStack';
import { useMobileLayout } from '../hooks/useVisualViewport';
import './settings-frame.css';

export const SettingsHeadingHelp = createContext<(help: ReactNode) => void>(() => {});

export function SettingsFrame({ category, title, description, navigation, children, search, searchExpanded, fallbackReturnTo, backTo }: { category?: string; title: string; description?: string; navigation: SettingsCategory[]; children: ReactNode; search?: ReactNode; searchExpanded?: boolean; fallbackReturnTo?: string; backTo?: { to: string; label: string } }) {
  const location = useLocation(), navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null), workspace = useRef<HTMLDivElement>(null);
  const depth = useRef<HTMLDivElement>(null);
  const hasDraft = useSettingsHasDraft();
  const mobile = useMobileLayout();
  const [sectionHelp, setSectionHelp] = useState<ReactNode>();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  useEffect(() => { if (category) setExpanded(current => ({ ...current, [category]: true })); }, [category, location.pathname]);
  const navigationState = location.state;
  const parent = location.pathname.replace(/\/$/, '') !== '/settings';
  const origin = typeof navigationState?.settingsReturnTo === 'string' ? navigationState.settingsReturnTo : fallbackReturnTo;
  const appPath = origin?.startsWith('/') && !origin.startsWith('//') && !origin.startsWith('/settings') && origin !== '/login' ? origin : '/';
  const appBack = { to: appPath, label: '返回主应用', state: { settingsFocusReturn: true } };
  const back = parent ? { ...(backTo ?? { to: '/settings', label: '返回设置' }), state: navigationState } : appBack;
  useSettingsBack(() => navigate(back.to, { state: back.state }));
  useEdgeBack(workspace, { wide: true, backdrop: depth, canExit: () => parent || !hasDraft });
  useRouteArrival(workspace);
  useEffect(() => {
    const viewport = window.visualViewport ?? window;
    let frame = 0;
    const keepEditorVisible = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const editor = document.activeElement;
        if (!workspace.current?.contains(editor) || !editor?.matches('.settings-detail :is(input, textarea)')) return;
        const {top, bottom} = editor.getBoundingClientRect();
        const visibleTop = window.visualViewport?.offsetTop ?? 0;
        const height = window.visualViewport?.height ?? window.innerHeight;
        if (top < visibleTop + 60 || bottom > visibleTop + height - 12) {
          editor.scrollIntoView({block: 'center', behavior: 'instant'});
        }
      });
    };
    viewport.addEventListener('resize', keepEditorVisible);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', keepEditorVisible);
    };
  }, []);

  useEffect(() => {
    const id = new URLSearchParams(location.search).get('settings') || (/^#byok-(openai|gemini|openai_compatible)$/.test(location.hash) ? location.hash.slice(1) : null);
    // A delayed fragment render must not move focus out of a newer discard dialog.
    const discardOpen = () => document.querySelector('.oui-discard[data-open]');
    if (discardOpen()) return;
    // A fast search can start after the URL changes but before the new heading commits.
    if (!id && workspace.current?.querySelector('#orbit-settings-search:focus[aria-expanded="true"]')) return;
    heading.current?.focus({ preventScroll: true });
    if (!id) return;
    let fallback: HTMLElement | null = null;
    const locate = () => {
      if (discardOpen()) return true;
      const target = document.getElementById(id);
      if (!target?.getClientRects().length) {
        target?.closest('.settings-detail[hidden]')?.dispatchEvent(new Event('orbit-reveal-setting', { bubbles: true }));
        return false;
      }
      const control = target.querySelector<HTMLElement>('[data-setting-focus]') ?? target;
      if (control.matches(':disabled')) {
        fallback = target.closest<HTMLElement>('.oui-setting-row--disclosure') ?? target;
        if (document.activeElement !== fallback) {
          fallback.focus({ preventScroll: true });
          fallback.scrollIntoView({ block: 'center' });
        }
        return false;
      }
      control.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
      return true;
    };
    if (locate()) return;
    const observer = new MutationObserver(() => {
      const focused = document.activeElement;
      if (focused !== heading.current && focused !== fallback && focused !== document.body || locate()) observer.disconnect();
    });
    observer.observe(document.querySelector('.settings-workspace-main')!, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'style', 'data-state'],
    });
    const timer = setTimeout(() => observer.disconnect(), 3000);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [location.pathname, location.search, location.hash]);
  return <>{mobile && <EdgeBackDepth layer={depth}>{parent && <div className="settings-back-preview">
      <div className="settings-back-preview-title"><ArrowLeft size={19} />{backTo ? backTo.label.replace(/^返回/, '') : '设置'}</div>
      {!backTo && <SettingsHomePage preview />}
    </div>}</EdgeBackDepth>}
    <div className="oui-root settings-workspace" ref={workspace} data-orbit-edge-page>
    <div className="settings-workspace-layout"><aside className="settings-workspace-sidebar">
      <Link to={appBack.to} state={appBack.state} className="settings-workspace-app-back"><ArrowLeft size={19} aria-hidden="true" />返回主应用</Link>
      <Link to="/settings" state={navigationState} className="settings-workspace-nav-title">设置</Link>
      <nav aria-label="设置分类">{navigation.map(item => <div key={item.id} className="settings-nav-group">
        <div className="settings-nav-parent"><Link to={item.to} state={navigationState} data-current={category === item.id || undefined} aria-current={!item.children && category === item.id ? 'page' : undefined}><span className="settings-sidebar-icon"><item.icon size={16} aria-hidden="true" /></span>{item.title}</Link>{item.children && <IconButton variant="quiet" size="small" label={`${expanded[item.id] ? '收起' : '展开'}${item.title}`} aria-expanded={!!expanded[item.id]} aria-controls={`settings-children-${item.id}`} onClick={() => setExpanded(current => ({ ...current, [item.id]: !current[item.id] }))}><ChevronDown size={14} className={expanded[item.id] ? 'is-expanded' : ''} /></IconButton>}</div>
        {item.children && <div id={`settings-children-${item.id}`} hidden={!expanded[item.id]} className="settings-nav-children">{item.children.map(child => <Link key={child.id} to={child.to} state={navigationState} aria-current={location.pathname === child.to ? 'page' : undefined}>{child.title}</Link>)}</div>}
      </div>)}</nav>
    </aside><main className="settings-workspace-main">
      <SecondaryPageHeader title={title} heading={heading} back={mobile || parent ? back : undefined} actions={search} expanded={searchExpanded} />
      <SettingsHeadingHelp.Provider value={setSectionHelp}>{children}</SettingsHeadingHelp.Provider>
      {parent && <>{sectionHelp ? <div className="settings-heading-description">{sectionHelp}</div> : description && <p className="settings-heading-description">{description}</p>}</>}
    </main></div>
  </div></>;
}
