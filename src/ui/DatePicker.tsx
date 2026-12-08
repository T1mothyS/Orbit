import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { format } from 'date-fns';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, IconButton } from './Button';
import { Input } from './Fields';
import { PickerOverlay, usePickerOpen, useTouchPicker, type PickerTriggerProps } from './PickerOverlay';
import { addCalendarDays, addCalendarMonths, calendarDay, calendarValue, isCalendarDate } from './dateValue';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const weekday = (day: Date) => (day.getUTCDay() + 6) % 7;
const localToday = () => format(new Date(), 'yyyy-MM-dd');
const dateError = '请输入有效日期（YYYY-MM-DD）';

function Calendar({ active, setActive, value, today, choose, dayFocus }: {
  active: Date; setActive: (day: Date) => void; value: string; today: string; choose: (value: string) => void; dayFocus: RefObject<HTMLButtonElement>;
}) {
  const grid = useRef<HTMLTableElement>(null);
  const focusDay = useRef(false);
  const activeValue = calendarValue(active);
  const month = active.getUTCMonth(), monthLabel = `${active.getUTCFullYear()} 年 ${month + 1} 月`;
  const first = new Date(active);
  first.setUTCDate(1);
  const monday = addCalendarDays(first, -weekday(first));

  useLayoutEffect(() => {
    if (focusDay.current) grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus({ preventScroll: true });
    focusDay.current = false;
  }, [activeValue]);

  function move(event: KeyboardEvent<HTMLButtonElement>, day: Date) {
    const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
      Home: -weekday(day), End: 6 - weekday(day) }[event.key];
    let next: Date;
    if (days !== undefined) next = addCalendarDays(day, days);
    else if (event.key === 'PageUp' || event.key === 'PageDown') next = addCalendarMonths(day, (event.shiftKey ? 12 : 1) * (event.key === 'PageUp' ? -1 : 1));
    else return;
    event.preventDefault();
    if (!isCalendarDate(calendarValue(next))) return;
    focusDay.current = calendarValue(next) !== activeValue;
    setActive(next);
  }

  const stepMonth = (delta: number) => addCalendarMonths(active, delta);
  return <>
    <div className="oui-calendar-header">
      <IconButton variant="quiet" label="上个月" disabled={!isCalendarDate(calendarValue(stepMonth(-1)))}
        onClick={() => setActive(stepMonth(-1))}><ChevronLeft size={18} strokeWidth={1.5} /></IconButton>
      <strong aria-live="polite">{monthLabel}</strong>
      <IconButton variant="quiet" label="下个月" disabled={!isCalendarDate(calendarValue(stepMonth(1)))}
        onClick={() => setActive(stepMonth(1))}><ChevronRight size={18} strokeWidth={1.5} /></IconButton>
    </div>
    <table ref={grid} className="oui-calendar" role="grid" aria-label={monthLabel}>
      <thead><tr>{weekdays.map(name => <th key={name} scope="col" aria-label={`星期${name}`}>{name}</th>)}</tr></thead>
      <tbody>{Array.from({ length: 6 }, (_, week) => <tr key={week}>
        {weekdays.map((name, index) => {
          const day = addCalendarDays(monday, 7 * week + index), iso = calendarValue(day);
          if (!isCalendarDate(iso)) return <td key={name} />;
          return <td key={name} aria-selected={value === iso}><Button variant="quiet" className="oui-calendar-day"
            aria-label={iso} aria-current={today === iso ? 'date' : undefined} data-outside={day.getUTCMonth() !== month || undefined}
            ref={iso === activeValue ? dayFocus : undefined} tabIndex={iso === activeValue ? 0 : -1} onKeyDown={event => move(event, day)}
            onClick={() => choose(iso)}>{day.getUTCDate()}</Button></td>;
        })}
      </tr>)}</tbody>
    </table>
  </>;
}

export type DateShortcut = 'today' | 'tomorrow' | 'nextMonday';
const shortcutLabels: Record<DateShortcut, string> = { today: '今天', tomorrow: '明天', nextMonday: '下周一' };

