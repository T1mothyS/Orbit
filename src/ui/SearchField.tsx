import { forwardRef, useRef, type InputHTMLAttributes } from 'react';
import { LoaderCircle, Search, X } from 'lucide-react';
import { IconButton } from './Button';
import { Input } from './Fields';

export interface SearchFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'defaultValue'> {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  loading?: boolean;
  pairedWithSegments?: boolean;
  clearLabel?: string;
  focusIndicator?: 'ring' | 'border';
}

export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField({
  label, value, onValueChange, loading, pairedWithSegments, clearLabel = '清除搜索', className = '', disabled, readOnly, ...props
}, ref) {
  const input = useRef<HTMLInputElement | null>(null);
  return <div className={`oui-search-field${pairedWithSegments ? ' oui-search-field--segmented' : ''} ${className}`}>
    <Search className="oui-search-icon" size={18} strokeWidth={1.5} aria-hidden="true" />
    <Input {...props} ref={node => { input.current = node; if (typeof ref === 'function') ref(node); else if (ref) ref.current = node; }}
      aria-label={label} type="search" autoComplete="off" value={value} disabled={disabled} readOnly={readOnly}
      onChange={event => onValueChange(event.target.value)} />
    <span className="oui-search-actions">
      {loading && <span role="status" aria-label="搜索中"><LoaderCircle className="oui-spinner" size={16} aria-hidden="true" /></span>}
      {value && !readOnly && <IconButton variant="quiet" label={clearLabel} disabled={disabled}
        onClick={() => { onValueChange(''); input.current?.focus(); }}><X size={17} strokeWidth={1.5} /></IconButton>}
    </span>
  </div>;
});
