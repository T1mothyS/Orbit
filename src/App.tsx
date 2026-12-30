import { CalendarDays } from 'lucide-react';
import { lazy,useEffect,useLayoutEffect,useMemo,useRef,useState } from 'react';
import { Link,matchRoutes,Navigate,Route,Routes,useLocation,useNavigate,useNavigationType } from 'react-router-dom';
import { ActionCenterPage } from './components/ActionCenterPage';
import { AppShell } from './components/AppShell';
import { FeatureBoundary } from './components/FeatureBoundary';
import { useAuth } from './hooks/useAuth';
import { createWorkspacePlaces, useWorkspaceNavigation, WorkspacePlaces } from './hooks/useWorkspacePlaces';
import { useTodayWidget } from './hooks/useTodayWidget';
import { useTheme } from './hooks/useTheme';
import { rememberHistoryEntry } from './hooks/useUnsavedContext';
import { useVisualViewport } from './hooks/useVisualViewport';
import { useOrbitBackBridge } from './hooks/useOverlayBackStack';
import { RouteMotion,useEdgeBack,useRouteArrival } from './hooks/useMobileGesture';
import { EdgeBackDepth } from './layouts/SecondaryPageHeader';
import { HomePage } from './features/home/HomePage';
import { LoginPage } from './pages/LoginPage';
import { moduleSettingsPath } from './utils/module-settings';

const AdminModal = lazy(() => import('./components/AdminModal').then(module => ({ default: module.AdminModal })));
const SchedulePage = lazy(() => import('./pages/SchedulePage').then(module => ({ default: module.SchedulePage })));
const CheckinPage = lazy(() => import('./features/checkin/CheckinPage').then(module => ({ default: module.CheckinPage })));
const ImportPage = lazy(() => import('./pages/ImportPage').then(module => ({ default: module.ImportPage })));
const AiAssistantPage = lazy(() => import('./pages/AiAssistantPage').then(module => ({ default: module.AiAssistantPage })));
const ReminderPage = lazy(() => import('./components/ReminderPage').then(module => ({ default: module.ReminderPage })));
const DailyReportsPage = lazy(() => import('./components/DailyReportsPage').then(module => ({ default: module.DailyReportsPage })));
const DailyReportReaderPage = lazy(() => import('./components/DailyReportsPage').then(module => ({ default: module.DailyReportReaderPage })));
const ResearchPage = lazy(() => import('./components/ResearchPage').then(module => ({ default: module.ResearchPage })));
const LibraryPage = lazy(() => import('./components/LibraryPage').then(module => ({ default: module.LibraryPage })));
const ToolsPage = lazy(() => import('./pages/ToolsPage').then(module => ({ default: module.ToolsPage })));
const UsageStatisticsView = lazy(() => import('./components/UsageStatisticsView').then(module => ({ default: module.UsageStatisticsView })));
const ProjectEvolutionPage = lazy(() => import('./pages/ProjectEvolutionPage').then(module => ({ default: module.ProjectEvolutionPage })));
const HelpPage = lazy(() => import('./features/help/HelpPage'));
const SettingsWorkspace = lazy(() => import('./features/settings/SettingsWorkspace'));
const SettingsRedirect = lazy(() => import('./features/settings/SettingsRedirect'));
// Keep the legacy destination and the route used to leave Settings together.
// The old reading preferences entry still belongs to reports.
const settingsAliases = [
  { path: '/reports/settings', target: '/settings/reports', home: '/reports' },
  { path: '/library/preferences', target: '/settings/reports', home: '/reports' },
  { path: '/library/settings', target: '/settings/library', home: '/library' },
];
const primaryPages = ['/', '/assistant', '/schedule', '/checkin'];
const isActivityReport = (search: string) => new URLSearchParams(search).get('view') === 'statistics';
const isSecondary = (path: string) => path !== '/login' && !primaryPages.includes(path);

const pageTitles: Record<string, string> = {
  '/today': '今日行动中心',
  '/schedule': '日程',
  '/reminders': '周期提醒',
  '/research': '研究与观点',
  '/tools': '工具中心',
  '/assistant': '对话',
  '/settings': '设置',
  '/settings/account': '账户与安全',
  '/settings/account/profile': '个人资料',
  '/settings/account/avatar': '头像管理',
  '/settings/notifications': '通知与提醒',
  '/settings/notifications/diagnostics': '通知诊断',
  '/settings/ai': 'AI 与模型',
  '/settings/reports': '日报',
  '/settings/reports/delivery': '日报',
  '/settings/statistics': '使用统计',
  '/settings/statistics/history': '已保存报告',
  '/settings/library': '知识库',
  '/settings/integrations': '同步与集成',
  '/settings/data': '数据与备份',
  '/settings/advanced': '高级',
  '/checkin': '打卡',
  '/help': '使用指南',
  '/import': '邮箱导入',
};

function pageTitle(pathname: string, search: string) {
  if (pathname === '/project') return isActivityReport(search) ? '个人活动报告' : '项目成长';
  if (pathname === '/library/experience' || pathname.startsWith('/library/experience/')) return '记录经历';
  if (pathname.startsWith('/library')) return '知识库';
  if (pathname.startsWith('/reports')) return '日报';
  return pageTitles[pathname] ?? '个人事务中心';
}

