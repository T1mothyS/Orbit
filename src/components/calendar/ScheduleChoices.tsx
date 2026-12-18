import { Clock, Sun } from 'lucide-react';
import { Input } from '../../ui';
import { useId } from 'react';


const timeModes = [
  { value: 'timed', label: '指定时间', Icon: Clock },
  { value: 'allDay', label: '全天', Icon: Sun },
] as const;

export type ScheduleTimeMode = 'timed' | 'allDay' | 'unscheduled';

export function ScheduleTimeModeSwitch({ value, canBeUnscheduled, onChange }: {
  value: ScheduleTimeMode; canBeUnscheduled: boolean; onChange: (value: ScheduleTimeMode) => void;
}) {
  const name = useId();
  const selected = timeModes.findIndex(mode => mode.value === value);
  return <fieldset className="choice-field">
    <legend>时间类型</legend>
    <div className="mode-row">
      <div className="mode-track" data-selected={selected}>
        <span className="mode-thumb" aria-hidden="true" />
        {timeModes.map(({ value: mode, label, Icon }) => <label key={mode} className="mode-option">
          <Input className="choice-input" type="radio" name={name} checked={value === mode} onChange={() => onChange(mode)} />
          <Icon size={15} aria-hidden="true" />{label}
        </label>)}
      </div>
      {canBeUnscheduled && <label className="unscheduled-option">
        <Input className="choice-input" type="radio" name={name} checked={value === 'unscheduled'} onChange={() => onChange('unscheduled')} />
        无固定期限
      </label>}
    </div>
  </fieldset>;
}
