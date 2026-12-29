import { ArrowRight,BookOpen,CalendarDays,FileText,Search,StickyNote } from 'lucide-react';
import { useEffect,useMemo,useRef,useState } from 'react';
import { useLocation,useNavigate } from 'react-router-dom';
import { useSearch } from '../hooks/useSearch';
import type { SearchResult } from '../types/search';
import { ActionRow,Dialog,ReadFailure,IconButton,LoadingState,SearchField,Sheet } from '../ui';
import './shell-controls.css';

type SearchResultType = SearchResult['type'];

const TYPE_LABELS: Record<SearchResultType, string> = {
  conversation:'对话',reminder:'周期提醒',setting:'设置',tool:'Tools','activity-report':'周期报告',
  schedule: '日程',
  note: '记事',
  report: '日报',
  library: '知识库',
};

const TYPE_ICONS: Record<SearchResultType, typeof CalendarDays> = {
  conversation:FileText,reminder:CalendarDays,setting:Search,tool:FileText,'activity-report':FileText,
  schedule: CalendarDays,
  note: StickyNote,
  report: FileText,
  library: BookOpen,
};

const TYPE_ORDER: SearchResultType[] = ['setting','schedule','reminder','conversation','note','report','library','tool','activity-report'];
const searchLabel = '搜索日程、记事、日报、知识库、设置…';

export function GlobalSearch() {
  const navigate = useNavigate(), location = useLocation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchQuery = open ? query.trim() : '';
  const { data: response, error, loading, retry } = useSearch(searchQuery, 'global');
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef=useRef<HTMLButtonElement>(null);
  const commandFocus = useRef<HTMLElement | null>(null);
  const [mobile,setMobile]=useState(()=>window.innerWidth<768);
  useEffect(()=>{const media=window.matchMedia('(max-width:767px)'),update=()=>setMobile(media.matches);media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
  const Overlay=mobile?Sheet:Dialog;

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        commandFocus.current = null;
        setOpen(true);
      }
    };
    const openCommand = (event: Event) => {
      const origin = (event as CustomEvent<unknown>).detail;
      commandFocus.current = origin instanceof HTMLElement ? origin : null;
      setOpen(true);
    };
    window.addEventListener('keydown', handleShortcut);
    window.addEventListener('orbit:open-search', openCommand);
    return () => {
      window.removeEventListener('keydown', handleShortcut);
      window.removeEventListener('orbit:open-search', openCommand);
    };
  }, []);

  const grouped = useMemo(() => {
    const groups = new Map<SearchResultType, SearchResult[]>();
    for (const result of response?.results || []) {
      const current = groups.get(result.type) || [];
      current.push(result);
      groups.set(result.type, current);
    }
    return groups;
  }, [response]);

  const close = () => {
    setOpen(false);
    setQuery('');
  };

  const openResult = (result: SearchResult) => {
    close();
    if(/^\/tools\/[^/?]+/.test(result.target.path))window.location.assign(result.target.path);else navigate(result.target.path, { state: result.type === 'setting' ? { settingsReturnTo: location.pathname + location.search } : undefined });
  };

  return <>
    <IconButton ref={triggerRef} variant="quiet" className="global-search-trigger" onClick={() => { commandFocus.current = null; setOpen(true); }} label="打开全局搜索"
      title="搜索 · Ctrl K" aria-keyshortcuts="Control+K Meta+K" aria-haspopup="dialog"><Search size={19} aria-hidden="true" /></IconButton>
    <Overlay open={open} onOpenChange={next=>{if(!next)close();}} title="统一搜索" className="global-search-panel" initialFocus={mobile ? undefined : inputRef} returnFocus={() => commandFocus.current?.isConnected ? commandFocus.current : triggerRef.current}>
      <div className="global-search-head"><SearchField focusIndicator="border" ref={inputRef} inputMode="search" enterKeyHint="search"
        autoCorrect="off" spellCheck={false} value={query} onValueChange={setQuery} placeholder={searchLabel} label={searchLabel} /></div>
      <div className="global-search-body">{loading&&<LoadingState label="搜索中…"/>}{error&&<ReadFailure message={error} onRetry={() => void retry()} />}
      {!error&&searchQuery&&!loading&&response&&!response.results.length&&<p role="status" className="oui-help global-search-empty">没有找到与「{searchQuery}」相关的内容</p>}
      <div className="global-search-results">{TYPE_ORDER.map(type=>{
        const items = grouped.get(type) || [];
        if (!items.length) return null;
        const Icon = TYPE_ICONS[type];
        const groupId = 'global-search-group-' + type;
        return <section key={type} aria-labelledby={groupId}>
          <div className="global-search-group-title" id={groupId}>
            <span><Icon size={14}/>{TYPE_LABELS[type]}</span><span>{response?.counts?.[type] || items.length}</span>
          </div>
          <div className="global-search-result-list">{items.map(item => {
            const snippet = item.snippet?.trim();
            return <ActionRow key={item.type + item.id} onClick={() => openResult(item)} title={item.title}
              description={snippet === item.title.trim() ? undefined : snippet}
              trailing={<>{item.date && <time>{item.date.slice(0, 10)}</time>}<ArrowRight size={15} aria-hidden="true"/></>}/>;
          })}</div>
        </section>;
      })}</div>
      </div>
    </Overlay>
  </>;
}
