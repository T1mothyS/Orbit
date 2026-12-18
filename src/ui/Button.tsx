import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';

const loadingIcon = <LoaderCircle className="oui-spinner" size={16} aria-hidden="true" />;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'quiet' | 'link' | 'danger';
  size?: 'default' | 'small';
  loading?: boolean;
  leadingIcon?: ReactNode;
  fullWidth?: boolean;
  tone?: 'neutral' | 'brand';
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  variant = 'secondary', size = 'default', loading = false, leadingIcon, disabled, fullWidth, tone,
  type = 'button', className = '', children, ...props
}, ref) {
  return <button {...props} ref={ref} type={type} disabled={disabled || loading}
    aria-busy={loading || props['aria-busy']} className={`oui-button oui-button--${variant} oui-button--${size}${fullWidth ? ' oui-button--full-width' : ''}${variant === 'quiet' && tone === 'brand' ? ' oui-button--quiet-brand' : ''} ${className}`}>
    {loading ? loadingIcon : leadingIcon}
    <span>{children}</span>
  </button>;
});

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'leadingIcon' | 'tone'> {
  label: string;
  children: ReactNode;
  shape?: 'default' | 'circle';
  surface?: 'default' | 'soft';
  tone?: 'neutral' | 'danger';
  sentiment?: 'more' | 'less';
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({
  label, children, className = '', shape = 'default', surface = 'default', tone = 'neutral', sentiment, loading = false, disabled, ...props
}, ref) {
  const styled = shape === 'circle' || surface === 'soft';
  const classes = ['oui-icon-button', shape === 'circle' && 'oui-icon-button--circle',
    surface === 'soft' && 'oui-icon-button--soft', tone === 'danger' && 'oui-icon-button--danger', className].filter(Boolean).join(' ');
  return <Button {...props} ref={ref} data-sentiment={sentiment} aria-label={label} className={classes} disabled={disabled || loading}
    loading={loading && !styled} aria-busy={loading || props['aria-busy']}
    leadingIcon={styled ? <span className="oui-icon-face" aria-hidden="true">{loading ? loadingIcon : children}</span> : children} />;
});

/** A native button whose surface is styled by its card container. */
export function SurfaceButton({ type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} type={type} />;
}
