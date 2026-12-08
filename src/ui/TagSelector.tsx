import { useId, useRef, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { Button } from './Button';
import { Input } from './Fields';

export interface TagSelectorProps {
  label: string;
  value: readonly string[];
  onValueChange: (value: string[]) => void;
  presets: readonly string[];
  multiple?: boolean;
  maxTags?: number;
  maxLength?: number;
  disabled?: boolean;
  placeholder?: string;
  /** Optional externally owned text draft, independent of value. */
  inputValue?: string;
  onInputValueChange?: (value: string) => void;
}

export function TagSelector({
  label, value, onValueChange, presets, multiple = true, maxTags, maxLength, disabled = false, placeholder = '输入自定义标签', inputValue, onInputValueChange,
}: TagSelectorProps) {
  const [localDraft, setLocalDraft] = useState('');
  const draft = inputValue ?? localDraft;
  const setDraft = (next: string) => {
    if (inputValue === undefined) setLocalDraft(next);
    onInputValueChange?.(next);
  };
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const limit = multiple ? maxTags : 1;

  function select(tag: string) {
    if (maxLength !== undefined && Array.from(tag).length > maxLength) {
      setError(`标签最多可输入 ${maxLength} 个字符。`);
      return false;
    }
    if (multiple && limit !== undefined && value.length >= limit) {
      setError(`最多可选 ${limit} 个标签。`);
      return false;
    }
    onValueChange(multiple ? [...value, tag] : [tag]);
    setError('');
    return true;
  }
  function remove(tag: string) {
    onValueChange(value.filter(item => item !== tag));
    setError('');
  }
  function add() {
    const tag = draft.trim();
    if (!tag) { setError('请输入标签内容。'); input.current?.focus(); return; }
    if (value.includes(tag)) { setError('这个标签已选中。'); input.current?.focus(); return; }
    if (select(tag)) setDraft('');
    input.current?.focus();
  }
  return <div className="oui-tag-selector" role="group" aria-label={label} aria-disabled={disabled || undefined}>
    {!!presets.length && <div className="oui-tag-list" role="group" aria-label="预置标签">
      {[...new Set(presets)].map(tag => <Button variant="quiet" className="oui-tag-chip" key={tag} disabled={disabled} aria-pressed={value.includes(tag)}
        onClick={() => { if (value.includes(tag)) remove(tag); else select(tag); }}>
        {value.includes(tag) && <Check size={15} strokeWidth={1.5} aria-hidden="true" />}{tag}
      </Button>)}
    </div>}
    <div className="oui-tag-entry">
      <Input ref={input} aria-label="自定义标签" placeholder={placeholder} value={draft} disabled={disabled}
        aria-invalid={!!error || undefined} aria-describedby={error ? id : undefined}
        onChange={event => { setDraft(event.target.value); setError(''); }} onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault(); add();
        }} />
      <Button disabled={disabled} onClick={add} leadingIcon={<Plus size={16} strokeWidth={1.5} aria-hidden="true" />}>添加</Button>
    </div>
    {error && <p className="oui-field-error" role="alert" id={id}>{error}</p>}
    {value.length > 0 ? <div className="oui-tag-list" role="group" aria-label="已选标签">
      {value.map(tag => <Button variant="quiet" className="oui-tag-chip oui-tag-chip--selected" key={tag} disabled={disabled}
        aria-label={`移除标签 ${tag}`} onClick={() => { remove(tag); input.current?.focus(); }}>{tag}<X size={15} strokeWidth={1.5} aria-hidden="true" /></Button>)}
    </div> : <p className="oui-help">尚未选择标签</p>}
  </div>;
}
