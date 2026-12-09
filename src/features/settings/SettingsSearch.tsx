import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Search, X } from 'lucide-react';
import { useLocation,useNavigate } from 'react-router-dom';
import { useMobileLayout } from '../../hooks/useVisualViewport';
import { useOverlayBackStack } from '../../hooks/useOverlayBackStack';
import { useAuth } from '../../hooks/useAuth';
import { isAndroid } from '../../services/android-bridge';
import { Button,IconButton,Input } from '../../ui';
import { moduleSettingsPath } from '../../utils/module-settings';
import { findSettings } from '../../utils/settings-registry';
export function SettingsSearch({ onExpandedChange }: { onExpandedChange?: (expanded: boolean) => void }) {
  const [query, setQuery] = useState(''), [open, setOpen] = useState(false), [selected, setSelected] = useState(0);
  const mobile = useMobileLayout();
  const [expanded, setExpanded] = useState(false);
  const input = useRef<HTMLInputElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLDivElement>(null);
  const { user } = useAuth(), location = useLocation(), navigate = useNavigate();
  useEffect(() => { setExpanded(false); setOpen(false); }, [mobile]);
  useEffect(() => { onExpandedChange?.(mobile && expanded); }, [mobile, expanded, onExpandedChange]);
  const collapse = () => {
    setOpen(false);
    setExpanded(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useOverlayBackStack(mobile && expanded, search, collapse);
  const android = isAndroid();
  const results = findSettings(query, user?.role === 'admin')
    .filter(item => android || (item.id !== 'android-notification-permission'
      && (item.id !== 'android-notification-diagnostics' || query.includes('诊断'))));
  const choose = (id: string) => {
    setQuery(''); setOpen(false); setExpanded(false);
    const target = moduleSettingsPath(id);
    if (target) navigate(id === 'android-notification-diagnostics' ? target : `${target}?settings=${encodeURIComponent(id)}`, { state: location.state });
  };
  return <div ref={search} className="settings-search" data-expanded={mobile && expanded || undefined} data-settings-search-open={open && !!query}
    onBlur={event => { if (!mobile && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing && (mobile ? expanded : open)) {
        event.preventDefault(); event.stopPropagation();
        if (mobile) collapse(); else setOpen(false);
      }
    }}>
    {(!mobile || expanded) && <div className="settings-search-field" id="settings-header-search-field">
    <Input ref={input} id="orbit-settings-search" role="combobox" aria-label="搜索设置" aria-autocomplete="list" aria-expanded={open && !!query} aria-controls={open && query ? 'orbit-settings-search-results' : undefined} aria-activedescendant={open && query && results[selected] ? `setting-result-${results[selected].id}` : undefined} type="search" inputMode="search" enterKeyHint="search" placeholder="搜索设置" autoComplete="off" autoCorrect="off" spellCheck={false} value={query} onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setSelected(0); setOpen(true); }} onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); setSelected(value => Math.max(0, Math.min(results.length - 1, value + (event.key === 'ArrowDown' ? 1 : -1)))); }
      if (event.key === 'Enter' && open && query && results[selected]) { event.preventDefault(); choose(results[selected].id); }
    }} />
    {open && query && <div className="settings-search-results" id="orbit-settings-search-results" role="listbox" aria-label="设置搜索结果">{results.length ? results.map((item, index) => <Button key={item.id} variant="quiet" id={`setting-result-${item.id}`} role="option" aria-selected={index === selected} onMouseDown={event => event.preventDefault()} onClick={() => choose(item.id)}><strong>{item.label}</strong><span className="oui-help">{item.description || item.section}</span></Button>) : <p role="status">没有匹配的设置项</p>}</div>}
    </div>}
    {mobile && <IconButton ref={trigger} label={expanded ? '关闭设置搜索' : '搜索设置'} variant="quiet" aria-expanded={expanded} aria-controls={expanded ? 'settings-header-search-field' : undefined} onClick={() => {
      if (expanded) { collapse(); return; }
      flushSync(() => setExpanded(true));
      input.current?.focus({ preventScroll: true });
    }}>{expanded ? <X size={19} aria-hidden="true" /> : <Search size={19} aria-hidden="true" />}</IconButton>}
  </div>;
}
