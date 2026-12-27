import { useReconnectRead } from '../hooks/useReconnectRead';
import { markReportRead } from '../utils/report-reading';
import { DotEdition, EditionPlot, LeadTitle } from './DotEdition';
import { DotReader, type ReaderIssue } from '../features/reports/DotReader';
import { SearchField, SurfaceButton, ReadFailure, Select, Tooltip, useActionConfirmation } from '../ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Settings, Check, FileText, Mail, MoreHorizontal, RefreshCw } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useTheme } from '../hooks/useTheme';
import { useReadingReturn } from '../hooks/useReadingReturn';

type EmailStatus = 'DISABLED' | 'QUEUED' | 'SENT' | 'FAILED';
type DailyReportSource = 'local' | 'cloud';
type DeliveryStatus = 'RECEIVED' | 'CANDIDATE';

interface DailyReportSummary extends ReaderIssue {
  hours?: number[];
  day?: {label: string; rows: string[]};
  shadow?: boolean;
  mediaReceipt?: { imageCount: number; candidateImageCount: number; mediaFailureCount: number; noImageReason: string | null; consecutiveNoImageReports: number; warnings: string[] } | null;
  id: string;
  date: string;
  headline: string | null;
  heroImageUrl: string | null;
  heroImageVisualKind?: 'photo' | 'archive_photo' | 'illustration' | 'placeholder' | null;
  heroImageCredit?: string | null;
  heroImageSourceUrl?: string | null;
  heroImageLicenseUrl?: string | null;
  excerpt: string;
  contentHash: string;
  publishedAt: string;
  updatedAt: string;
  source: DailyReportSource;
  deliveryStatus: DeliveryStatus;
  emailStatus: EmailStatus;
  emailNotificationId: string | null;
}

interface DailyReport extends DailyReportSummary {
  markdown: string;
  html: string;
}

const INITIAL_REPORT_LIMIT = 8;
const HISTORY_PAGE_SIZE = 7;

const emailStatusLabel: Record<EmailStatus, string> = {
  DISABLED: '邮件未启用',
  QUEUED: '邮件排队中',
  SENT: '邮件已发送',
  FAILED: '邮件发送失败',
};

const sourceLabel: Record<DailyReportSource, string> = {
  local: '本地',
  cloud: 'Cloud',
};

function isPublished(item: DailyReportSummary) {
  return !item.shadow && item.deliveryStatus === 'RECEIVED';
}

function useReportParams() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  useEffect(() => {
    if (!params.has('view') && !params.has('shadow')) return;
    const next = new URLSearchParams(params);
    next.delete('view');
    next.delete('shadow');
    setParams(next, { replace: true, state: location.state });
  }, [params, setParams, location.state]);
  return [params, setParams] as const;
}

function normalizeReportSummary(value: any): DailyReportSummary {
  return {
    ...value,
    source: value?.source === 'cloud' ? 'cloud' : 'local',
    deliveryStatus: value?.deliveryStatus === 'RECEIVED' ? 'RECEIVED' : 'CANDIDATE',
  };
}

