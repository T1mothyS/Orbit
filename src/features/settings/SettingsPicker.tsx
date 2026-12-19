import { useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { Dialog, Sheet, SettingRow, Input, Select, type SelectProps } from '../../ui';
import { useTouchPicker } from '../../ui/PickerOverlay';

export type ChoiceGroup = {
  id: string;
  name: string;
  message?: string;
  options: { id: string; name: string; description?: string; disabled?: boolean }[];
};

export function SettingsPicker({title, groups, selected, busy, onClose, onSelect, header, children, placeholder = '搜索'}: {
  title: string; groups: ChoiceGroup[]; selected?: [string, string]; busy?: boolean;
  onClose: () => void; onSelect: (group: string, value: string) => void;
  header?: ReactNode; children?: ReactNode; placeholder?: string;
}) {
  const [filter, setFilter] = useState('');
  const mobile = useTouchPicker();
  const Surface = mobile ? Sheet : Dialog;
  const query = filter.trim().toLocaleLowerCase();
  const visible = groups.map(group => ({ ...group, options: group.options.filter(item =>
    [group.name, item.id, item.name, item.description].some(text => text?.toLocaleLowerCase().includes(query))
  )})).filter(group => group.options.length || (!query && group.message));
  return <Surface open title={title} headerActions={header} busy={busy}
    onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <div className="settings-picker">
      <Input type="search" aria-label={placeholder} placeholder={placeholder} value={filter}
        onChange={e => setFilter(e.target.value)}/>
      {children}
      {visible.map(group => <section key={group.id} aria-label={group.name}>
        <h3>{group.name}</h3>
        {group.message && <p className="oui-help">{group.message}</p>}
        {group.options.map(item => {
          const active = selected?.[0] === group.id && selected[1] === item.id;
          return <SettingRow key={item.id} label={item.name} description={item.description}
            disabled={busy || item.disabled} aria-pressed={active} chevron={false}
            trailingIcon={active ? <Check size={18}/> : undefined}
            onPress={() => onSelect(group.id, item.id)}/>;
        })}
      </section>)}
      {!visible.length && <p className="oui-help" role="status">{query ? '没有匹配项' : '暂无可选项'}</p>}
    </div>
  </Surface>;
}

// Keep compact form choices native to Orbit. Open large catalogues in a searchable surface.
export function CatalogSelect({ showLabel, ...props }: Pick<SelectProps, 'label' | 'value' | 'options' | 'disabled' | 'placeholder' | 'onValueChange'> & { showLabel?: boolean }) {
  const {label, value, options, disabled, placeholder, onValueChange} = props;
  const [open, setOpen] = useState(false);
  if (options.length <= 8 && !open) {
    const select = <Select {...props}/>;
    return showLabel ? <label>{label}{select}</label> : select;
  }
  return <>
    <SettingRow label={label} value={options.find(option => option.value === value)?.label || placeholder || '请选择'}
      disabled={disabled} aria-haspopup="dialog" onPress={() => setOpen(true)}/>
    {open && <SettingsPicker title={'选择' + label} placeholder={'搜索' + label}
      groups={[{id: label, name: label, options: options.map(option => ({
        id: option.value, name: option.label, disabled: disabled || option.disabled,
      }))}]} selected={value === null ? undefined : [label, value]} onClose={() => setOpen(false)}
      onSelect={(_, id) => { if (id !== value) onValueChange(id); setOpen(false); }}/>}
  </>;
}
