import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Clock } from 'lucide-react';
import { Button } from './Button';
import { Input } from './Fields';
import { PickerOverlay, usePickerOpen, useTouchPicker, type PickerTriggerProps } from './PickerOverlay';

export const isClockTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const formatNumber = (number: number) => String(number).padStart(2, '0');
const timeError = '请输入 00:00–23:59';

function ClockList({ label, heading, value, count, listRef, wheel, onChange, onAccept }: {
  label: string; heading: string; value: string; count: number;
  listRef: RefObject<HTMLDivElement>; wheel: boolean; onChange: (value: string) => void; onAccept: () => void;
}) {
  const id = useId();
  const selected = Number(value);
  const current = useRef(selected);
  const scrollingTo = useRef<number | null>(null);
  const lastPulse = useRef(0);
  const pulse = () => {
    const now = performance.now();
    if (!navigator.userActivation?.hasBeenActive || now - lastPulse.current < 80) return;
    lastPulse.current = now;
    navigator.vibrate?.(10);
  };
  const size = () => listRef.current?.firstElementChild?.getBoundingClientRect().height ?? 0;

  function center(number: number, behavior: ScrollBehavior = 'instant') {
    const list = listRef.current;
    if (!list) return;
    const option = list.children[number] as HTMLElement;
    const top = wheel ? number * size() : Math.max(0, option.offsetTop - (list.clientHeight - option.offsetHeight) / 2);
    scrollingTo.current = top;
    list.scrollTo({ top, behavior });
  }

  useLayoutEffect(() => { center(current.current); }, [wheel]);
  useLayoutEffect(() => {
    if (current.current === selected) return;
    current.current = selected;
    center(selected);
  }, [selected]);

  function select(number: number, roll = false) {
    const next = Math.min(count - 1, Math.max(0, number));
    const smooth = roll && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (wheel && next !== current.current) pulse();
    current.current = next;
    onChange(formatNumber(next));
    center(next, smooth ? 'smooth' : 'instant');
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onAccept();
      return;
    }
    const number = current.current;
    const next = { ArrowUp: number - 1, ArrowDown: number + 1, Home: 0, End: count - 1,
      PageUp: number - 5, PageDown: number + 5 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(next);
  }

  return <div className="oui-time-column">
    <span aria-hidden="true">{heading}</span>
    <div ref={listRef} className={`oui-time-list${wheel ? ' oui-time-wheel' : ''}`} role="listbox" tabIndex={0}
      aria-label={label} data-no-orbit-swipe={wheel || undefined} aria-activedescendant={`${id}-${selected}`} onKeyDown={onKeyDown}
      onPointerDown={() => { scrollingTo.current = null; }} onWheel={() => { scrollingTo.current = null; }}
      onScroll={event => {
        if (!wheel) return;
        const top = event.currentTarget.scrollTop;
        if (scrollingTo.current !== null) {
          if (Math.abs(top - scrollingTo.current) <= 1) scrollingTo.current = null;
          return;
        }
        const row = size();
        if (!row) return;
        const next = Math.max(0, Math.min(count - 1, Math.round(top / row)));
        if (Number.isFinite(next) && next !== current.current) {
          current.current = next;
          pulse();
          onChange(formatNumber(next));
        }
      }}>
      {Array.from({ length: count }, (_, number) => <div key={number} id={`${id}-${number}`} role="option"
        aria-selected={number === selected} onMouseDown={event => event.preventDefault()}
        onClick={() => { listRef.current?.focus({ preventScroll: true }); select(number, wheel); }}>{formatNumber(number)}</div>)}
    </div>
  </div>;
}

export interface TimePickerProps extends PickerTriggerProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  disabled?: boolean;
  required?: boolean;
  onValidityChange?: (valid: boolean) => void;
  /** Report only valid times (or an optional empty value) to onChange when typing inline. */
  commitOnly?: boolean;
  /** Standalone picker for an external or custom trigger. */
  triggerOnly?: boolean;
  allowDirectInput?: boolean;
}