function formatReportDate(value: string): string {
  const date = new Date(`${value}T00:00:00+08:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
    timeZone: 'Asia/Shanghai',
  }).format(date);
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

async function readError(response: Response, fallback: string): Promise<Error> {
  try {
    const data = await response.json();
    return new Error(data.error || fallback);
  } catch {
    return new Error(fallback);
  }
}

export function DailyReportsPage() {
  const confirmation = useActionConfirmation();
  const { authHeaders, user } = useAuth();
  const navigate = useNavigate();
  useReportParams();
  const [reports, setReports] = useState<DailyReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const offset = useRef(0);
  const [moreFailed, setMoreFailed] = useState(false);
  const [dot, setDot] = useState<boolean|null>(null);
  const [query, search] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const loadGeneration = useRef(0);
  const [returnLimit, setReturnLimit] = useState(INITIAL_REPORT_LIMIT);
  useReadingReturn(user?.id, 'reports-list:received', listRef, !loading,
    { limit: Math.max(INITIAL_REPORT_LIMIT, reports.length), query }, saved => {
      setReturnLimit(Math.min(100, saved.limit));
      search(saved.query || '');
    });

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setMoreFailed(false);
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/daily-reports?limit=${returnLimit}&offset=0&view=received`, { headers: authHeaders() });
      if (!response.ok) throw await readError(response, '日报加载失败');
      const result = await response.json();
      if (generation !== loadGeneration.current) return;
      setDot(result.dot === true);
      const page = (result.reports || []).map(normalizeReportSummary);
      offset.current = page.length;
      setReports(page.filter(isPublished));
      setHasMore(Boolean(result.hasMore));
    } catch (loadError) {
      if (generation === loadGeneration.current) setError(loadError instanceof Error ? loadError.message : '日报加载失败');
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [authHeaders, returnLimit]);

  const loadMore = async () => {
    if (loadingMore || loading || !hasMore) return;
    const generation = loadGeneration.current;
    setMoreFailed(false);
    setLoadingMore(true);
    setError(null);
    try {
      const response = await fetch(`/api/daily-reports?limit=${HISTORY_PAGE_SIZE}&offset=${offset.current}&view=received`, { headers: authHeaders() });
      if (!response.ok) throw await readError(response, '更多日报加载失败');
      const result = await response.json();
      if (generation !== loadGeneration.current) return;
      const page = (result.reports || []).map(normalizeReportSummary);
      offset.current += page.length;
      setReports(current => [...current, ...page.filter(isPublished)]);
      setHasMore(Boolean(result.hasMore));
    } catch (loadError) {
      if (generation === loadGeneration.current) {
        setMoreFailed(true);
        setError(loadError instanceof Error ? loadError.message : '更多日报加载失败');
      }
    } finally {
      if (generation === loadGeneration.current) setLoadingMore(false);
    }
  };

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || event.defaultPrevented) return;
      const openDialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')]
        .some(dialog => dialog.getClientRects().length > 0);
      if (openDialog) return;
      event.preventDefault();
      navigate('/today');
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [navigate]);

  const openReport = (item: DailyReportSummary) => {
    if (dot && item.dotUpdate!==undefined && item.deliveryStatus==='RECEIVED') {
      navigate('/reports/'+encodeURIComponent(item.date)+'?edition='+encodeURIComponent(item.contentHash));
      return;
    }
    navigate(`/reports/${encodeURIComponent(item.date)}?source=${item.source}`);
  };

  const retryEmail = async (item: DailyReportSummary) => {
    const notificationId = item.emailNotificationId;
    if (!notificationId || retryingId) return;
    await confirmation.run({ title: "重新发送日报邮件？", description: '这会重新发送该日期的日报邮件，是否继续？', confirmLabel: "重新发送" }, async () => {
      setRetryingId(item.id);
      setError(null);
      try {
        const response = await fetch(`/api/notifications/${encodeURIComponent(notificationId)}/retry`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true }),
        });
        if (!response.ok) throw await readError(response, '日报邮件重试失败');
        await load();
      } catch (retryError) {
        setError(retryError instanceof Error ? retryError.message : '日报邮件重试失败');
       throw retryError; } finally {
        setRetryingId(null);
      }
    });
  };

  return (
    <div className="daily-reports-page" ref={listRef} aria-busy={loading}>{confirmation.dialog}
      {dot!==false ? <header className="daily-reports-header">
        <h1>日报</h1>
        <Tooltip content="日报设置"><Link className="edition-settings" aria-label="日报设置" to="/settings/reports"><Settings size={20} aria-hidden /></Link></Tooltip>
      </header> : <header className="daily-reports-header">
        <div>
          <div className="daily-reports-eyebrow">PRIVATE INTELLIGENCE</div>
          <h1>日报</h1>
        </div>
      </header>}

      {error && <ReadFailure message={error} onRetry={() => void (moreFailed ? loadMore() : load())} />}

      {loading && !reports.length ? (
        <div className="daily-report-state"><RefreshCw size={22} className="spin" /><span>正在加载日报…</span></div>
      ) : error && !reports.length ? null : reports.length > 0 ? (
        <div className={dot ? 'daily-reports-layout dot-archive' : 'daily-reports-layout'}>
          {(() => {
            const [latest, ...past] = reports;
            const history = past.filter(r => (r.date + r.headline + r.excerpt).includes(query.trim()));
            const renderEmailRetry = (item: DailyReportSummary) => item.dotUpdate === undefined && item.emailStatus === 'FAILED' && item.emailNotificationId ? (
              <div className="daily-report-card-footer">
                <span>邮件发送失败，可在此确认重试</span>
                <button
                  type="button"
                  className="daily-report-retry-button"
                  onClick={() => void retryEmail(item)}
                  disabled={retryingId === item.id}
                  aria-label={`重试 ${formatReportDate(item.date)} 日报邮件`}
                >
                  <RefreshCw size={14} className={retryingId === item.id ? 'spin' : undefined} />
                  {retryingId === item.id ? '重新排队中…' : '确认重试'}
                </button>
              </div>
            ) : null;
            const renderImageCredit = (item: DailyReportSummary) => item.heroImageUrl && item.heroImageCredit ? (
              <div className="daily-report-image-credit">
                <span>{item.heroImageCredit}</span>
                {item.heroImageSourceUrl && <a href={item.heroImageSourceUrl} target="_blank" rel="noopener noreferrer">图片来源</a>}
                {item.heroImageLicenseUrl && item.heroImageLicenseUrl !== item.heroImageSourceUrl && <a href={item.heroImageLicenseUrl} target="_blank" rel="noopener noreferrer">许可说明</a>}
              </div>
            ) : null;
            const isWidePlaceholder = (item: DailyReportSummary) => !item.rich && (item.heroImageVisualKind === 'illustration' || item.heroImageVisualKind === 'placeholder' || ['原创编辑插画，非新闻现场图片', '原创分类示意图，非新闻现场图片', '原创栏目占位图，非新闻现场图片'].includes(item.heroImageCredit || ''));
            return (
              <>
                <article className="daily-report-featured" key={latest.id}>
                  <SurfaceButton
                    type="button"
                    className={`daily-report-featured-open${(latest.heroImageUrl || (!latest.rich && latest.hours)) ? ' with-image' : ''}${isWidePlaceholder(latest) ? ' illustrated' : ''}`}
                    data-reader-key={latest.id}
                    onClick={() => openReport(latest)}
                    aria-label={`打开最新的 ${formatReportDate(latest.date)} 日报`}
                  >
                    {latest.hours && !latest.rich && <EditionPlot archive hours={latest.hours} title={latest.headline} />}
                    {latest.heroImageUrl && <img className="daily-report-featured-hero" src={latest.heroImageUrl} alt="" aria-hidden="true" />}
                    <div className="daily-report-featured-body">
                      {!dot && <div className="daily-report-featured-kicker">最新日报</div>}
                      <div className="daily-report-card-topline">
                        <span className="daily-report-card-date">{formatReportDate(latest.date)}{dot && latest.dotUpdate ? " · 加更 " + latest.dotUpdate : ""}</span>
                        <span className="daily-report-source-meta">
                          <span className={`daily-report-source-badge ${latest.source}`}>{sourceLabel[latest.source]}</span>
                          <span className={`daily-report-email-status ${latest.emailStatus.toLowerCase()}`}>
                            <Mail size={13} /> {emailStatusLabel[latest.emailStatus]}
                          </span>
                        </span>
                      </div>
                      {latest.headline && <h2 className="daily-report-featured-headline">{dot ? <LeadTitle title={latest.headline} /> : latest.headline}</h2>}
                      <p>{latest.excerpt || '这份日报没有可显示的摘要。'}</p>
                      <span className="daily-report-card-meta">更新于 {formatUpdatedAt(latest.updatedAt)} <span aria-hidden="true">→</span></span>
                    </div>
                  </SurfaceButton>
                  {renderImageCredit(latest)}
                  {renderEmailRetry(latest)}
                </article>

                {past.length > 0 && (
                  <section className="daily-report-history" aria-labelledby="daily-report-history-title">
                    <div className="daily-report-history-heading">
                      <div>
                        {!dot && <div className="daily-reports-eyebrow">ARCHIVE</div>}
                        <h2 id="daily-report-history-title">历史日报</h2>
                      </div>
                      {dot ? <SearchField label="搜索往期" placeholder="搜索往期" value={query} onValueChange={search} /> : <span>{history.length} 份已加载</span>}
                    </div>
                    <div className="daily-reports-history-list">
                      {!history.length && <p>已加载的往期中没有匹配结果</p>}
                      {history.map(item => (
                        <article className="daily-report-card" key={item.id}>
                          <SurfaceButton
                            type="button"
                            className={`daily-report-card-open${item.heroImageUrl ? ' with-image' : ''}${isWidePlaceholder(item) ? ' illustrated' : ''}`}
                            data-reader-key={item.id}
                            onClick={() => openReport(item)}
                            aria-label={`打开 ${formatReportDate(item.date)} 日报`}
                          >
                            {item.heroImageUrl && <img className="daily-report-card-hero" src={item.heroImageUrl} alt="" aria-hidden="true" />}
                            <div className="daily-report-card-body">
                              <div className="daily-report-card-topline">
                                <span className="daily-report-card-date">{dot ? item.date.slice(5).replace('-', ' / ') : formatReportDate(item.date)}</span>
                                <span className="daily-report-source-meta">
                                  <span className={`daily-report-source-badge ${item.source}`}>{sourceLabel[item.source]}</span>
                                  <span className={`daily-report-email-status ${item.emailStatus.toLowerCase()}`}>
                                    <Mail size={13} /> {emailStatusLabel[item.emailStatus]}
                                  </span>
                                </span>
                              </div>
                              {(item.headline || dot && item.excerpt) && <h3 className="daily-report-card-headline">{item.headline || item.excerpt}</h3>}
                              <p>{item.excerpt || '这份日报没有可显示的摘要。'}</p>
                              <span className="daily-report-card-meta">更新于 {formatUpdatedAt(item.updatedAt)} <span aria-hidden="true">→</span></span>
                            </div>
                          </SurfaceButton>
                          {renderImageCredit(item)}
                          {renderEmailRetry(item)}
                        </article>
                      ))}
                    </div>
                  </section>
                )}
                {hasMore && (
                  <button type="button" className="daily-report-load-more" onClick={() => void loadMore()} disabled={loadingMore}>
                    <RefreshCw size={15} className={loadingMore ? 'spin' : undefined} />
                    {loadingMore ? '正在加载…' : `加载更多 ${HISTORY_PAGE_SIZE} 份日报`}
                  </button>
                )}
              </>
            );
          })()}
        </div>
      ) : (
        <div className="daily-report-state">
          <FileText size={34} />
          <strong>还没有日报</strong>
        </div>
      )}
    </div>
  );
}

