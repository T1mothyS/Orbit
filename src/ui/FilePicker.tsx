import { useRef, type ReactNode } from 'react';
import { IconButton } from './Button';
import { Tooltip } from './Overlay';

export function FilePicker({ id, label, accept, capture, disabled, onFile, icon, iconOnly }: {
  id?: string; label: string; accept: string; capture?: 'environment' | 'user'; disabled?: boolean;
  onFile: (file: File) => void; icon?: ReactNode; iconOnly?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const compact = iconOnly && !!icon;
  const input = <input ref={inputRef} id={id} type="file" aria-label={label} accept={accept} capture={capture} disabled={disabled}
    hidden={compact || undefined} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) onFile(file);
    }} />;
  if (compact) return <>
    <Tooltip content={label}><IconButton className="oui-file-picker-icon" label={label} disabled={disabled}
      onClick={() => inputRef.current?.click()}>{icon}</IconButton></Tooltip>
    {input}
  </>;
  return <label className={`oui-button oui-button--secondary oui-file-picker ${disabled ? 'oui-file-picker--disabled' : ''}`}>
    {icon}<span>{label}</span>{input}
  </label>;
}
