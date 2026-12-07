import { ArrowLeft, ChevronLeft } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { IconLink } from '../ui';
import './secondary-page-header.css';

export function SecondaryPageHeader({ title, heading, headingId, back, actions, expanded, compact }: {
  title: string; heading?: RefObject<HTMLHeadingElement>; headingId?: string;
  back?: { to: string; label: string; state?: unknown };
  actions?: ReactNode; expanded?: boolean; compact?: boolean;
}) {
  return <header className="secondary-page-header" data-compact={compact || undefined} data-search-expanded={expanded || undefined}>
    {back && <IconLink to={back.to} state={back.state} label={back.label} className="secondary-page-back">
      <ArrowLeft size={19} aria-hidden="true" />
    </IconLink>}
    <h1 id={headingId} ref={heading} tabIndex={-1}>{title}</h1>
    {actions && <div className="secondary-page-actions">{actions}</div>}
  </header>;
}

export function EdgeBackDepth({ layer, children }: { layer: RefObject<HTMLDivElement>; children?: ReactNode }) {
  return <div ref={layer} className="orbit-back-depth" aria-hidden="true">
    {children}
    <div className="orbit-back-depth-glass" />
    <div className="orbit-back-cue"><ChevronLeft size={19} /></div>
  </div>;
}
