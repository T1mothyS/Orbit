import { CopyButton } from './CopyButton';

export interface CodeBlockProps {
  code: string;
  label?: string;
  copyLabel?: string;
  copyTooltip?: string;
  onCopied?: (ok: boolean) => void;
  selectable?: boolean;
  className?: string;
}

export function CodeBlock({
  code,
  label,
  copyLabel = '复制内容',
  copyTooltip = '复制',
  onCopied,
  selectable = false,
  className = '',
}: CodeBlockProps) {
  return <div className={`oui-code-block ${className}`}>
    <div className="oui-code-block-head">
      <span className="oui-code-block-label">{label || '内容'}</span>
      <CopyButton text={code} label={copyLabel} tooltip={copyTooltip} onCopied={onCopied} />
    </div>
    <pre className={`oui-code-block-pre${selectable ? ' oui-code-block-pre--selectable' : ''}`}>
      <code>{code}</code>
    </pre>
  </div>;
}
