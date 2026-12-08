import { useEffect, useRef, useState } from 'react';
import { isClockTime, SettingRow, TimePicker } from '../../../ui';
import { useSettingsActive } from '../SettingsState';

export function formatSettingsTime(hour: number, minute: number) {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function SettingsTimeRow({ label, pickerLabel = label, description, id, value, disabled, onSave }: {
  label: string; pickerLabel?: string; description?: string; id?: string; value: string; disabled?: boolean; onSave: (value: string) => void;
}) {
  const [open, setOpen] = useState(false), active = useSettingsActive();
  const anchor = useRef<HTMLElement>(null);
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  return <>
    <SettingRow ref={anchor} id={id} label={label} description={description} value={value} disabled={disabled}
      onPress={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={active && open} />
    <TimePicker label={pickerLabel} value={value} triggerOnly open={active && open} onOpenChange={setOpen} anchorRef={anchor}
      disabled={disabled} onChange={next => { if (isClockTime(next)) onSave(next); }} />
  </>;
}
