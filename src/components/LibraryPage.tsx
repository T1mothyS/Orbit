import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { useLibrarySort } from './library/useLibrarySort';
import { readLibrary, type LibraryFilters, type LibrarySummary } from './library/readLibrary';
import { ArrowDown, ArrowUp, BookOpen, RefreshCw, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { IconButton, ReadFailure, Popover, Select, SurfaceButton } from '../ui';
import { lazy, useCallback, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ExperiencePage } from './library/ExperiencePage';
import { useAuth } from '../hooks/useAuth';
import { useReadingReturn } from '../hooks/useReadingReturn';
import { FeatureBoundary } from './FeatureBoundary';
import { DEFAULT_LIBRARY_SORT, formatTime, kindLabels, LibrarySort, LibraryType, sortLabels, statusLabels, typeLabels } from './library/library-shared';
import './library/library.css';

const LibraryDetailPage = lazy(() => import('./library/LibraryDetailPage').then(module => ({ default: module.LibraryDetailPage })));

const orderFields = [
  { label: '名称', first: 'title_asc', reverse: 'title_desc' },
  { label: '创建', first: 'created_desc', reverse: 'created_asc' },
  { label: '修改', first: 'updated_desc', reverse: 'updated_asc' },
] as const;

function OrderButtons({ order, change, locked }: {
  order: LibrarySort; change: (value: LibrarySort) => void; locked: boolean;
}) {
  return <div className="library-order" role="group" aria-label="排序方式">
    {orderFields.map(({ label, first, reverse }) => {
      const active = order === first || order === reverse;
      const next = order === first ? reverse : first;
      const Direction = order.endsWith('_asc') ? ArrowUp : ArrowDown;
      return <SurfaceButton key={label} aria-pressed={active} aria-disabled={locked || undefined}
        aria-label={active ? `${sortLabels[order]}，切换为${sortLabels[next]}` : `按${sortLabels[next]}`}
        onKeyDown={event => { if (event.repeat && event.key === 'Enter') event.preventDefault(); }}
        onClick={() => { if (!locked) change(next); }}>
        {label}{active && <Direction size={14} aria-hidden="true" />}
      </SurfaceButton>;
    })}
  </div>;
}

function LibraryHomePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const request = usePageRequest();
  const [kind, setKind] = useState<LibraryFilters['kind']>('all');
  const [type, setType] = useState<LibraryFilters['type']>('all');
  const [status, setStatus] = useState<LibraryFilters['status']>('active');
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { sort, save, saving: sortSaving, ready: sortPreferenceReady, locked, progress, error: preferenceError, retry } = useLibrarySort(request);
  const read = useCallback(async (signal: AbortSignal) => sortPreferenceReady
    ? readLibrary(request, { status, kind, type, sort }, signal) : undefined,
  [sortPreferenceReady, request, status, kind, type, sort]);
  const { data, error, loading: reading, load } = useSnapshotRead(read);
  const loading = !sortPreferenceReady || reading || (!error && !data);
  const entries = data?.items ?? [];
  const listRef = useRef<HTMLDivElement>(null);
  useReadingReturn(user?.id, 'library-list', listRef, !loading && !error && !!data,
    { kind, type, status }, saved => {
      setKind(saved.kind); setType(saved.type); setStatus(saved.status);
    });

  const heading = useRef<HTMLHeadingElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const feedback = preferenceError ? <ReadFailure message={preferenceError} onRetry={() => {
    // Retrying removes the action. Leave keyboard focus in the active surface.
    (filtersOpen ? fields : heading).current?.focus();
    retry();
  }} /> : progress && (sortPreferenceReady || filtersOpen) && <p role="status" className="oui-help">{progress}</p>;

  const changeFilters = (value: LibraryFilters) => {
    setKind(value.kind); setType(value.type); setStatus(value.status);
    void save(value.sort);
  };
  const conditions = [
    ...(type === 'all' ? [] : [{ label: typeLabels[type], clear: () => setType('all') }]),
    ...(kind === 'all' ? [] : [{ label: kindLabels[kind], clear: () => setKind('all') }]),
    ...(status === 'active' ? [] : [{ label: status === 'all' ? '全部状态' : statusLabels[status], clear: () => setStatus('active') }]),
  ];
  const filterCount = conditions.length;
  const canReset = filterCount > 0 || (!locked && sort !== DEFAULT_LIBRARY_SORT);
  const filterFields = (value: LibraryFilters, change: (value: LibraryFilters) => void, disabled = false) => <>
    <label>类型<Select variant="inline" label="筛选内容类型" value={value.type} disabled={disabled} onValueChange={next => change({ ...value, type: (next || 'all') as typeof type })} options={[{value:'all',label:'全部类型'}, ...(Object.keys(typeLabels) as LibraryType[]).map(value => ({value,label:typeLabels[value]}))]} /></label>
    <label>形态<Select variant="inline" label="筛选内容形态" value={value.kind} disabled={disabled} onValueChange={next => change({ ...value, kind: (next || 'all') as typeof kind })} options={[{value:'all',label:'全部形态'},{value:'article',label:'正式知识'},{value:'fragment',label:'知识碎片'}]} /></label>
    <label>状态<Select variant="inline" label="筛选内容状态" value={value.status} disabled={disabled} onValueChange={next => change({ ...value, status: (next || 'active') as typeof status })} options={[{value:'active',label:'有效内容'},{value:'draft',label:'草稿'},{value:'archived',label:'已归档'},{value:'all',label:'全部状态'}]} /></label>
    <label>排序<Select variant="inline" label="知识库排序" value={value.sort} disabled={disabled || locked} onValueChange={next => change({ ...value, sort: (next || DEFAULT_LIBRARY_SORT) as LibrarySort })} options={(Object.keys(sortLabels) as LibrarySort[]).map(value => ({value,label:sortLabels[value]}))} /></label>
  </>;

  return (
    <div className="oui-root library-page" ref={listRef} aria-busy={loading}>
      <header className="library-header">
        <div>
          <h1 ref={heading} tabIndex={-1}>知识库</h1>
        </div>
        <div className="library-header-actions">
          <div className="library-filter-control"><Popover title="筛选与排序" open={filtersOpen} onOpenChange={setFiltersOpen} align="end" className="library-filter-popover" trigger={<IconButton ref={filterTrigger} label="筛选与排序" title="筛选与排序" variant="quiet" disabled={!sortPreferenceReady && !filtersOpen}><SlidersHorizontal size={16} strokeWidth={1.8} aria-hidden="true" /></IconButton>}>
            <div className="library-filters" ref={fields} tabIndex={-1} role="group" aria-label="筛选条件和排序">{filterFields({ kind, type, status, sort }, changeFilters, !sortPreferenceReady)}</div>
            {feedback}
            <div className="library-filter-footer"><IconButton label="重置" title="重置" variant="quiet" disabled={!canReset || sortSaving} onClick={() => changeFilters({kind:'all',type:'all',status:'active',sort:DEFAULT_LIBRARY_SORT})}><RotateCcw size={16} aria-hidden="true" /></IconButton><span role="status">{filterCount > 0 && `${filterCount} 项非默认条件`}</span></div>
          </Popover>{filterCount > 0 && <span className="library-filter-count" aria-label={`${filterCount} 项非默认条件`}>{filterCount}</span>}</div>
        </div>
      </header>

      {!filtersOpen && feedback}
      {error && <ReadFailure message={error} onRetry={() => void load()} />}
      {filterCount > 0 && <div className="library-conditions">
        {conditions.map(({ label, clear }) => <SurfaceButton key={label} aria-label={`清除筛选 ${label}`}
          onClick={() => { clear(); filterTrigger.current?.focus(); }}>
          {label}<X size={14} aria-hidden="true" />
        </SurfaceButton>)}
      </div>}
      {sortPreferenceReady && <div className="library-list-meta">
        {data && !error && !loading && <span>显示 {entries.length} 条，共 {data.total} 条</span>}
        <OrderButtons order={sort} change={save} locked={locked} />
      </div>}
      {loading && !entries.length ? (
        <div className="library-state"><RefreshCw size={24} className="spin" /><span>正在加载知识库…</span></div>
      ) : error && !entries.length ? null : entries.length ? (
        <div className="library-grid">
          {entries.map(entry => <LibraryCard key={entry.id} entry={entry} onOpen={() => navigate(`/library/${entry.id}`)} />)}
        </div>
      ) : (
        <div className="library-state library-empty">
          <BookOpen size={34} aria-hidden="true" />
          <strong>还没有符合条件的内容</strong>
          <span>{filterCount ? '点上方的筛选条件即可清除。' : '可以记录经历，或在知识库V2项目处理材料后上传。'}</span>
        </div>
      )}
    </div>
  );
}

