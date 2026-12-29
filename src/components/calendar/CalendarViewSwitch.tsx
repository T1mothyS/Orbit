import { Calendar, CalendarDays, LayoutGrid, LayoutList } from 'lucide-react';
import type { KeyboardEvent, RefObject } from 'react';
import { Button } from '../../ui';

const modes = [
  { key: 'agenda', label: '日程', Icon: LayoutList },
  { key: 'day', label: '日', Icon: Calendar },
  { key: 'week', label: '周', Icon: LayoutGrid },
  { key: 'month', label: '月', Icon: CalendarDays },
] as const;
export type ViewMode = typeof modes[number]['key'];

export function CalendarViewSwitch({ value, active, onChange }: {
  value: ViewMode;
  active: RefObject<HTMLButtonElement>;
  onChange: (value: ViewMode) => void;
}) {
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
    const index = modes.findIndex(mode => mode.key === value);
    const count = modes.length;
    const direction = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = count - 1; break;
      case 'ArrowUp': next = index - 1; break;
      case 'ArrowDown': next = index + 1; break;
      case 'ArrowLeft': next = index - direction; break;
      case 'ArrowRight': next = index + direction; break;
      default: return;
    }
    event.preventDefault();
    next = (next + count) % count;
    onChange(modes[next].key);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  }

  return (
    <div className="calendar-view-switch" role="radiogroup" aria-label="日历视图" onKeyDown={navigate}>
      {modes.map(({ key, label, Icon }) => (
        <Button key={key} ref={value === key ? active : undefined}
          role="radio" aria-checked={value === key} tabIndex={value === key ? 0 : -1}
          onClick={() => onChange(key)} variant="quiet"
          aria-label={`切换到${label}视图`} leadingIcon={<Icon size={15} aria-hidden="true" />}>
          <span className="calendar-view-label">{label}</span>
        </Button>
      ))}
    </div>
  );
}
