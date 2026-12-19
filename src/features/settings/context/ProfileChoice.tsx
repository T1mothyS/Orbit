import { useMemo, useState } from 'react';
import { Button, Input, SettingRow } from '../../../ui';
import { SettingsPicker } from '../SettingsPicker';

const languages = new Map(Object.entries({
  'zh-CN':'简体中文', 'zh-TW':'繁体中文（台湾）', 'zh-HK':'繁体中文（香港）',
  en:'英语', 'en-US':'英语（美国）', 'en-GB':'英语（英国）', ja:'日语', ko:'韩语', fr:'法语',
  de:'德语', es:'西班牙语', it:'意大利语', pt:'葡萄牙语', ru:'俄语', ar:'阿拉伯语', hi:'印地语',
}));
const areas = new Map(Object.entries({ Asia:'亚洲', America:'美洲', Europe:'欧洲', Australia:'澳大利亚',
  Pacific:'太平洋', Atlantic:'大西洋', Africa:'非洲', Indian:'印度洋', Antarctica:'南极洲' }));

const cities = new Map(Object.entries({ 'Asia/Shanghai': '上海', 'Asia/Tokyo': '东京', 'Europe/London': '伦敦', 'America/New_York': '纽约', 'America/Los_Angeles': '洛杉矶' }));

function zoneLabel(zone: string) {
  try {
    const part = (style: 'long' | 'shortOffset') => new Intl.DateTimeFormat('zh-CN', {
      timeZone: zone, timeZoneName: style,
    }).formatToParts(new Date()).find(p => p.type === 'timeZoneName')?.value;
    return [cities.get(zone), part('long'), part('shortOffset')?.replace('GMT','UTC')].filter(Boolean).join(' · ') || zone;
  } catch { return zone; }
}

export function ProfileChoice({name, zone, value, onChange}: {
  name: string; zone: boolean; value: string; onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const groups = useMemo(() => {
    if (!open) return [];
    const supported = (Intl as typeof Intl & {supportedValuesOf?: (key: string) => string[]}).supportedValuesOf;
    const values = zone ? ['UTC', 'Asia/Shanghai', 'Asia/Hong_Kong', ...(supported?.('timeZone') ?? [])] : Array.from(languages.keys());
    const rows = new Map<string, {id:string; name:string; description?:string}[]>();
    for (const id of new Set(value ? [value, ...values] : values)) {
      const group = zone ? areas.get(id.split('/')[0]) || '其他时区' : '语言';
      if (!rows.has(group)) rows.set(group, []);
      rows.get(group)!.push({id, name: zone ? zoneLabel(id) : languages.get(id) || id, description: id});
    }
    return Array.from(rows, ([id, options]) => ({id, name: id, options}));
  }, [open, value, zone]);
  const pick = (choice: string) => {onChange(choice); setOpen(false);};
  const current = groups.find(group => group.options.some(item => item.id === value));
  return <>
    <SettingRow label={name} value={value ? zone ? zoneLabel(value) : languages.get(value) || value : '未设置'}
      aria-haspopup="dialog" onPress={() => {setCustom(''); setOpen(true);}}/>
    {open && <SettingsPicker title={'选择' + name} groups={groups} placeholder={'搜索' + name + '或代码'}
      selected={current ? [current.id, value] : undefined} onClose={() => setOpen(false)}
      onSelect={(_, id) => pick(id)}>
      <SettingRow label="未设置" aria-pressed={!value} chevron={false} onPress={() => pick('')}/>
      <div className="settings-choice-custom">
        <Input aria-label={'自定义' + name} placeholder={zone ? '自定义时区标识' : '自定义语言'}
          value={custom} onChange={e => setCustom(e.target.value)}/>
        <Button variant="quiet" disabled={!custom.trim()} onClick={() => pick(custom.trim())}>使用</Button>
      </div>
    </SettingsPicker>}
  </>;
}