export function DailyReportReaderPage() {
  const confirmation = useActionConfirmation();
  // This route bypasses AppContent; restore the saved theme on direct opens too.
  const {theme,toggleTheme} = useTheme();
  const { authHeaders, user } = useAuth();
  const navigate = useNavigate();
  const { date } = useParams<{ date: string }>();
  const [searchParams, setSearchParams] = useReportParams();
  const requestedSource = searchParams.get('source') === 'cloud' || searchParams.get('source') === 'local'
    ? searchParams.get('source') as DailyReportSource
    : undefined;
  const edition = searchParams.get('edition');
  const [reportData, setReport] = useState<DailyReport | null>(null);
  const identity = [user?.id,'report',date,requestedSource,edition].join(':');
  const [loadedIdentity, setLoadedIdentity] = useState('');
  const report = loadedIdentity === identity ? reportData : null;
  const [dateReports, setDateReports] = useState<DailyReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<HTMLElement>(null);
  const loadGeneration = useRef(0);
  useReadingReturn(user?.id, identity, readerRef, !loading && !!report);

  useEffect(() => {
    if (user?.id && !loading && !error && report && (report.html || report.stories?.length)) markReportRead(user.id, report);
  }, [user?.id, loading, error, report]);

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setLoading(true);
    setError(null);
    try {
      if (!date) throw new Error('日报日期无效');
      const query = new URLSearchParams();
      if (requestedSource) query.set('source', requestedSource);
      query.set('view', 'received');
      if (edition) query.set('edition', edition);
      const sourceQuery = `?${query.toString()}`;
      const response = await fetch(`/api/daily-reports/${encodeURIComponent(date)}${sourceQuery}`, { headers: authHeaders() });
      if (!response.ok) throw await readError(response, '日报加载失败');
      const result = await response.json();
      if (generation !== loadGeneration.current) return;
      setLoadedIdentity(identity);
      const item = result.report ? normalizeReportSummary(result.report) as DailyReport : null;
      setReport(item && isPublished(item) ? item : null);
      setDateReports((result.reports || []).map(normalizeReportSummary).filter(isPublished));
    } catch (loadError) {
      if (generation === loadGeneration.current) setError(loadError instanceof Error ? loadError.message : '日报加载失败');
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [authHeaders, date, requestedSource, edition, identity]);

  useReconnectRead(!!error && !report, load);
  useEffect(() => { void load(); }, [load]);

  const returnToList = useCallback(() => {
    navigate('/reports');
  }, [navigate]);

  const closeMoreMenu = useCallback(() => {
    setMoreMenuOpen(false);
    window.setTimeout(() => moreButtonRef.current?.focus(), 0);
  }, []);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (moreMenuRef.current?.contains(target) || moreButtonRef.current?.contains(target))) return;
      closeMoreMenu();
    };
    const handleMenuEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      closeMoreMenu();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleMenuEscape, true);
    const firstAction = moreMenuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"], button:not(:disabled)');
    firstAction?.focus();
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleMenuEscape, true);
    };
  }, [closeMoreMenu, moreMenuOpen]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][data-open], [role="listbox"][data-open]')) return;
      event.preventDefault();
      if (moreMenuOpen) closeMoreMenu();
      else returnToList();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [closeMoreMenu, moreMenuOpen, returnToList]);

  useEffect(() => {
    if (!report) setMoreMenuOpen(false);
  }, [report]);

  const isNewsletter = report?.html.includes('daily-newsletter') === true;

  const chooseSource = (source: DailyReportSource) => {
    closeMoreMenu();
    const next = new URLSearchParams(searchParams);
    next.set('source', source);
    setSearchParams(next);
  };

  const sendEmail = async () => {
    if (!date || !report || report.deliveryStatus !== 'RECEIVED' || sendingEmail) return;
    await confirmation.run({ title: "重新发送日报邮件？", description: `将把 ${formatReportDate(date)} 的当前日报重新发送到已配置的收件邮箱，是否继续？`, confirmLabel: "重新发送" }, async () => {
      setSendingEmail(true);
      setError(null);
      try {
        const response = await fetch(`/api/daily-reports/${encodeURIComponent(date)}/send`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true, source: report.source }),
        });
        if (!response.ok) throw await readError(response, '日报邮件发送失败');
        await load();
      } catch (sendError) {
        setError(sendError instanceof Error ? sendError.message : '日报邮件发送失败');
       throw sendError; } finally {
        setSendingEmail(false);
      }
    });
  };

  const sourceOptions = dateReports.length ? dateReports : report ? [report] : [];

  if (report?.rich && report.stories?.length && report.deliveryStatus==='RECEIVED' && !report.shadow && user) {
    return <main className="daily-report-reader-page rd-page" ref={readerRef}>
      <DotReader key={user.id+report.contentHash} report={report} editions={sourceOptions}
        goBack={returnToList} dark={theme==='dark'} toggleTheme={toggleTheme}/>
    </main>;
  }

  return (
    <main className="daily-report-reader-page" ref={readerRef} aria-busy={loading}>{confirmation.dialog}
      <div className="daily-report-reader-toolbar">
        <div className="daily-report-reader-toolbar-row">
          <button type="button" className="daily-report-back" onClick={returnToList} aria-label="返回日报列表">
            <ArrowLeft size={16} aria-hidden="true" />
            <span>返回日报</span>
          </button>
          {report?.stories && report.deliveryStatus === 'RECEIVED' ? <>
            <span className="edition-stamp">{date}</span>
            {dateReports.length > 1 && <div className="edition-picker"><Select label="同日版本" value={report.contentHash}
              options={dateReports.map(r => ({ value:r.contentHash, label:r.dotUpdate ? '加更 ' + r.dotUpdate : '正刊' }))}
              onValueChange={value=>{if(value)setSearchParams({edition:value})}}/></div>}
          </> : <div className="daily-report-more-wrap">
            <button
              ref={moreButtonRef}
              type="button"
              className="daily-report-more-button"
              onClick={() => setMoreMenuOpen(open => !open)}
              disabled={!report}
              aria-expanded={moreMenuOpen}
              aria-controls="daily-report-more-menu"
              aria-haspopup="menu"
            >
              <MoreHorizontal size={17} aria-hidden="true" />
              <span>更多</span>
            </button>
            {moreMenuOpen && report && (
              <div ref={moreMenuRef} id="daily-report-more-menu" className="daily-report-more-menu" role="menu" aria-label="日报更多操作">
                <button type="button" role="menuitem" className="daily-report-send-button daily-report-menu-send" disabled={loading}
                  onClick={() => { setMoreMenuOpen(false); void load(); }}><RefreshCw size={14} />刷新正文</button>
                <div className="daily-report-menu-field">
                  <span className="daily-report-menu-label">来源</span>
                  <div className="daily-report-source-menu-list" aria-label="来源与接收状态">
                    {sourceOptions.length === 1 ? (
                      <div className="daily-report-source-menu-single" role="status">
                        <Check size={14} aria-hidden="true" />
                        <span>{sourceLabel[sourceOptions[0].source]}</span>
                      </div>
                    ) : sourceOptions.map(item => (
                      <SurfaceButton
                        key={item.source}
                        type="button"
                        role="menuitemradio"
                        aria-checked={item.source === report.source}
                        className={`daily-report-source-menu-option${item.source === report.source ? ' active' : ''}`}
                        onClick={() => chooseSource(item.source)}
                      >
                        <span className="daily-report-source-menu-check" aria-hidden="true">{item.source === report.source && <Check size={14} />}</span>
                        <span>{sourceLabel[item.source]}</span>
                      </SurfaceButton>
                    ))}
                  </div>
                </div>
                <div className="daily-report-menu-status-row">
                  <span className="daily-report-menu-label">邮件状态</span>
                  <span className={`daily-report-email-status ${report.emailStatus.toLowerCase()}`}><Mail size={13} />{emailStatusLabel[report.emailStatus]}</span>
                </div>
                  <button
                    type="button"
                    role="menuitem"
                    className="daily-report-send-button daily-report-menu-send"
                    onClick={() => void sendEmail()}
                    disabled={sendingEmail}
                    aria-label={`手动发送 ${formatReportDate(report.date)} ${sourceLabel[report.source]}日报邮件`}
                  >
                    <Mail size={14} />
                    {sendingEmail ? '正在排队…' : report.emailStatus === 'SENT' ? '重新发送邮件' : '发送日报邮件'}
                  </button>
              </div>
            )}
          </div>}
        </div>
      </div>

      {error && report && <div className="daily-report-notice" role="alert">
        <span>{error}。已保留当前内容。</span>
        <button type="button" className="daily-report-retry-button" onClick={() => void load()} disabled={loading}>重试刷新</button>
      </div>}
      {loading && !report ? (
        <div className="daily-report-reader-state"><RefreshCw size={22} className="spin" /><span>正在加载日报…</span></div>
      ) : error && !report ? (
        <div className="daily-report-reader-state" role="alert">
          <FileText size={30} />
          <strong>日报暂时无法加载</strong>
          <span>{error}</span>
          <button type="button" className="daily-report-retry-button" onClick={() => void load()}>重试</button>
        </div>
      ) : report ? (
        <div className={`daily-report-reader-content ${isNewsletter ? 'is-newsletter' : 'is-legacy'}`}>
          {report.mediaReceipt?.warnings.includes('NO_IMAGES') && <div className="daily-report-notice media" role="status">
            本篇暂无配图。{report.mediaReceipt.mediaFailureCount > 0 ? '图片获取或校验未全部成功。' : report.mediaReceipt.noImageReason === 'no_reliable_source' ? '已检索，但没有找到可靠且相关的图片。' : report.mediaReceipt.noImageReason === 'search_unavailable' ? '本次图片检索不可用。' : '生成端尚未说明未配图的原因。'}
            {report.mediaReceipt.warnings.includes('REPEATED_NO_IMAGES') && `最近连续 ${report.mediaReceipt.consecutiveNoImageReports} 篇同来源日报无图，需要检查选图步骤。`}
            {report.mediaReceipt.warnings.includes('REPLACES_ILLUSTRATED_REPORT') && '同日上一版曾有配图，本版没有沿用旧图。'}
          </div>}
          {report.stories && report.hours ? <DotEdition stories={report.stories} hours={report.hours} day={report.day}
            status={report.emailStatus === 'DISABLED' ? '' : emailStatusLabel[report.emailStatus]} />
            : <div className="daily-report-markdown daily-report-reader-markdown" dangerouslySetInnerHTML={{ __html: report.html }} />}
        </div>
      ) : (
        <div className="daily-report-reader-state">
          <FileText size={30} />
          <strong>找不到这一天的日报</strong>
          <span>请返回列表选择已有日期。</span>
        </div>
      )}
    </main>
  );
}
