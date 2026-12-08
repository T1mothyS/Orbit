import { CheckCircle2, ChevronRight, CircleAlert, History, LoaderCircle, Undo2, type LucideIcon } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, IconButton, SurfaceButton, Tooltip } from '../../ui';

export interface ResultDestination {
  title: string;
  description?: string;
  icon?: LucideIcon;
  href: string;
}

type Destination = Omit<ResultDestination, 'href'> & (
  { href: string; onPress?: never } | { href?: never; onPress: () => void }
);

export function ResultNavigationRow({ title, description, icon: Icon, href, onPress }: Destination) {
  const titleId = useId(), descriptionId = useId();
  const content = <>
    {Icon && <span className="home-result-icon"><Icon size={19} strokeWidth={1.5} aria-hidden="true" /></span>}
    <span className="home-result-label">
      <strong id={titleId}>{title}</strong>
      {description && <span id={descriptionId}>{description}</span>}
    </span>
    <ChevronRight size={17} strokeWidth={1.5} aria-hidden="true" />
  </>;
  const props = { className: 'home-result-navigation', 'aria-labelledby': titleId, 'aria-describedby': description ? descriptionId : undefined };
  return href ? <Link {...props} to={href}>{content}</Link> : <SurfaceButton {...props} onClick={onPress}>{content}</SurfaceButton>;
}

export function NavigationResultCard(props: Destination) {
  return <article className="home-command-card home-navigation-card" aria-label={props.title}>
    <ResultNavigationRow {...props} />
  </article>;
}

function DestinationFooter({ destination }: { destination?: ResultDestination }) {
  return destination && <footer className="home-result-footer"><ResultNavigationRow {...destination} /></footer>;
}

export function CommandResultCard({ title, icon: Icon, destination, children }: {
  title: string; icon?: LucideIcon; destination?: ResultDestination; children: ReactNode;
}) {
  return <article className="home-command-card" aria-label={title}>
    <h2 className="home-result-heading">{Icon && <Icon size={17} strokeWidth={1.5} aria-hidden="true" />}{title}</h2>
    {children}
    <DestinationFooter destination={destination} />
  </article>;
}

function ResultBody({ text }: { text: string }) {
  const id = useId();
  const body = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || expanded) return;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded]);
  return <div className="home-result-body">
    <p id={id} ref={body} data-collapsed={!expanded || undefined}>{text}</p>
    {(expanded || clipped) && <Button variant="quiet" size="small" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(value => !value)}>{expanded ? '收起正文' : '展开正文'}</Button>}
  </div>;
}

const stateIcons = { loading: LoaderCircle, success: CheckCircle2, error: CircleAlert, undone: History };

export function ActionResultCard({ state, title, label = title, body, error, retry, undo, destination, children }: {
  state: keyof typeof stateIcons;
  title: string;
  label?: string;
  body?: string;
  error?: string;
  retry?: () => void;
  undo?: { label: string; onPress: () => void };
  destination?: ResultDestination;
  children?: ReactNode;
}) {
  const Icon = stateIcons[state];
  const status = useRef<HTMLDivElement>(null);
  const focusStatusAfterUndo = useRef(false);
  useLayoutEffect(() => {
    if (state !== 'loading' && focusStatusAfterUndo.current) {
      focusStatusAfterUndo.current = false;
      if (document.activeElement === document.body) status.current?.focus({ preventScroll: true });
    }
  }, [state]);
  return <article className="home-command-card home-action-card" aria-label={label} data-result-state={state}>
    <header className="home-result-status">
      <div ref={status} tabIndex={-1} role={state === 'error' ? 'alert' : 'status'}>
        <span className="home-result-heading"><Icon className={state === 'loading' ? 'oui-spinner' : undefined}
          size={17} strokeWidth={1.5} aria-hidden="true" /><strong>{title}</strong></span>
        {error && <p>{error}</p>}
      </div>
      {undo && <Tooltip content="撤销"><IconButton label={undo.label} variant="quiet" onClick={event => {
        event.stopPropagation();
        focusStatusAfterUndo.current = document.activeElement === event.currentTarget;
        undo.onPress();
      }}><Undo2 size={17} strokeWidth={1.5} aria-hidden="true" /></IconButton></Tooltip>}
      {retry && <Button variant="quiet" size="small" data-home-result-retry onClick={retry}>重试</Button>}
    </header>
    {body && <ResultBody text={body} />}
    {children}
    <DestinationFooter destination={destination} />
  </article>;
}
