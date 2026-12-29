import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { markReportRead } from '../utils/report-reading';
import { DotEdition, EditionPlot, LeadTitle } from './DotEdition';
import { DotReader } from '../features/reports/DotReader';
import { readReportDetail, type DailyReportSource, type DailyReportSummary, type EmailStatus } from '../features/reports/report-data';
import { useReportArchive } from '../features/reports/useReportArchive';
import { Button, SearchField, SurfaceButton, ReadFailure, Select, Tooltip, useActionConfirmation } from '../ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Settings, Check, FileText, Mail, MoreHorizontal, RefreshCw } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useTheme } from '../hooks/useTheme';
import { useReadingReturn } from '../hooks/useReadingReturn';

const INITIAL_REPORT_LIMIT = 8;

const emailStatusLabel: Record<EmailStatus, string> = {
  DISABLED: '邮件未启用',
  QUEUED: '邮件排队中',
  SENT: '邮件已发送',
  FAILED: '邮件发送失败',
};

function ReportMailStatus({ status }: { status?: EmailStatus }) {
  if (!status || !Object.hasOwn(emailStatusLabel, status)) return null;
  return (
    <span className={`daily-report-email-status ${status.toLowerCase()}`}>
      <Mail size={13} /> {emailStatusLabel[status]}
    </span>
  );
}

const sourceLabel: Record<DailyReportSource, string> = {
  local: '本地',
  cloud: 'Cloud',
};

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
  if (!value || Number.isNaN(date.getTime())) return '更新时间待核对';
  return '更新于 ' + new Intl.DateTimeFormat('zh-CN', {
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
  const { user } = useAuth();
  return <ReportArchive key={user?.id} />;
}

function ReportArchive() {
  const confirmation = useActionConfirmation();
  const { authHeaders, user } = useAuth();
  const navigate = useNavigate();
  useReportParams();
  const [actionError, setActionError] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [query, search] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const [returnLimit, setReturnLimit] = useState(INITIAL_REPORT_LIMIT);
  const { reports, dot, offset, loading, loadingMore, hasMore, error, moreFailed, load, retry, loadMore, size }
    = useReportArchive(returnLimit);
  useReadingReturn(user?.id, 'reports-list:received', listRef, reports.length > 0 || (!loading && !error),
    { limit: Math.max(INITIAL_REPORT_LIMIT, offset), query }, saved => {
      setReturnLimit(Math.min(100, saved.limit));
      search(saved.query || '');
    });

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
      setActionError(null);
      try {
        const response = await fetch(`/api/notifications/${encodeURIComponent(notificationId)}/retry`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true }),
        });
        if (!response.ok) throw await readError(response, '日报邮件重试失败');
        await load();
      } catch (retryError) {
        setActionError(retryError instanceof Error ? retryError.message : '日报邮件重试失败');
       throw retryError; } finally {
        setRetryingId(null);
      }
    });
  };

  const feedback = error && <ReadFailure message={error} onRetry={() => void retry()} />;
  const moreButton = moreFailed ? feedback : hasMore && (
    <Button className="daily-report-load-more" onClick={() => void loadMore()} loading={loadingMore}
      disabled={loading} leadingIcon={<RefreshCw size={15} aria-hidden />}>
      {loadingMore ? '正在加载…' : `加载更多 ${size} 份日报`}
    </Button>
  );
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

      {actionError && <ReadFailure message={actionError} onRetry={() => { setActionError(null); void load(); }} />}
      {!moreFailed && feedback}

      {loading && !reports.length ? (
        <div className="daily-report-state"><RefreshCw size={22} className="spin" /><span>正在加载日报…</span></div>
      ) : error && !moreFailed && !reports.length ? null : reports.length > 0 ? (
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
                          <ReportMailStatus status={latest.emailStatus} />
                        </span>
                      </div>
                      {latest.headline && <h2 className="daily-report-featured-headline">{dot ? <LeadTitle title={latest.headline} /> : latest.headline}</h2>}
                      <p>{latest.excerpt || '这份日报没有可显示的摘要。'}</p>
                      <span className="daily-report-card-meta">{formatUpdatedAt(latest.updatedAt)} <span aria-hidden="true">→</span></span>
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
                                  <ReportMailStatus status={item.emailStatus} />
                                </span>
                              </div>
                              {(item.headline || dot && item.excerpt) && <h3 className="daily-report-card-headline">{item.headline || item.excerpt}</h3>}
                              <p>{item.excerpt || '这份日报没有可显示的摘要。'}</p>
                              <span className="daily-report-card-meta">{formatUpdatedAt(item.updatedAt)} <span aria-hidden="true">→</span></span>
                            </div>
                          </SurfaceButton>
                          {renderImageCredit(item)}
                          {renderEmailRetry(item)}
                        </article>
                      ))}
                    </div>
                  </section>
                )}
                {moreButton}
              </>
            );
          })()}
        </div>
      ) : (
        <div className="daily-report-state">
          <FileText size={34} />
          <strong>{hasMore ? '本页没有可展示的日报' : '还没有日报'}</strong>
          {moreButton}
        </div>
      )}
    </div>
  );
}

