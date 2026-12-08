import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Tooltip } from './Overlay';

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback for non-secure or restricted contexts.
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.className = 'oui-visually-hidden';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export interface CopyButtonProps {
  text: string;
  label?: string;
  tooltip?: string;
  copiedLabel?: string;
  variant?: 'icon' | 'button';
  buttonText?: string;
  onCopied?: (ok: boolean) => void;
  className?: string;
  disabled?: boolean;
  size?: 'default' | 'small';
}

export function CopyButton({
  text,
  label = '复制',
  tooltip = '复制',
  copiedLabel = '已复制',
  variant = 'icon',
  buttonText,
  onCopied,
  className = '',
  disabled = false,
  size = 'default',
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
  }, []);

  const handleClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      if (timer.current !== undefined) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    }
    onCopied?.(ok);
  };

  if (variant === 'button') {
    return <button
      type="button"
      disabled={disabled}
      data-copied={copied ? 'true' : undefined}
      className={`oui-button oui-button--secondary oui-button--small oui-copy-action ${className}`}
      onClick={event => void handleClick(event)}
    >
      {copied ? <Check size={14} className="oui-copy-check" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      <span>{copied ? copiedLabel : (buttonText || label)}</span>
    </button>;
  }

  const iconSize = size === 'small' ? 13 : 15;
  const button = <button
    type="button"
    disabled={disabled}
    aria-label={label}
    data-copied={copied ? 'true' : undefined}
    className={`oui-copy-button ${className}`}
    onClick={event => void handleClick(event)}
  >
    {copied ? <Check size={iconSize} strokeWidth={size === 'small' ? 1.5 : undefined} className="oui-copy-check" aria-hidden="true" /> : <Copy size={iconSize} strokeWidth={size === 'small' ? 1.5 : undefined} aria-hidden="true" />}
  </button>;

  return <Tooltip content={copied ? copiedLabel : tooltip}>{button}</Tooltip>;
}
