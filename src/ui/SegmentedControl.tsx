import { useRef, type CSSProperties, type KeyboardEvent } from 'react';

export interface SegmentedOption<T extends string = string> { value: T; label: string; disabled?: boolean; sentiment?: 'more' | 'less' | 'neutral' }
export interface SegmentedControlProps<T extends string = string> {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
}

export function SegmentedControl<T extends string>({
  label, value, options, disabled, onChange, legacy,
}: SegmentedControlProps<T> & { legacy?: boolean }) {
  const gesture = useRef<{ id: number; x: number; y: number; axis?: 'x' | 'y' } | null>(null);
  const suppressClick = useRef(false);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = options.findIndex(option => option.value === value);
  const first = options.findIndex(option => !option.disabled);
  const tabStop = selected !== -1 && !options[selected].disabled ? selected : first;
  const style = { '--orbit-segment-count': options.length, '--orbit-segment-selected': Math.max(0, selected) } as CSSProperties;

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const enabled = options.map((option, position) => option.disabled ? -1 : position).filter(position => position !== -1);
    if (!enabled.length) return;
    const current = enabled.indexOf(index);
    const direction = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
    const step = event.key === 'ArrowLeft' ? -direction : event.key === 'ArrowRight' ? direction : 0;
    let next: number;
    if (event.key === 'Home') next = enabled[0];
    else if (event.key === 'End') next = enabled[enabled.length - 1];
    else if (step) next = enabled[legacy ? (step === 1 ? enabled.length - 1 : 0) : (enabled.length + current + step) % enabled.length];
    else return;
    event.preventDefault();
    onChange(options[next].value);
    buttons.current[next]?.focus();
  }

  if (!options.length) return null;
  return <div className={legacy ? 'orbit-segmented' : 'oui-segmented'} role="group" aria-label={label} aria-disabled={disabled || undefined}
    data-value={value} data-index={selected} style={legacy ? undefined : style}
    onPointerDown={event => {
      if (!disabled && event.isPrimary && event.button === 0) {
        suppressClick.current = false;
        if (legacy) gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }
    }}
    onPointerMove={event => {
      const start = gesture.current;
      if (!start || start.id !== event.pointerId) return;
      const dx = event.clientX - start.x, dy = event.clientY - start.y;
      if (!start.axis && Math.hypot(dx, dy) >= 8) start.axis = Math.abs(dx) > Math.abs(dy) * 1.4 ? 'x' : 'y';
      if (start.axis === 'x') { event.currentTarget.setPointerCapture(event.pointerId); suppressClick.current = true; }
    }}
    onPointerUp={event => {
      const start = gesture.current;
      gesture.current = null;
      if (!start || start.id !== event.pointerId || disabled) return;
      if (start.axis === 'x' && Math.abs(event.clientX - start.x) >= 24) onChange(options[event.clientX > start.x ? 1 : 0].value);
    }}
    onPointerCancel={() => { gesture.current = null; suppressClick.current = legacy === true; }}
    onLostPointerCapture={() => { gesture.current = null; }}>
    {selected !== -1 && <span className={legacy ? 'orbit-segmented-indicator' : 'oui-segmented-indicator'} aria-hidden="true" />}
    {options.map((option, index) => <button key={option.value} data-sentiment={option.sentiment} type="button" ref={node => { buttons.current[index] = node; }}
      disabled={disabled || option.disabled} tabIndex={legacy ? undefined : index === tabStop ? 0 : -1} aria-pressed={value === option.value}
      onClick={event => {
        if (event.detail && suppressClick.current) { suppressClick.current = false; return; }
        onChange(option.value);
      }} onKeyDown={event => navigate(event, index)}>{option.label}</button>)}
  </div>;
}

/** Two-option compatibility entry point for callers with the existing composer styling and swipe gesture. */
export function OrbitSegmentedControl<T extends string>(props: SegmentedControlProps<T> & { options: [SegmentedOption<T>, SegmentedOption<T>] }) {
  return <SegmentedControl {...props} legacy />;
}
