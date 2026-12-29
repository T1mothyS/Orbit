import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useVisibleMinute } from '../hooks/useVisibleMinute';
import { localDateKey } from '../utils/date-key';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, IconButton } from './Button';
import { Input } from './Fields';
import { PickerOverlay, usePickerOpen, useTouchPicker, type PickerTriggerProps } from './PickerOverlay';
import { addCalendarDays, addCalendarMonths, calendarDay, calendarValue, isCalendarDate } from './dateValue';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const weekday = (day: Date) => (day.getUTCDay() + 6) % 7;
const dateError = '请输入有效日期（YYYY-MM-DD）';

function clampDate(value: string, min: string | undefined, max: string | undefined) {
  if (min && value < min) return min;
  if (max && value > max) return max;
  return value;
}

function dateRangeError(value: string, min: string | undefined, max: string | undefined) {
  return min && value < min ? `日期不能早于 ${min}` : max && value > max ? `日期不能晚于 ${max}` : '';
}

function Calendar({ active, setActive, value, today, choose, dayFocus, min, max }: {
  active: Date; setActive: (day: Date) => void; value: string; today: string; choose: (value: string) => void; dayFocus: RefObject<HTMLButtonElement>;
  min?: string; max?: string;
}) {
  const grid = useRef<HTMLTableElement>(null);
  const focusDay = useRef(false);
  const [boundaryError, setBoundaryError] = useState('');
  const rangeHint = min && max ? `可选日期 ${min} 至 ${max}` : min ? `最早可选 ${min}` : max ? `最晚可选 ${max}` : '';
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
    const date = calendarValue(next);
    if (!isCalendarDate(date)) return;
    const allowed = clampDate(date, min, max);
    setBoundaryError(dateRangeError(date, min, max));
    focusDay.current = allowed !== activeValue;
    setActive(calendarDay(allowed)!);
  }

  const monthTarget = (delta: number) => {
    const next = addCalendarMonths(active, delta);
    const date = calendarValue(next);
    if (!isCalendarDate(date)) return undefined;
    const allowed = clampDate(date, min, max);
    return allowed.slice(0, 7) === date.slice(0, 7) ? calendarDay(allowed) : undefined;
  };
  const previous = monthTarget(-1), next = monthTarget(1);
  return <>
    {rangeHint && <p role="status" className="oui-help">{boundaryError || rangeHint}</p>}
    <div className="oui-calendar-header">
      <IconButton variant="quiet" label="上个月" disabled={!previous}
        onClick={() => { if (previous) { setBoundaryError(''); setActive(previous); } }}><ChevronLeft size={18} strokeWidth={1.5} /></IconButton>
      <strong aria-live="polite">{monthLabel}</strong>
      <IconButton variant="quiet" label="下个月" disabled={!next}
        onClick={() => { if (next) { setBoundaryError(''); setActive(next); } }}><ChevronRight size={18} strokeWidth={1.5} /></IconButton>
    </div>
    <table ref={grid} className="oui-calendar" role="grid" aria-label={monthLabel}>
      <thead><tr>{weekdays.map(name => <th key={name} scope="col" aria-label={`星期${name}`}>{name}</th>)}</tr></thead>
      <tbody>{Array.from({ length: 6 }, (_, week) => <tr key={week}>
        {weekdays.map((name, index) => {
          const day = addCalendarDays(monday, 7 * week + index), iso = calendarValue(day);
          if (!isCalendarDate(iso)) return <td key={name} />;
          const disabled = clampDate(iso, min, max) !== iso;
          return <td key={name} aria-selected={!disabled && value === iso}><Button variant="quiet" className="oui-calendar-day"
            aria-label={iso} aria-current={today === iso ? 'date' : undefined} data-outside={day.getUTCMonth() !== month || undefined} disabled={disabled}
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
  /** Calendar date supplied by the owner. Omit for the device's current day. */
  today?: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  disabled?: boolean;
  required?: boolean;
  min?: string;
  max?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  clearable?: boolean;
  shortcuts?: readonly DateShortcut[];
  /** Standalone picker for an external or custom trigger. */
  triggerOnly?: boolean;
  onValidityChange?: (valid: boolean) => void;
  /** Optional raw text callback for forms that own their own draft validation. */
  onDraftChange?: (value: string) => void;
}

export function DatePicker({
  id: inputId, today: reference, value, onChange, label = '日期', disabled = false, required = false, clearable = false, shortcuts = [],
  min: minValue, max: maxValue, 'aria-invalid': externallyInvalid, 'aria-describedby': describedBy,
  onValidityChange, onDraftChange, triggerOnly = false, trigger, anchorRef, ...control
}: DatePickerProps) {
  const touch = useTouchPicker(), id = useId();
  const { open, setOpen } = usePickerOpen(control, disabled);
  const [text, setText] = useState(value);
  const { now } = useVisibleMinute(open && reference === undefined);
  const today = reference ?? localDateKey(now);
  const todayDate = calendarDay(today);
  const min = minValue && isCalendarDate(minValue) ? minValue : undefined;
  const max = maxValue && isCalendarDate(maxValue) ? maxValue : undefined;
  const [active, setActive] = useState(() => calendarDay(clampDate(isCalendarDate(value) ? value : todayDate ? today : localDateKey(now), min, max))!);
  const input = useRef<HTMLInputElement>(null), dayFocus = useRef<HTMLButtonElement>(null);
  const error = disabled || (!required && !text) ? '' : !isCalendarDate(text) ? dateError : dateRangeError(text, min, max);
  const valid = !error;

  useEffect(() => setText(value), [value]);
  useLayoutEffect(() => { input.current?.setCustomValidity(error); onValidityChange?.(valid); }, [error, valid, onValidityChange]);
  useLayoutEffect(() => {
    if (!open) return;
    // Seed only on open or range changes. A new day updates the marker
    // and shortcuts without moving the keyboard cursor or editing the value.
    const currentDay = reference && todayDate ? reference : localDateKey(new Date());
    const date = isCalendarDate(text) ? text : isCalendarDate(value) ? value : currentDay;
    setActive(calendarDay(clampDate(date, min, max))!);
  }, [open, min, max]);

  const choose = (next: string) => {
    if (next && clampDate(next, min, max) !== next) return;
    setText(next); onChange(next); setOpen(false);
  };
  const defaultTrigger = !triggerOnly || !anchorRef ? <button type="button"
    className={triggerOnly ? 'oui-button oui-button--secondary' : 'oui-time-trigger'} aria-label={`选择${label}`} disabled={disabled}>
    <CalendarDays size={17} strokeWidth={1.5} aria-hidden="true" />{triggerOnly && (text || '选择日期')}
  </button> : undefined;
  const picker = <PickerOverlay touch={touch} title={`选择${label}`} open={open} setOpen={setOpen} anchorRef={anchorRef} disabled={disabled}
    trigger={trigger ?? defaultTrigger} align={triggerOnly ? 'end' : 'start'}
    className="oui-calendar-picker" initialFocus={dayFocus}
    footer={(shortcuts.length > 0 || (clearable && !required)) && <>
      {todayDate && shortcuts.map(shortcut => {
        const offset = { today: 0, tomorrow: 1, nextMonday: 7 - weekday(todayDate) }[shortcut];
        const date = calendarValue(addCalendarDays(todayDate, offset));
        return <Button variant="quiet" key={shortcut} disabled={!isCalendarDate(date) || clampDate(date, min, max) !== date}
          onClick={() => choose(date)}>{shortcutLabels[shortcut]}</Button>;
      })}
      {clearable && !required && <Button variant="quiet" size="small" onClick={() => choose('')}>清除日期</Button>}
    </>}>
    {open && <Calendar active={active} setActive={setActive} today={today} value={text} choose={choose} dayFocus={dayFocus} min={min} max={max} />}
  </PickerOverlay>;
  if (triggerOnly) return picker;
  return <div className="oui-date">
    <div className="oui-time-input">
      <Input id={inputId} ref={input} type="text" placeholder="YYYY-MM-DD" inputMode="text" autoCapitalize="none" spellCheck={false}
        value={text} disabled={disabled} required={required} aria-label={label} aria-invalid={!valid || externallyInvalid || undefined}
        aria-describedby={[describedBy, error ? `${id}-error` : undefined].filter(Boolean).join(' ') || undefined} onChange={event => {
          const next = event.target.value;
          setText(next);
          if ((isCalendarDate(next) && clampDate(next, min, max) === next) || (!next && !required)) onChange(next);
          else onDraftChange?.(next);
        }} onKeyDown={event => {
          if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true); }
          if (event.key === 'Enter' && !valid) { event.preventDefault(); input.current?.reportValidity(); }
        }} />
      {picker}
    </div>
    {error && <small id={`${id}-error`} className="oui-field-error">{error}</small>}
  </div>;
}
