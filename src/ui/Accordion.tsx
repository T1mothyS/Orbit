import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export function Accordion({ children, className = '', id }: { children: ReactNode; className?: string; id?: string }) {
  return <div id={id} tabIndex={id ? -1 : undefined} className={`oui-accordion ${className}`}>{children}</div>;
}

export interface AccordionItemProps {
  id?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
  className?: string;
}

export function AccordionItem({
  id,
  title,
  subtitle,
  icon,
  actions,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  children,
  className = '',
}: AccordionItemProps) {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const panelId = useId();
  const isOpen = controlledOpen ?? localOpen;

  const toggle = () => {
    const next = !isOpen;
    if (controlledOpen === undefined) setLocalOpen(next);
    onOpenChange?.(next);
  };

  return <div id={id} tabIndex={id ? -1 : undefined} className={`oui-accordion-item ${className}`} data-open={isOpen ? 'true' : 'false'}>
    <div className="oui-accordion-head">
      <button
        type="button"
        className="oui-accordion-trigger"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={toggle}
      >
        {icon && <span className="oui-accordion-icon" aria-hidden="true">{icon}</span>}
        <span className="oui-accordion-copy">
          <span className="oui-accordion-title">{title}</span>
          {subtitle && <span className="oui-accordion-subtitle">{subtitle}</span>}
        </span>
      </button>
      {actions && <div className="oui-accordion-actions">{actions}</div>}
      <span className="oui-accordion-chevron" aria-hidden="true">
        <ChevronDown size={16} />
      </span>
    </div>
    <div id={panelId} className="oui-accordion-content" aria-hidden={!isOpen || undefined}>
      <div className="oui-accordion-inner">
        <div className="oui-accordion-body">{children}</div>
      </div>
    </div>
  </div>;
}