export interface DatePickerProps extends PickerTriggerProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  disabled?: boolean;
  required?: boolean;
  clearable?: boolean;
  shortcuts?: readonly DateShortcut[];
  /** Standalone picker for an external or custom trigger. */
  triggerOnly?: boolean;
  onValidityChange?: (valid: boolean) => void;
  /** Optional raw text callback for forms that own their own draft validation. */
  onDraftChange?: (value: string) => void;
}

export function DatePicker({
  id: inputId, value, onChange, label = '日期', disabled = false, required = false, clearable = false, shortcuts = [],
  onValidityChange, onDraftChange, triggerOnly = false, trigger, anchorRef, ...control
}: DatePickerProps) {
  const touch = useTouchPicker(), id = useId();
  const { open, setOpen } = usePickerOpen(control, disabled);
  const [text, setText] = useState(value);
  const [today, setToday] = useState(localToday);
  const [active, setActive] = useState(() => calendarDay(value) ?? calendarDay(today)!);
  const input = useRef<HTMLInputElement>(null), dayFocus = useRef<HTMLButtonElement>(null);
  const valid = disabled || (!required && !text) || isCalendarDate(text);

  useEffect(() => setText(value), [value]);
  useEffect(() => { input.current?.setCustomValidity(valid ? '' : dateError); onValidityChange?.(valid); }, [valid, onValidityChange]);
  useLayoutEffect(() => {
    if (!open) return;
    const currentDay = localToday();
    setToday(currentDay);
    setActive(calendarDay(text) ?? calendarDay(value) ?? calendarDay(currentDay)!);
  }, [open]);

  const choose = (next: string) => { setText(next); onChange(next); setOpen(false); };
  const todayDate = calendarDay(today)!;
  const defaultTrigger = !triggerOnly || !anchorRef ? <button type="button"
    className={triggerOnly ? 'oui-button oui-button--secondary' : 'oui-time-trigger'} aria-label={`选择${label}`} disabled={disabled}>
    <CalendarDays size={17} strokeWidth={1.5} aria-hidden="true" />{triggerOnly && (text || '选择日期')}
  </button> : undefined;
  const picker = <PickerOverlay touch={touch} title={`选择${label}`} open={open} setOpen={setOpen} anchorRef={anchorRef} disabled={disabled}
    trigger={trigger ?? defaultTrigger} align={triggerOnly ? 'end' : 'start'}
    className="oui-calendar-picker" initialFocus={dayFocus}
    footer={(shortcuts.length > 0 || (clearable && !required)) && <>
      {shortcuts.map(shortcut => <Button variant="quiet" key={shortcut} onClick={() => {
        const offset = { today: 0, tomorrow: 1, nextMonday: 7 - weekday(todayDate) }[shortcut];
        choose(calendarValue(addCalendarDays(todayDate, offset)));
      }}>{shortcutLabels[shortcut]}</Button>)}
      {clearable && !required && <Button variant="quiet" size="small" onClick={() => choose('')}>清除日期</Button>}
    </>}>
    {open && <Calendar active={active} setActive={setActive} today={today} value={text} choose={choose} dayFocus={dayFocus} />}
  </PickerOverlay>;
  if (triggerOnly) return picker;
  return <div className="oui-date">
    <div className="oui-time-input">
      <Input id={inputId} ref={input} type="text" placeholder="YYYY-MM-DD" inputMode="text" autoCapitalize="none" spellCheck={false}
        value={text} disabled={disabled} required={required} aria-label={label} aria-invalid={!valid || undefined}
        aria-describedby={!valid ? `${id}-error` : undefined} onChange={event => {
          const next = event.target.value;
          setText(next);
          if (isCalendarDate(next) || (!next && !required)) onChange(next);
          else onDraftChange?.(next);
        }} onKeyDown={event => {
          if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true); }
          if (event.key === 'Enter' && !valid) { event.preventDefault(); input.current?.reportValidity(); }
        }} />
      {picker}
    </div>
    {!valid && <small id={`${id}-error`} className="oui-field-error">{dateError}</small>}
  </div>;
}