function App() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const places = useMemo(createWorkspacePlaces, [isAuthenticated, user?.id]);
  const { theme, toggleTheme } = useTheme();
  useTodayWidget();
  useVisualViewport();
  const location = useLocation(), navigate = useNavigate();
  const navigationType = useNavigationType();
  const previousRoute = useRef({ location, index: window.history.state?.idx });
  const motion = useMemo(() => {
    const previous = previousRoute.current;
    const from = previous.location.pathname, to = location.pathname;
    const newProjectView = to === '/project' && new URLSearchParams(previous.location.search).get('view') !== new URLSearchParams(location.search).get('view');
    const changed = from !== to || newProjectView;
    const moving = isAuthenticated && changed && (isSecondary(from) || isSecondary(to))
      && !document.querySelector('[data-orbit-edge-page][data-orbit-exiting]');
    const returning = location.state?.orbitBack || location.state?.settingsFocusReturn
      || (navigationType === 'POP' && (window.history.state?.idx ?? 0) <= (previous.index ?? 0))
      || (to === '/settings' && from.startsWith('/settings/'))
      || (isSecondary(from) && !isSecondary(to));
    const direction = moving ? returning ? 'pop' as const : 'push' as const : undefined;
    return { key: location.key, direction };
  }, [isAuthenticated, location, navigationType]);
  useLayoutEffect(() => {
    previousRoute.current = { location, index: window.history.state?.idx };
    rememberHistoryEntry(navigationType === 'REPLACE');
  }, [location, navigationType]);
  const settingsOrigin = useRef('/');
  useOrbitBackBridge(() => {
    if (!isAuthenticated || location.pathname === '/') return 'exit';
    const primary = primaryPages.includes(location.pathname);
    if (!primary && window.history.state?.idx > 0) navigate(-1);
    else navigate('/', { replace: true, state: { orbitBack: true } });
    return 'handled';
  });
  const outsideSettings = useMemo(() => !location.pathname.startsWith('/settings')
    && !matchRoutes(settingsAliases, location.pathname), [location.pathname]);
  const hasSetting = new URLSearchParams(location.search).has('settings');
  if (outsideSettings && !hasSetting) settingsOrigin.current = location.pathname + location.search;
  useEffect(() => { const open = (event: Event) => { const detail = (event as CustomEvent<string>).detail; const id = detail ? (detail.startsWith('settings-') || moduleSettingsPath(detail) ? detail : 'settings-' + detail) : ''; navigate((moduleSettingsPath(id) || '/settings') + (id ? '?settings=' + encodeURIComponent(id) : ''), {state: {settingsReturnTo: location.pathname + location.search}}); }; window.addEventListener('orbit:open-settings',open); return () => window.removeEventListener('orbit:open-settings',open); }, [navigate,location.pathname,location.search]);

  // 动态更新 Tab 标题
  useEffect(() => {
    if (isLoading) {
      document.title = 'Orbit - Loading...';
      return;
    }

    if (!isAuthenticated) {
      document.title = 'Orbit - 登录 / Login';
    } else {
      document.title = 'Orbit - ' + pageTitle(location.pathname, location.search);
    }
  }, [isAuthenticated, isLoading, location.pathname,location.search]);

  if (isLoading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center" style={{ backgroundColor: 'var(--orbit-content-page)' }}>
        <div className="text-center">
          <CalendarDays size={38} className="mx-auto mb-3" aria-hidden="true" />
          <div className="text-sm" style={{ color: 'var(--orbit-content-secondary)' }}>加载中...</div>
        </div>
      </div>
    );
  }

  if (isAuthenticated && hasSetting && outsideSettings) return <FeatureBoundary><SettingsRedirect /></FeatureBoundary>;

  if (isAuthenticated && location.pathname === '/assistant' && new URLSearchParams(location.search).get('tool') === 'email-import') { const next = new URLSearchParams(location.search); next.delete('tool'); return <Navigate to={'/import' + (next.size ? '?' + next : '')} replace state={{ ...location.state, importReturnTo: '/assistant' + (next.size ? '?' + next : '') }} />; }

  const appContent = <AppContent theme={theme} toggleTheme={toggleTheme} />;
  return (
    <RouteMotion.Provider value={motion}><WorkspacePlaces.Provider value={places}><Routes>
      {!isAuthenticated ? (
        <>
          <Route path="/login" element={<LoginPage />} />
          <Route path="*" element={<LoginPage />} />
        </>
      ) : (
        <>
          <Route path="/" element={appContent} />
          <Route path="/today" element={appContent} />
          <Route path="/checkin" element={appContent} />
          <Route path="/schedule" element={appContent} />
          <Route path="/assistant" element={appContent} />
          <Route path="/reminders" element={appContent} />
          <Route path="/import" element={appContent} />
          <Route path="/reports" element={appContent} />
          {settingsAliases.map(({ path, target, home }) =>
            <Route key={path} path={path} element={<FeatureBoundary>
              <SettingsRedirect target={target} aliasHome={home} />
            </FeatureBoundary>} />)}
          <Route path="/settings/*" element={<FeatureBoundary><SettingsWorkspace returnTo={settingsOrigin.current} /></FeatureBoundary>} />
          <Route path="/research" element={appContent} />
          <Route path="/reports/:date" element={<FeatureBoundary key={location.pathname}><ReportReaderRoute /></FeatureBoundary>} />
          <Route path="/library" element={appContent} />
          <Route path="/library/experience" element={appContent} />
          <Route path="/library/experience/:sessionId" element={appContent} />
          <Route path="/library/:id" element={appContent} />
          <Route path="/tools" element={appContent} />
          <Route path="/help" element={appContent} />
          <Route path="/project" element={appContent} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </>
      )}
    </Routes></WorkspacePlaces.Provider></RouteMotion.Provider>
  );
}

