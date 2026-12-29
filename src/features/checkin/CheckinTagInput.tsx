import { Button, Input } from '../../ui';

/** Project options accept multi-line paste as a batch. Record choices use TagSelector. */
export function CheckinTagInput({ id, value, onChange, onAdd, disabled, invalid }: {
  id: string;
  invalid: boolean;
  value: string;
  onChange: (value: string) => void;
  onAdd: (labels: string) => void;
  disabled: boolean;
}) {
  return <div className="checkin-tag-input">
    <Input id={id} value={value} disabled={disabled} aria-invalid={invalid || undefined}
      aria-describedby={id + '-description'} onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onAdd(value);
      }}
      onPaste={event => {
        const text = event.clipboardData.getData('text/plain');
        if (!/[\r\n]/.test(text)) return;
        event.preventDefault();
        onAdd(text);
      }} />
    <Button variant="secondary" disabled={disabled || !value.trim()} onClick={() => onAdd(value)}>添加</Button>
  </div>;
}
