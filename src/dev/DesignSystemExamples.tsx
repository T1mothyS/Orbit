import { useCallback, useRef, useState } from 'react';
import { Bell, Trash2 } from 'lucide-react';
import {
  Button, DatePicker, DateTimePicker, FormField, IconButton, SearchField, SearchableSelect, Section, SegmentedControl, StepSlider,
  SelectSheet, SettingRow, Switch, TagSelector, Textarea, TimePicker, Tooltip,
} from '../ui';

const cities = [
  { value: 'shenzhen', label: '深圳' }, { value: 'shanghai', label: '上海' }, { value: 'hangzhou', label: '杭州' },
  { value: 'chengdu', label: '成都' }, { value: 'beijing', label: '北京' },
  { value: 'long-location', label: '深圳市南山区·粤海街道·科技园及周边常用提醒地点' },
  { value: 'disabled', label: '暂未开放的城市', disabled: true },
];
const presets = ['日常', '工作', '出行', '阅读'];
const shortcuts = ['today', 'tomorrow', 'nextMonday'] as const;
const segments = [{ value: 'daily', label: '每天' }, { value: 'workdays', label: '工作日' }, { value: 'custom', label: '自定义', disabled: true }];

export function DesignSystemExamples({ controlledTagDraft = false }: { controlledTagDraft?: boolean }) {
  const [time, setTime] = useState('09:37');
  const [timeOpen, setTimeOpen] = useState(false);
  const timeRow = useRef<HTMLElement>(null);
  const [alerts, setAlerts] = useState(true);
  const [city, setCity] = useState<string | null>('shenzhen');
  const [citiesSelected, setCitiesSelected] = useState<string[]>(['shanghai']);
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [memo, setMemo] = useState('');
  const [date, setDate] = useState('2026-12-08');
  const [reminderDate, setReminderDate] = useState('');
  const [invalidDate, setInvalidDate] = useState('2026-02-30');
  const [boundedDate, setBoundedDate] = useState('2026-12-08');
  const [dateTime, setDateTime] = useState('2026-12-08T18:30');
  const [text, setText] = useState('');
  const [weight, setWeight] = useState('0');
  const [frequency, setFrequency] = useState('daily');
  const [message, setMessage] = useState('');
  const failed = useRef(false);

  const searchCities = useCallback(async (query: string, signal: AbortSignal) => {
    await new Promise<void>(resolve => window.setTimeout(resolve, 280));
    if (signal.aborted) return [];
    if (query === '深圳' && !failed.current) {
      failed.current = true;
      throw new Error('示例搜索暂时不可用');
    }
    return cities.filter(city => city.label.includes(query));
  }, []);

  return <>
    <Section layout="grouped" title="提醒偏好">
      <SettingRow label="接收提醒" compact><Switch label="接收提醒" checked={alerts} onCheckedChange={setAlerts} /></SettingRow>
      <SettingRow ref={timeRow} label="提醒时间" value={time} onPress={() => setTimeOpen(true)} disabled={!alerts}
        aria-haspopup="dialog" aria-expanded={timeOpen} />
      <SearchableSelect label="提醒城市" options={cities} value={city} onValueChange={setCity} clearable
        searchPlaceholder="搜索城市，例如上海" trigger={<SettingRow label="提醒城市"
          value={cities.find(option => option.value === city)?.label} placeholder="选择城市" />} />
      <SettingRow label="显示范围" value="深圳市南山区粤海街道科技园及周边的全部常用提醒地点" onPress={() => setMessage('已打开显示范围示例')} />
      <SettingRow label="试听提醒" compact>
        <Tooltip content="预览提醒反馈"><IconButton shape="circle" surface="soft" label="试听提醒"
          onClick={() => setMessage('已试听示例提醒')}><Bell /></IconButton></Tooltip>
      </SettingRow>
    </Section>
    <TimePicker label="提醒时间" value={time} onChange={setTime} triggerOnly open={timeOpen} onOpenChange={setTimeOpen} anchorRef={timeRow} />
    {message && <p className="oui-help" role="status">{message}</p>}

    <div className="gallery-combination-grid">
      <Section title="标签与备注" description="选择预置标签时，自定义标签草稿和备注会继续保留。">
        <div className="gallery-specimens">
          <TagSelector label="提醒标签" value={tags} onValueChange={setTags} presets={presets} maxTags={3} maxLength={12}
            {...(controlledTagDraft ? { inputValue: tagDraft, onInputValueChange: setTagDraft } : {})} />
          <FormField label="备注" id="primitive-memo">
            <Textarea id="primitive-memo" value={memo} onChange={event => setMemo(event.target.value)} rows={3} placeholder="补充提醒事项" />
          </FormField>
        </div>
      </Section>
      <Section title="日期与时间" description="可从日历选择，也可以直接输入。">
        <div className="gallery-specimens">
          <FormField label="计划日期" id="primitive-date">
            <DatePicker id="primitive-date" label="计划日期" value={date} onChange={setDate} shortcuts={shortcuts} clearable />
          </FormField>
          <FormField label="开始日期和时间" id="primitive-datetime">
            <DateTimePicker id="primitive-datetime" label="开始" value={dateTime} onChange={setDateTime} shortcuts={shortcuts} commitOnly />
          </FormField>
          <DatePicker triggerOnly label="下次提醒日期" value={reminderDate} onChange={setReminderDate}
            shortcuts={shortcuts} clearable trigger={<SettingRow label="下次提醒日期" value={reminderDate || undefined} placeholder="选择日期" />} />
          <FormField label="日期错误示例" id="primitive-invalid-date">
            <DatePicker id="primitive-invalid-date" label="日期错误示例" value={invalidDate} onChange={setInvalidDate} />
          </FormField>
          <FormField label="限日期范围示例" id="primitive-bounded-date">
            <DatePicker id="primitive-bounded-date" label="限日期范围示例" value={boundedDate} onChange={setBoundedDate}
              min="2026-12-07" max="2026-12-08" shortcuts={shortcuts} />
          </FormField>
        </div>
      </Section>
    </div>

    <Section title="搜索与状态" description="异步城市搜索可演示加载、空结果和重试。首次搜索「深圳」会触发示例错误。">
      <div className="gallery-combination-grid gallery-specimens">
        <div className="gallery-specimens">
          <FormField label="搜索框" id="primitive-search">
            <SearchField id="primitive-search" label="搜索示例" value={text} onValueChange={setText} placeholder="搜索关键词" />
          </FormField>
          <SearchableSelect label="异步城市多选" multiple options={cities} value={citiesSelected}
            onValueChange={setCitiesSelected} onSearch={searchCities} clearable />
          <SelectSheet label="空选项示例" value={null} onValueChange={() => undefined} placeholder="打开空选项" />
        </div>
        <div className="gallery-specimens">
          <SegmentedControl label="提醒频率" value={frequency} onChange={setFrequency} options={segments} />
          <TimePicker label="手动时间" value={time} onChange={setTime} commitOnly />
          <div className="gallery-inline">
            <IconButton shape="circle" surface="soft" tone="danger" label="清除示例草稿"
              onClick={() => { setMemo(''); setMessage('已清除示例备注'); }}><Trash2 /></IconButton>
            <IconButton shape="circle" surface="soft" label="提醒动作加载中" loading><Bell /></IconButton>
            <Button disabled>动作暂不可用</Button>
          </div>
        </div>
      </div>
    </Section>
    <Section title="分档选择">
      <StepSlider label="阅读频率" value={weight} onChange={setWeight} commitOnRelease
        options={[{ value: '-1', label: '少看', sentiment: 'less' }, { value: '0', label: '默认', sentiment: 'neutral' }, { value: '1', label: '多看', sentiment: 'more' }]} />
    </Section>
  </>;
}
