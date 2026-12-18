import { useId, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Input } from './Fields';

export type StepOption = { value: string; label?: string; tone?: string; sentiment?: 'more' | 'neutral' | 'less' };
export interface StepSliderProps {
  label: string;
  value: string;
  options: readonly StepOption[];
  onChange: (value: string) => void;
  /** For network-backed settings, preview locally and save only the released step. */
  commitOnRelease?: boolean;
  busy?: boolean;
  hideLabel?: boolean;
}

export function StepSlider({ label, value, options, onChange, commitOnRelease, busy, hideLabel }: StepSliderProps) {
  const [preview, setPreview] = useState<string>();
  const current = preview ?? value;
  const name = useId();
  const pointer = useRef<{ id: number; x: number; y: number; dragging: boolean; step?: string } | null>(null);
  const skipClick = useRef(false);
  const selected = options.findIndex(option => option.value === current);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (busy || !event.isPrimary || event.button !== 0) return;
    if ((event.target as HTMLElement).closest(':disabled')) return;
    skipClick.current = false;
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
    (event.target as Element).setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const gesture = pointer.current;
    if (busy || !options.length || gesture?.id !== event.pointerId) return;
    const dx = Math.abs(event.clientX - gesture.x);
    const dy = Math.abs(event.clientY - gesture.y);
    if (!gesture.dragging && (dx < 5 || dx < dy)) return;
    gesture.dragging = true;
    skipClick.current = true;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const index = Math.max(0, Math.min(options.length - 1, Math.floor((event.clientX - left) / width * options.length)));
    if (index === selected) return;
    if (commitOnRelease) {
      gesture.step = options[index].value;
      setPreview(gesture.step);
    } else onChange(options[index].value);
  }

  return <fieldset className="choice-field oui-step-field" aria-label={hideLabel ? label : undefined} aria-busy={busy} aria-disabled={busy}>
    <legend hidden={hideLabel}>{label}</legend>
    <div className="step-slider" style={{ '--step-count': options.length, '--selected-step': Math.max(0, selected) } as CSSProperties}
      onPointerDown={startDrag} onPointerMove={moveDrag}
      onPointerUp={event => {
        const gesture = pointer.current;
        if (gesture?.id !== event.pointerId) return;
        if (gesture.dragging) event.currentTarget.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true });
        pointer.current = null;
        setPreview(undefined);
        if (!busy && gesture.step !== undefined && gesture.step !== value) onChange(gesture.step);
      }}
      onPointerCancel={() => { pointer.current = null; skipClick.current = false; setPreview(undefined); }}
      onLostPointerCapture={event => {
        if (pointer.current?.id === event.pointerId) { pointer.current = null; setPreview(undefined); }
      }}
      onClickCapture={event => {
        if (!skipClick.current || event.detail === 0) return;
        skipClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <div className="step-track" aria-hidden="true" />
      {selected >= 0 && <div className="step-thumb" data-tone={options[selected].tone} data-sentiment={options[selected].sentiment} aria-hidden="true"><i /></div>}
      {options.map(option => <label key={option.value} className="step-option" data-tone={option.tone} data-sentiment={option.sentiment}>
        <Input className="choice-input" type="radio" name={name} value={option.value}
          checked={current === option.value} onChange={() => { if (!busy) onChange(option.value); }} aria-label={option.label || option.value} />
        <i className="step-dot" aria-hidden="true" />
        <span>{option.label || option.value}</span>
      </label>)}
    </div>
  </fieldset>;
}
