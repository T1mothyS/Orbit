import { CalendarClock, Check, Clock3 } from 'lucide-react';
import { Button, IconButton, Tooltip } from '../ui';

const deferActions = [
  { action: 'snooze', label: '延后 15 分钟', Icon: Clock3 },
  { action: 'tomorrow', label: '明天 09:00 再提醒', Icon: CalendarClock },
] as const;

export function ReminderActionButtons({ busy, onAction }: { busy: boolean; onAction: (action: string) => void }) {
  return <>
    {deferActions.map(({ action, label, Icon }) => <Tooltip key={action} content={label}>
      <IconButton label={label} variant="quiet" size="small" disabled={busy} onClick={() => onAction(action)}><Icon size={15} strokeWidth={1.8} aria-hidden="true" /></IconButton>
    </Tooltip>)}
    <Tooltip content="完成事项">
      <Button
        variant="secondary"
        size="small"
        aria-label="完成事项"
        className="orbit-reminder-complete-btn"
        disabled={busy}
        leadingIcon={<Check size={14} strokeWidth={2} aria-hidden="true" />}
        onClick={() => onAction('complete')}
      >完成</Button>
    </Tooltip>
  </>;
}
