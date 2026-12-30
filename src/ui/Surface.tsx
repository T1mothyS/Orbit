import { forwardRef, type HTMLAttributes, type MouseEventHandler, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Inbox, LoaderCircle, CircleHelp, ChevronRight } from 'lucide-react';
import { Tabs as PrimitiveTabs } from '@base-ui/react/tabs';
import { Button } from './Button';
import { Popover } from './Overlay';

export function Card({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`oui-card ${className}`} />;
}
export function HelpPopover({ label, children }: { label: string; children: ReactNode }) {
  return <Popover openOnHover title={label} trigger={<button type="button" className="oui-help-trigger" aria-label={`了解${label}`}><CircleHelp size={16} aria-hidden="true" /></button>}><div className="oui-help-content">{children}</div></Popover>;
}
export function Section({ title, description, help, children, id, action, meta, footer, hideTitle = false, layout = 'default', bare = false }: { title: string; description?: ReactNode; help?: ReactNode; children: ReactNode; id?: string; action?: ReactNode; meta?: ReactNode; footer?: ReactNode; hideTitle?: boolean; layout?: 'default' | 'grouped'; bare?: boolean }) {
  const grouped = layout === 'grouped';
  const hasHeader = !(hideTitle && !description && !help && !action && !meta);
  const body = grouped && !bare ? <div className="oui-section-card">{children}</div> : <div>{children}</div>;
  return <section className={`oui-section${grouped ? ' oui-section--grouped' : ''}${bare ? ' oui-section--bare' : ''}`} id={id} aria-label={title} tabIndex={id ? -1 : undefined}>
    {!hasHeader ? <h2 className="oui-visually-hidden">{title}</h2> : <header className={`oui-section-heading${grouped ? ' oui-section-heading--grouped' : ''}`}><div><div className="oui-heading-with-help"><h2 className={hideTitle ? 'oui-visually-hidden' : undefined}>{title}</h2>{meta}{help && <HelpPopover label={title}>{help}</HelpPopover>}</div>{description && <p>{description}</p>}</div>{action && <div className="oui-section-action">{action}</div>}</header>}
    {body}
    {footer && <div className="oui-section-note">{footer}</div>}
  </section>;
}
export interface SettingRowProps extends Omit<HTMLAttributes<HTMLElement>, 'placeholder'> {
  valueBelow?: boolean;
  label: string;
  description?: ReactNode;
  help?: ReactNode;
  headingAction?: ReactNode;
  htmlFor?: string;
  value?: ReactNode;
  placeholder?: string;
  onPress?: () => void;
  to?: string;
  state?: unknown;
  trailing?: ReactNode;
  chevron?: boolean;
  compact?: boolean;
  disabled?: boolean;
  trailingIcon?: ReactNode;
  loading?: boolean;
  tone?: 'default' | 'brand' | 'danger';
  mono?: boolean;
}
export const SettingRow = forwardRef<HTMLElement, SettingRowProps>(function SettingRow({
  label, description, help, children, headingAction, htmlFor, id, value, placeholder, onPress, to, state,
  valueBelow, trailing, chevron, compact, disabled, trailingIcon, loading, tone = 'default', mono, onClick, className = '', ...props
}, ref) {
  const actionable = Boolean(to || onPress || onClick);
  const summary = value ?? placeholder;
  const accessories = <>{headingAction}{help && <HelpPopover label={label}>{help}</HelpPopover>}</>;
  if (actionable) {
    const unavailable = disabled || loading;
    const activate: MouseEventHandler<HTMLElement> = event => {
      if (unavailable) { event.preventDefault(); return; }
      onClick?.(event);
      if (!event.defaultPrevented) onPress?.();
    };
    const content = <>
      <span className="oui-setting-copy"><span className="oui-setting-disclosure-label">{label}</span>
        {valueBelow && summary != null && <span className="oui-setting-below">{summary}</span>}
        {description && <span className="oui-setting-description">{description}</span>}</span>
      <span className="oui-setting-summary">
        {!valueBelow && summary != null && <span className={`oui-setting-value${mono ? ' oui-setting-value--mono' : ''}`} title={typeof summary === 'string' ? summary : undefined}>{summary}</span>}
        {loading ? <LoaderCircle size={18} className="oui-spinner" aria-hidden="true" />
          : trailingIcon ? <span className="oui-setting-trailing-icon" aria-hidden="true">{trailingIcon}</span>
          : chevron !== false && <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" />}
      </span>
    </>;
    const actionProps = { ...props, id, onClick: activate, 'aria-busy': loading || props['aria-busy'],
      className: `oui-setting-disclosure oui-setting-disclosure--${tone}` };
    return <div className={`oui-setting-row oui-setting-row--disclosure ${className}`} tabIndex={id ? -1 : undefined}>
      {to ? <Link {...actionProps} ref={ref as Ref<HTMLAnchorElement>} to={to} state={state} aria-disabled={unavailable || undefined}
        tabIndex={unavailable ? -1 : props.tabIndex}>{content}</Link>
        : <button {...actionProps} ref={ref as Ref<HTMLButtonElement>} type="button" disabled={unavailable}>{content}</button>}
      {(children != null || trailing != null || headingAction || help) && <div className="oui-setting-accessories">{children}{trailing}{accessories}</div>}
    </div>;
  }
  if (summary != null && children == null && trailing == null && !headingAction && !help && !htmlFor) {
    return <div {...props} ref={ref as Ref<HTMLDivElement>} className={`oui-setting-row oui-setting-row--info ${className}`} id={id} tabIndex={props.tabIndex ?? (id ? -1 : undefined)}>
      <div className="oui-setting-copy"><span>{label}</span>{description && <p>{description}</p>}</div>
      <div className={`oui-setting-info-value${mono ? ' oui-setting-value--mono' : ''}`}>{summary}</div>
    </div>;
  }
  return <div {...props} ref={ref as Ref<HTMLDivElement>} onClick={onClick} className={`oui-setting-row${headingAction && children == null && summary == null && trailing == null ? ' oui-setting-row--navigation' : ''}${compact ? ' oui-setting-row--compact' : ''} ${className}`} id={id} tabIndex={props.tabIndex ?? (id ? -1 : undefined)}>
    <div className="oui-setting-copy"><div className="oui-setting-label">{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <h3>{label}</h3>}{accessories}</div>{description && <p>{description}</p>}</div>
    {(!headingAction || children != null || summary != null || trailing != null) && <div className="oui-setting-control">{children ?? summary}{trailing}</div>}
  </div>;
});
export function Badge({ tone = 'neutral', mono = false, compact = false, children }: { tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'brand'; mono?: boolean; compact?: boolean; children: ReactNode }) {
  return <span className={`oui-badge oui-tone--${tone}${mono ? ' oui-badge--mono' : ''}${compact ? ' oui-badge--compact' : ''}`}>{children}</span>;
}
export function StatusIndicator({ tone = 'neutral', label, role }: { tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'brand'; label: string; role?: HTMLAttributes<HTMLSpanElement>['role'] }) {
  return <span role={role} className={`oui-status-indicator oui-status-indicator--${tone}`}>
    <span aria-hidden="true" /><span>{label}</span>
  </span>;
}
export function InlineNotice({ tone = 'success', title, children }: { tone?: 'success' | 'warning' | 'danger'; title: string; children?: ReactNode }) {
  return <div className={`oui-notice oui-tone--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
    {tone === 'success' ? <CheckCircle2 size={18} aria-hidden="true" /> : <AlertCircle size={18} aria-hidden="true" />}
    <div><strong>{title}</strong>{children && <p>{children}</p>}</div>
  </div>;
}
export function Skeleton({ label = '正在加载内容' }: { label?: string }) {
  return <div className="oui-skeleton" role="status" aria-label={label}><span /><span /><span /></div>;
}
export function LoadingState({ label = '正在读取设置…' }: { label?: string }) {
  return <div className="oui-state oui-state--loading" role="status"><LoaderCircle className="oui-spinner" size={18} aria-hidden="true" /><span>{label}</span></div>;
}
export function EmptyState({ title, description, actionLabel, onAction }: { title: string; description: string; actionLabel?: string; onAction?: () => void }) {
  return <div className="oui-state"><Inbox size={22} className="oui-muted-text" aria-hidden="true" /><div><h3>{title}</h3><p>{description}</p></div>
    {actionLabel && onAction && <Button onClick={onAction}>{actionLabel}</Button>}
  </div>;
}
export function ReadFailure({ message, onRetry, retryLabel = '重试', retryRef }: {
  message: string; onRetry: () => void; retryLabel?: string; retryRef?: Ref<HTMLButtonElement>;
}) {
  const offline = /^(Failed to fetch|Load failed|NetworkError)/i.test(message);
  return <div className="oui-root oui-read-failure" role="alert">
    <AlertCircle aria-hidden size={18} />
    <span>{offline ? '连接失败，请检查网络。' : message}</span>
    <Button ref={retryRef} variant="quiet" tone="brand" onClick={onRetry}>{retryLabel}</Button>
  </div>;
}
export function ErrorState({ title = '暂时无法读取设置', description, onRetry }: { title?: string; description: string; onRetry: () => void }) {
  return <div className="oui-state oui-state--error" role="alert"><AlertCircle size={20} aria-hidden="true" /><div><h3>{title}</h3><p>{description}</p></div><Button onClick={onRetry}>重新读取</Button></div>;
}
export function Tabs({ label, value, onValueChange, items, keepMounted = false, disabled = false }: { disabled?: boolean; label: string; value: string; onValueChange: (value: string) => void; items: { value: string; label: string; content: ReactNode }[]; keepMounted?: boolean }) {
  return <PrimitiveTabs.Root value={value} onValueChange={next => onValueChange(String(next))}>
    <PrimitiveTabs.List className="oui-tabs" aria-label={label} activateOnFocus>
      {items.map(item => <PrimitiveTabs.Tab key={item.value} value={item.value} disabled={disabled} className="oui-tab">{item.label}</PrimitiveTabs.Tab>)}
      <PrimitiveTabs.Indicator className="oui-tab-indicator" />
    </PrimitiveTabs.List>
    {items.map(item => <PrimitiveTabs.Panel key={item.value} value={item.value} keepMounted={keepMounted} className="oui-tab-panel">{item.content}</PrimitiveTabs.Panel>)}
  </PrimitiveTabs.Root>;
}