function ReportReaderRoute() {
  const page = useRef<HTMLDivElement>(null);
  const depth = useRef<HTMLDivElement>(null);
  useEdgeBack(page, { backdrop: depth });
  useRouteArrival(page);
  return <><EdgeBackDepth layer={depth} /><div ref={page} className="report-reader-route" data-orbit-edge-page><DailyReportReaderPage /></div></>;
}

function AppContent({ theme, toggleTheme }: Pick<ReturnType<typeof useTheme>, 'theme' | 'toggleTheme'>) {
  const {user,logout}=useAuth(), location=useLocation(), navigate=useNavigate();
  const changeSection = useWorkspaceNavigation();
  const [showAdmin,setShowAdmin]=useState(false);
  useEffect(() => {
    const openAdmin = () => { if (user?.role === 'admin') setShowAdmin(true); };
    window.addEventListener('orbit:open-admin', openAdmin);
    return () => window.removeEventListener('orbit:open-admin', openAdmin);
  }, [user?.role]);
  const isImportPage=location.pathname==='/import';
  const isHelpPage=location.pathname==='/help', isToolsPage=location.pathname==='/tools', isProjectPage=location.pathname==='/project', isResearchPage=location.pathname==='/research';
  const isLibraryReader=/^\/library\/[^/]+\/?$/.test(location.pathname)&&location.pathname!=='/library/experience';
  const isStatistics = isProjectPage && isActivityReport(location.search);
  const activeSection: 'home'|'schedule'|'checkin'|'assistant'|'reminders'|'reports'|'library'|null=isHelpPage||isToolsPage||isProjectPage||isImportPage?null:isResearchPage||location.pathname.startsWith('/reports')?'reports':location.pathname.startsWith('/library')?'library':location.pathname==='/schedule'?'schedule':location.pathname==='/checkin'?'checkin':location.pathname==='/assistant'?'assistant':location.pathname==='/reminders'?'reminders':'home';
  useEffect(()=>{if(!(location.state as {settingsFocusReturn?:boolean}|null)?.settingsFocusReturn)return;const frame=requestAnimationFrame(()=>document.querySelector<HTMLElement>('[data-account-menu-trigger]')?.focus());return()=>cancelAnimationFrame(frame);},[location.key,location.state]);
  return <><AppShell mobileReader={isLibraryReader} activeSection={isToolsPage ? 'tools' : activeSection} onSectionChange={changeSection} theme={theme} onToggleTheme={toggleTheme} onOpenSettings={()=>navigate('/settings',{state:{settingsReturnTo:location.pathname+location.search}})} onOpenAdmin={()=>setShowAdmin(true)} user={user} onLogout={logout}>
    <FeatureBoundary key={activeSection==='library'?location.pathname:activeSection||(isHelpPage?'help':isImportPage?'import':isStatistics?'statistics':isProjectPage?'project':'tools')} navigation={isLibraryReader?<Link className="feature-reader-back" to="/library" aria-label="返回知识库">←</Link>:undefined}>
      {isImportPage?<ImportPage/>:isHelpPage?<HelpPage/>:isStatistics?<UsageStatisticsView/>:isProjectPage?<ProjectEvolutionPage/>:activeSection===null?<ToolsPage/>:activeSection==='home'?<div className="home-workspace">{location.pathname==='/today'?<ActionCenterPage/>:<HomePage key={user?.id} onOpenAdmin={()=>setShowAdmin(true)}/>}</div>:activeSection==='checkin'?<CheckinPage key={user?.id}/>:activeSection==='schedule'?<SchedulePage user={user}/>:activeSection==='assistant'?<AiAssistantPage/>:activeSection==='reminders'?<ReminderPage/>:isResearchPage?<ResearchPage/>:activeSection==='reports'?<DailyReportsPage/>:activeSection==='library'?<LibraryPage/>:<ActionCenterPage/>}
    </FeatureBoundary></AppShell>
    {showAdmin&&<FeatureBoundary onClose={()=>setShowAdmin(false)}><AdminModal visible onClose={()=>setShowAdmin(false)}/></FeatureBoundary>}
  </>;
}

export default App;
