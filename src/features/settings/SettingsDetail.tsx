import {useId, useState, useRef, useLayoutEffect, type ReactNode} from 'react';
import {ChevronDown} from 'lucide-react';
import {SettingRow} from '../../ui';

type DetailProps = {
  triggerId?: string;
  label: string;
  description?: string;
  value?: string;
  children: ReactNode;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
};

/** Keep the editor mounted so closing a group never discards a draft. */
export function SettingsDetail({triggerId, label, description, value, children, expanded, onExpandedChange}: DetailProps) {
  const id = useId();
  const [local, setLocal] = useState(false);
  const open = expanded ?? local;
  const change = onExpandedChange ?? setLocal;
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = panel.current;
    const reveal = () => { if (!open) change(true); };
    node?.addEventListener('orbit-reveal-setting', reveal);
    return () => node?.removeEventListener('orbit-reveal-setting', reveal);
  }, [change, open]);
  return <>
    <SettingRow id={triggerId} label={label} description={description} value={value} aria-expanded={open}
      aria-controls={id} onPress={() => change(!open)} trailingIcon={open ? <ChevronDown size={16}/> : undefined}/>
    <div id={id} ref={panel} hidden={!open} className="settings-detail">{children}</div>
  </>;
}
