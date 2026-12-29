import type { RefObject } from 'react';
import { Check, Undo2 } from 'lucide-react';
import { IconButton, Tooltip } from '../../ui';

export function ScheduleCompletionButton({ completed, disabled, onChange, portalContainer }: {
  completed: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  portalContainer?: RefObject<HTMLElement | null>;
}) {
  const label = completed ? '标记未完成' : '标记完成';
  return <Tooltip content={label} portalContainer={portalContainer}>
    <IconButton label={label} variant="quiet" disabled={disabled} aria-pressed={completed} onClick={event => {
      // A fast recheck may already have flipped the target between clicks.
      if (event.detail <= 1) onChange(!completed);
    }}>
      <span className="orbit-chat-detail-check">
        {completed ? <Undo2 size={19} aria-hidden="true" /> : <Check size={21} strokeWidth={2.4} aria-hidden="true" />}
      </span>
    </IconButton>
  </Tooltip>;
}