export function DailyReportReaderPage() {
  const { user } = useAuth();
  const { date } = useParams<{ date: string }>();
  const [params] = useReportParams();
  const source = params.get('source');
  const requestedSource = source === 'cloud' || source === 'local' ? source : undefined;
  const edition = params.get('edition');
  const identity = [user?.id, 'report', date, requestedSource, edition].join(':');
  // Article changes stay inside one issue. Moving to another issue also
  // retires pending reads and the previous issue's local feedback.
  return <ReportReader key={identity} identity={identity} date={date} source={requestedSource} edition={edition} />;
}

function ReportReader({ identity, date, source, edition }: {
  identity: string; date?: string; source?: DailyReportSource; edition: string | null;
}) {
  const confirmation = useActionConfirmation();
  // This route bypasses AppContent; restore the saved theme on direct opens too.
  const { theme, toggleTheme } = useTheme();
  const { authHeaders, user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const request = usePageRequest();
  const read = useMemo(() => {
    // A candidate alone is an empty first read. It cannot replace a received
    // issue already on screen for this selection.
    let received = false;
    return async (signal: AbortSignal) => {
      const result = await readReportDetail(request, date, source, edition, signal);
      signal.throwIfAborted();
      if (!result.report && received) throw new Error('未能确认已接收的日报，请重新读取。');
      received = !!result.report;
      return result;
    };
  }, [request, date, source, edition]);
  const { data, error: readErrorMessage, loading, load: reload, lastRead } = useSnapshotRead(read);
  const report = data?.report;
  const dateReports = data?.reports ?? [];
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError || readErrorMessage;
  const load = () => {
    setActionError(null);
    return reload();
  };
  const [sendingEmail, setSendingEmail] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<HTMLElement>(null);
  useReadingReturn(user?.id, identity, readerRef, !loading && !!report);

  useEffect(() => {
    if (user?.id && !loading && !error && report && (report.html || report.stories?.length)) markReportRead(user.id, report);
  }, [user?.id, loading, error, report]);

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
      setActionError(null);
      try {
        const response = await fetch(`/api/daily-reports/${encodeURIComponent(date)}/send`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true, source: report.source }),
        });
        if (!response.ok) throw await readError(response, '日报邮件发送失败');
        await load();
      } catch (sendError) {
        setActionError(sendError instanceof Error ? sendError.message : '日报邮件发送失败');
       throw sendError; } finally {
        setSendingEmail(false);
      }
    });
  };

  // A newer candidate can hide the current received source in a legacy
  // directory. Preserve that source without adding it to the edition picker.
  const sourceOptions = report && !report.stories && !dateReports.some(item => item.source === report.source)
    ? [report, ...dateReports] : dateReports;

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
                  <ReportMailStatus status={report.emailStatus} />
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
        <span>{error} 已保留当前内容。{lastRead && `上次读取于 ${lastRead.toLocaleString('zh-CN', { hour12: false })}。`}</span>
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
            status={!report.emailStatus || report.emailStatus === 'DISABLED' ? '' : emailStatusLabel[report.emailStatus]} />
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