/** Minute-precision clock UI. Inline legacy forms can continue receiving text drafts for validation. */
export function TimePicker({
  value, onChange, label = '时间', disabled = false, required = true, onValidityChange, commitOnly = false,
  triggerOnly = false, allowDirectInput = true, trigger, anchorRef, ...control
}: TimePickerProps) {
  const touch = useTouchPicker(), id = useId();
  const timeName = label.endsWith('时间') ? label : `${label}时间`;
  const { open, setOpen } = usePickerOpen(control, disabled);
  const [text, setText] = useState(value);
  const [selection, setSelection] = useState('00:00');
  const lastWheel = useRef('00:00');
  const [direct, setDirect] = useState(false);
  const input = useRef<HTMLInputElement>(null), directInput = useRef<HTMLInputElement>(null);
  const hour = useRef<HTMLDivElement>(null), minute = useRef<HTMLDivElement>(null), confirm = useRef<HTMLButtonElement>(null);
  const valid = disabled || (!required && !text) || isClockTime(text);

  useEffect(() => setText(value), [value]);
  useEffect(() => { input.current?.setCustomValidity(valid ? '' : timeError); onValidityChange?.(valid); }, [valid, onValidityChange]);
  useLayoutEffect(() => {
    if (!open) return;
    setSelection(isClockTime(text) ? text : isClockTime(value) ? value : '00:00');
    setDirect(false);
    // Take a fresh snapshot each time the picker opens.
  }, [open]);
  useEffect(() => { if (open && direct) directInput.current?.focus(); }, [open, direct]);

  const dismiss = () => setOpen(false);
  const accept = () => {
    if (!isClockTime(selection)) return;
    setText(selection);
    onChange(selection);
    dismiss();
  };
  const writeText = (next: string) => {
    setText(next);
    if (!commitOnly || isClockTime(next) || (!required && !next)) onChange(next);
  };
  const defaultTrigger = !triggerOnly || !anchorRef ? <button type="button" className={triggerOnly ? 'oui-button oui-button--secondary' : 'oui-time-trigger'}
    aria-label={`选择${label}`} disabled={disabled}><Clock size={17} strokeWidth={1.5} aria-hidden="true" />{triggerOnly ? text || '选择时间' : null}</button> : undefined;
  const actions = <><Button onClick={dismiss}>取消</Button><Button ref={confirm} variant="primary" onClick={accept}
    disabled={!isClockTime(selection)}>{touch ? '完成' : '确定'}</Button></>;
  const picker = <PickerOverlay touch={touch} title={`${timeName}选择`} trigger={trigger ?? defaultTrigger} anchorRef={anchorRef}
    open={open} setOpen={setOpen} initialFocus={hour} className="oui-clock-picker" disabled={disabled}
    align={triggerOnly ? 'end' : 'start'} footer={touch && actions}>
    {open && <div role="group" aria-label={`${timeName}选择`} className="oui-clock-content">
      {direct ? <div className="oui-clock-direct">
        <Input ref={directInput} value={selection} aria-label={`输入${timeName}`} placeholder="HH:mm"
          aria-invalid={!isClockTime(selection) || undefined} aria-describedby={!isClockTime(selection) ? `${id}-direct-error` : undefined}
          inputMode="text" onChange={event => setSelection(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); accept(); }
          }} />
        {!isClockTime(selection) && <small className="oui-field-error" id={`${id}-direct-error`}>{timeError}</small>}
      </div> : <div className="oui-time-lists">
        <ClockList label={`${timeName}：小时`} heading="时" listRef={hour} count={24} wheel={touch} value={selection.slice(0, 2)}
          onChange={next => setSelection(current => `${next}:${current.slice(3)}`)} onAccept={() => minute.current?.focus()} />
        <ClockList label={`${timeName}：分钟`} heading="分" listRef={minute} count={60} wheel={touch} value={selection.slice(3)}
          onChange={next => setSelection(current => `${current.slice(0, 2)}:${next}`)} onAccept={() => confirm.current?.focus()} />
      </div>}
      {touch && allowDirectInput && <Button variant="quiet" size="small" className="oui-clock-mode" onClick={() => {
        if (!direct) lastWheel.current = selection;
        else if (!isClockTime(selection)) setSelection(lastWheel.current);
        setDirect(!direct);
      }}>{direct ? '使用滚轮' : '直接输入'}</Button>}
      {!touch && <div className="oui-picker-footer">{actions}</div>}
    </div>}
  </PickerOverlay>;
  if (triggerOnly) return picker;
  return <div className="oui-time">
    <div className="oui-time-input">
      <Input ref={input} type="text" pattern="([01][0-9]|2[0-3]):[0-5][0-9]" inputMode="text" autoCapitalize="none"
        spellCheck={false} placeholder="HH:mm" aria-label={label} aria-describedby={!valid ? `${id}-error` : undefined}
        aria-invalid={!valid || undefined} required={required} disabled={disabled} value={text} onChange={event => writeText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true); }
          if (event.key === 'Enter' && !valid) { event.preventDefault(); input.current?.reportValidity(); }
        }} />
      {picker}
    </div>
    {!valid && <small id={`${id}-error`} className="oui-field-error">{timeError}</small>}
  </div>;
}
