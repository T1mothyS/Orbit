import { useReconnectRead } from '../hooks/useReconnectRead';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import { Button } from './Button';
import type { SelectOption } from './Fields';
import { PickerOverlay, usePickerOpen, useTouchPicker, type PickerTriggerProps } from './PickerOverlay';
import { SearchField } from './SearchField';

interface SelectPickerCommon extends PickerTriggerProps {
  label: string;
  options?: readonly SelectOption[];
  placeholder?: string;
  searchable?: boolean;
  onSearch?: (query: string, signal: AbortSignal) => readonly SelectOption[] | Promise<readonly SelectOption[]>;
  searchPlaceholder?: string;
  disabled?: boolean;
  clearable?: boolean;
}

export type SelectSheetProps = SelectPickerCommon & (
  | { multiple?: false; value: string | null; onValueChange: (value: string | null) => void }
  | { multiple: true; value: readonly string[]; onValueChange: (value: string[]) => void }
);
export type SearchableSelectProps = Omit<SelectPickerCommon, 'searchable'> & (
  | { multiple?: false; value: string | null; onValueChange: (value: string | null) => void }
  | { multiple: true; value: readonly string[]; onValueChange: (value: string[]) => void }
);

const noOptions: readonly SelectOption[] = [];
type Results = { status: 'loading' | 'error' } | { status: 'ready'; options: readonly SelectOption[] };

function SelectResults({
  label, options, onSearch, searchable, searchPlaceholder, selected, multiple, clearable, selectedLabel,
  choose, clear, searchRef, listRef,
}: {
  label: string; options: readonly SelectOption[]; onSearch?: SelectPickerCommon['onSearch'];
  searchable: boolean; searchPlaceholder: string; selected: readonly string[]; multiple: boolean; clearable: boolean;
  selectedLabel: (value: string) => string; choose: (option: SelectOption) => void; clear: () => void;
  searchRef: React.RefObject<HTMLInputElement>; listRef: React.RefObject<HTMLDivElement>;
}) {
  const [query, setQuery] = useState('');
  const [request, setRequest] = useState<{ query: string; results: Results }>();
  const [retry, setRetry] = useState(0);
  const [highlight, setHighlight] = useState<string>();
  const id = useId();
  useEffect(() => {
    if (!onSearch) return;
    const controller = new AbortController();
    // Coalesce rapid typing. Abort on query change, dismissal, and unmount.
    const timer = window.setTimeout(async () => {
      try {
        const found = await onSearch(query.trim(), controller.signal);
        if (!controller.signal.aborted) setRequest({ query, results: { status: 'ready', options: found } });
      } catch {
        if (!controller.signal.aborted) setRequest({ query, results: { status: 'error' } });
      }
    }, 160);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [onSearch, query, retry]);

  const needle = query.trim().toLocaleLowerCase();
  const results: Results = onSearch
    ? request?.query === query ? request.results : { status: 'loading' }
    : { status: 'ready', options: options.filter(option => !needle || option.label.toLocaleLowerCase().includes(needle) || option.value.toLocaleLowerCase().includes(needle)) };
  const searchAgain = useCallback(async () => {
    setRequest(undefined);
    setRetry(attempt => attempt + 1);
  }, []);
  useReconnectRead(results.status === 'error', searchAgain);
  const items = results.status === 'ready' ? results.options : noOptions;
  const enabled = items.filter(option => !option.disabled);
  const active = enabled.find(option => option.value === highlight) ?? enabled.find(option => selected.includes(option.value)) ?? enabled[0];
  const optionId = (value: string) => `${id}-${items.findIndex(option => option.value === value)}`;
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (!active) return;
    const index = enabled.indexOf(active);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: enabled.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      const option = enabled[Math.max(0, Math.min(enabled.length - 1, next))];
      setHighlight(option.value);
      document.getElementById(optionId(option.value))?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    }
  }
  return <div className="oui-search-select">
    {searchable && <SearchField ref={searchRef} label={`搜索${label}`} placeholder={searchPlaceholder} value={query}
      loading={results.status === 'loading'} onValueChange={next => { setQuery(next); setRequest(undefined); setHighlight(undefined); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'ArrowDown' && active) { event.preventDefault(); listRef.current?.focus(); }
        if (event.key === 'Enter') { event.preventDefault(); if (active) choose(active); }
      }} />}
    {selected.length > 0 && <div className="oui-select-current">
      <div className="oui-select-current-values">
        <span className="oui-help">已选</span>
        {selected.map(value => multiple
          ? <Button key={value} variant="quiet" className="oui-tag-chip" aria-label={`移除${selectedLabel(value)}`}
            onClick={() => choose({ value, label: selectedLabel(value) })}>{selectedLabel(value)}<X size={14} aria-hidden="true" /></Button>
          : <span key={value}>{selectedLabel(value)}</span>)}
      </div>
      {clearable && <Button variant="quiet" size="small" onClick={clear}>清除选择</Button>}
    </div>}
    {results.status === 'loading' && <p className="oui-help" role="status">正在查找选项…</p>}
    {results.status === 'error' && <div className="oui-select-feedback" role="alert"><span>搜索失败，请重试。</span>
      <Button onClick={() => { void searchAgain(); searchRef.current?.focus(); }}>重试搜索</Button></div>}
    {results.status === 'ready' && !items.length && <p className="oui-help" role="status">{needle ? '没有匹配的结果' : '暂无可选项'}</p>}
    <div ref={listRef} role="listbox" aria-multiselectable={multiple || undefined} aria-label={label}
      tabIndex={items.length ? 0 : -1} aria-activedescendant={active && optionId(active.value)}
      className="oui-search-options" data-no-orbit-swipe onKeyDown={move}>
      {items.map(option => {
        const checked = selected.includes(option.value);
        return <div id={optionId(option.value)} className="oui-option" key={option.value} role="option" aria-selected={checked}
          aria-disabled={option.disabled || undefined} data-disabled={option.disabled || undefined}
          data-active={active?.value === option.value || undefined} onClick={() => {
            if (option.disabled) return;
            setHighlight(option.value);
            listRef.current?.focus({ preventScroll: true });
            choose(option);
          }}>
          <span>{option.label}</span>{checked && <Check size={16} strokeWidth={1.5} aria-hidden="true" />}
        </div>;
      })}
    </div>
  </div>;
}

