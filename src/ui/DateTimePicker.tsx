import { useEffect, useState } from 'react';
import { DatePicker, type DateShortcut } from './DatePicker';
import { TimePicker, isClockTime } from './TimePicker';
import { isCalendarDate } from './dateValue';

export interface DateTimePickerProps {
  id?: string;
  today?: string;
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
  shortcuts?: readonly DateShortcut[];
  /** Emit complete, valid timestamps only; existing callers may continue consuming partial form drafts. */
  commitOnly?: boolean;
  onValidityChange?: (valid: boolean) => void;
}

export function DateTimePicker({ id, today, value, onChange, label, disabled, shortcuts, commitOnly = false, onValidityChange }: DateTimePickerProps) {
  const [[date, time = ''], setParts] = useState(() => value.split('T'));
  const [validity, setValidity] = useState({ date: true, time: true });
  useEffect(() => setParts(value.split('T')), [value]);
  const valid = !!disabled || (validity.date && validity.time && isCalendarDate(date) && isClockTime(time));
  useEffect(() => onValidityChange?.(valid), [valid, onValidityChange]);

  const write = (nextDate: string, nextTime: string, otherValid: boolean) => {
    setParts([nextDate, nextTime]);
    if (!commitOnly || (otherValid && isCalendarDate(nextDate) && isClockTime(nextTime))) onChange(`${nextDate}T${nextTime}`);
  };
  return <div className="oui-datetime">
    <DatePicker today={today} id={id} label={`${label}日期`} value={date} disabled={disabled} required shortcuts={shortcuts}
      onValidityChange={valid => setValidity(previous => previous.date === valid ? previous : { ...previous, date: valid })}
      onChange={next => write(next, time, validity.time)} onDraftChange={commitOnly ? undefined : next => write(next, time, validity.time)} />
    <TimePicker label={`${label}时间`} value={time} disabled={disabled} commitOnly={commitOnly}
      onValidityChange={valid => setValidity(previous => previous.time === valid ? previous : { ...previous, time: valid })}
      onChange={next => write(date, next, validity.date)} />
  </div>;
}
