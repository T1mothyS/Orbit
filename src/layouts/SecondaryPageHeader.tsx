import { ArrowLeft } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { IconLink } from '../ui';
import './secondary-page-header.css';

export function SecondaryPageHeader({ title, heading, back, actions, expanded }: {
  title: string; heading: RefObject<HTMLHeadingElement>;
  back?: { to: string; label: string; state?: unknown };
  actions?: ReactNode; expanded?: boolean;
}) {
  return <header className="secondary-page-header" data-search-expanded={expanded || undefined}>
    {back && <IconLink to={back.to} state={back.state} label={back.label} className="secondary-page-back">
      <ArrowLeft size={19} aria-hidden="true" />
    </IconLink>}
    <h1 ref={heading} tabIndex={-1}>{title}</h1>
    {actions && <div className="secondary-page-actions">{actions}</div>}
  </header>;
}
