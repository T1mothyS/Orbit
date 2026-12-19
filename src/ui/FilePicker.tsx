import { useRef, type ReactNode, type RefObject } from 'react';
import { IconButton } from './Button';
import { Tooltip } from './Overlay';

export function FilePicker({ id, label, accept, capture, disabled, onFile, icon, iconOnly, inputRef, renderTrigger }: {
  id?: string; label: string; accept: string; capture?: 'environment' | 'user'; disabled?: boolean;
  renderTrigger?: (choose: () => void) => ReactNode;
  onFile: (file: File) => void; icon?: ReactNode; iconOnly?: boolean; inputRef?: RefObject<HTMLInputElement>;
}) {
  const fallbackRef = useRef<HTMLInputElement>(null);
  const picker = inputRef ?? fallbackRef;
  const compact = iconOnly && !!icon;
  const input = <input ref={picker} id={id} type="file" aria-label={label} accept={accept} capture={capture} disabled={disabled}
    hidden={compact || !!renderTrigger || undefined} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) onFile(file);
    }} />;
  if (renderTrigger) return <>{renderTrigger(() => { if (!disabled) picker.current?.click(); })}{input}</>;
  if (compact) return <>
    <Tooltip content={label}><IconButton className="oui-file-picker-icon" label={label} disabled={disabled}
      onClick={() => picker.current?.click()}>{icon}</IconButton></Tooltip>
    {input}
  </>;
  return <label className={`oui-button oui-button--secondary oui-file-picker ${disabled ? 'oui-file-picker--disabled' : ''}`}>
    {icon}<span>{label}</span>{input}
  </label>;
}