/** Responsive option list. Use searchable or SearchableSelect for local/async search. */
export function SelectSheet(props: SelectSheetProps) {
  const { label, options = noOptions, placeholder = '请选择', searchPlaceholder = '输入关键词',
    disabled = false, clearable = false, trigger, anchorRef, onSearch } = props;
  const searchable = props.searchable ?? Boolean(onSearch);
  const touch = useTouchPicker();
  const { open, setOpen } = usePickerOpen(props, disabled);
  const searchRef = useRef<HTMLInputElement>(null), listRef = useRef<HTMLDivElement>(null);
  const [known, setKnown] = useState<Record<string, string>>({});
  const selected = props.multiple ? props.value : props.value === null ? [] : [props.value];
  const selectedLabel = (value: string) => options.find(option => option.value === value)?.label
    ?? (Object.hasOwn(known, value) ? known[value] : value);

  function choose(option: SelectOption) {
    const removing = selected.includes(option.value);
    if (!removing) setKnown(previous => ({ ...previous, [option.value]: option.label }));
    if (props.multiple) {
      props.onValueChange(removing ? selected.filter(value => value !== option.value) : [...selected, option.value]);
    } else {
      props.onValueChange(option.value);
      setOpen(false);
    }
  }
  function clear() {
    if (props.multiple) props.onValueChange([]);
    else props.onValueChange(null);
    if (searchable) searchRef.current?.focus();
    else listRef.current?.focus();
  }
  const defaultTrigger = anchorRef ? undefined : <Button className="oui-select-disclosure"
    aria-label={selected.length ? `${label}，${selected.map(selectedLabel).join('、')}` : label}>
    <span>{selected.length ? selected.map(selectedLabel).join('、') : placeholder}</span><ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
  </Button>;

  return <PickerOverlay touch={touch} title={label} trigger={trigger ?? defaultTrigger} open={open} setOpen={setOpen}
    anchorRef={anchorRef} initialFocus={searchable ? searchRef : listRef} disabled={disabled} align={trigger || anchorRef ? 'end' : 'start'} className="oui-select-picker"
    footer={props.multiple && <Button variant="primary" onClick={() => setOpen(false)}>完成</Button>}>
    {open && <SelectResults label={label} options={options} onSearch={onSearch} searchable={searchable} searchPlaceholder={searchPlaceholder}
      searchRef={searchRef} listRef={listRef} selected={selected} multiple={!!props.multiple} selectedLabel={selectedLabel}
      clearable={clearable} choose={choose} clear={clear} />}
  </PickerOverlay>;
}

export function SearchableSelect(props: SearchableSelectProps) {
  return <SelectSheet {...props} searchable />;
}