function LibraryCard({ entry, onOpen }: { entry: LibrarySummary; onOpen: () => void }) {
  const displayTitle = entry.title || entry.summary || '未命名知识碎片';
  return (
    <article className={`library-card ${entry.kind}`}>
      <button type="button" className="library-card-open" data-reader-key={entry.id} onClick={onOpen} aria-label={`打开 ${displayTitle}`}>
        <div className="library-card-topline"><span className={`library-kind-badge ${entry.kind}`}>{kindLabels[entry.kind]}</span><span className="library-type-label">{typeLabels[entry.type]}</span></div>
        <h2>{displayTitle}</h2>
        <p>{entry.summary || '暂无摘要，打开正文查看。'}</p>
        <div className="library-card-tags">{entry.tags.slice(0, 5).map(tag => <span key={tag}>#{tag}</span>)}</div>
        <div className="library-card-footer"><span>{statusLabels[entry.status]}</span><span>{formatTime(entry.updatedAt)} <b aria-hidden="true">→</b></span></div>
      </button>
    </article>
  );
}
export function LibraryPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  if (location.pathname.startsWith('/library/experience')) return <ExperiencePage />;
  return id ? <FeatureBoundary key={id} navigation={<Link className="feature-reader-back" to="/library" aria-label="返回知识库">←</Link>}><LibraryDetailPage id={id} /></FeatureBoundary> : <LibraryHomePage />;
}
