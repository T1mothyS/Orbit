import { useCheckinExit } from './useCheckinExit';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Info, Plus } from 'lucide-react';
import { IconButton, Popover, Button, Checkbox, FormField, InlineNotice, Input, Select, Sheet, Textarea, TimePicker } from '../../ui';
import { usePageRequest } from '../../hooks/usePageRequest';
import { readCheckinProjects } from '../../services/checkin-read';
import { projectRevisionIssue, sameProjectConfig, saveCheckinProject } from '../../services/checkin-project';
import { uncertainWrite } from '../../utils/writeRecovery';
import { CHECKIN_DEFAULT, CHECKIN_FIELDS, CHECKIN_TEMPLATES, type CheckinConfig, type CheckinField, type CheckinProject } from '../../utils/checkin';
import { checkinChanged } from './api';
import { CheckinTagInput } from './CheckinTagInput';

const weekdays = ['日','一','二','三','四','五','六'];
const fieldNames: Record<CheckinField, string> = { done: '完成状态', number: '数值', choice: '选项', note: '备注', photo: '图片' };
const iconOptions = [
  { value: 'check', label: '通用' }, { value: 'meal', label: '饮食' }, { value: 'measure', label: '测量' },
  { value: 'care', label: '护理' }, { value: 'medicine', label: '用药' },
];

type ReadPause = { message: string; retry?: () => void };

export function ProjectReadNotice({ paused }: { paused: ReadPause }) {
  return <div role="status">{paused.message}
    {paused.retry && <Button type="button" variant="quiet" size="small" onClick={paused.retry}>重试</Button>}
  </div>;
}

export function ProjectSheet({ project, onClose, onSaved, onVerified, paused }: {
  project?: CheckinProject;
  paused?: ReadPause;
  onClose: () => void;
  onSaved?: (project: CheckinProject) => void;
  onVerified?: (project: CheckinProject) => void;
}) {
  const request = usePageRequest();
  const [pending, setPending] = useState<CheckinConfig>();
  const [result, setResult] = useState('');
  const [matched, setMatched] = useState(false);
  const [draft, setDraft] = useState(project?.config ?? CHECKIN_DEFAULT);
  const [optionText, setOptionText] = useState('');
  const [template, setTemplate] = useState('custom');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [optionError, setOptionError] = useState('');
  const choices = draft.fields.includes('choice') ? optionList(draft.options, optionText) : { issue: '', options: [] };
  const matchesVerified = !pending && matched && project
    ? !choices.issue && sameProjectConfig(project.config, { ...draft, options: choices.options })
    : undefined;
  const exit = useCheckinExit('打卡项目', { ...draft, name: draft.name.trim(), fields: [...draft.fields].sort(),
    required: [...draft.required].sort(), optionText: optionText.trim() }, onClose, busy, { pending: !!pending, matchesVerified });
  const failure = useRef<HTMLDivElement>(null);
  const nameError = !pending && /名称/.test(error) ? error : undefined;
  useEffect(() => { if (!error || busy) return;
    if (nameError) document.getElementById('checkin-project-name')?.focus();
    else failure.current?.focus(); }, [error, busy, nameError]);
  const saving = useRef(false);
  const change = <K extends keyof CheckinConfig>(key: K, value: CheckinConfig[K]) => setDraft(current => ({ ...current, [key]: value }));
  const toggleField = (field: CheckinField, checked: boolean) => setDraft(current => ({
    ...current,
    fields: checked ? [...current.fields, field] : current.fields.filter(item => item !== field),
    required: checked ? current.required : current.required.filter(item => item !== field),
  }));
  function optionList(existing: string[], text: string) {
    const options = [...new Set([...existing, ...text.split(/\r\n?|\n/).map(label => label.trim()).filter(Boolean)])];
    const issue = options.some(label => label.length > 60) ? '每个选项最多 60 字'
      : options.length > 24 ? '常用选项最多 24 项' : '';
    return { options, issue };
  }
  function removeOption(option: string, trigger: HTMLButtonElement) {
    // Move focus before removing the button, so the sheet doesn't reclaim it on the next frame.
    const adjacent = trigger.nextElementSibling ?? trigger.previousElementSibling;
    const target = !optionText.trim() && adjacent instanceof HTMLButtonElement
      ? adjacent : document.getElementById('checkin-options');
    target?.focus();
    const remaining = draft.options.filter(label => label !== option);
    change('options', remaining);
    if (optionError) setOptionError(optionList(remaining, optionText).issue);
  }
  function nextOptions(text: string) {
    const { options, issue } = optionList(draft.options, text);
    setOptionError(issue);
    if (issue) {
      document.getElementById('checkin-options')?.focus();
      return null;
    }
    return options;
  }
  function addOptions(text: string) {
    const options = nextOptions(text);
    if (!options) return;
    change('options', options);
    setOptionText('');
  }

  async function compare() {
    if (!pending || saving.current) return;
    saving.current = true;
    setBusy(true);
    setResult('');
    try {
      const rows = await readCheckinProjects(request, new AbortController().signal);
      if (project) {
        const current = rows.find(row => row.projectId === project.projectId);
        if (!current) { setResult('清单中暂时找不到这个项目，请稍后再核对。'); return; }
        const issue = projectRevisionIssue(current, project);
        if (issue) { setResult(issue); return; }
        if (sameProjectConfig(current.config, pending)) {
          setResult('当前项目与提交内容一致。');
          setError('');
          setPending(undefined);
          setMatched(true);
          onVerified?.(current);
          checkinChanged('read');
        } else if (current.id === project.id) {
          setPending(undefined);
          setError('');
          setResult('清单仍是原修订，可检查草稿后重新保存。');
        } else {
          setResult('当前项目已更新，和提交内容不同。请保留草稿并查看最新项目。');
          checkinChanged('read');
        }
      } else {
        const matching = rows.filter(row => row.config.name === pending.name.trim());
        if (matching.length) {
          setResult('有 ' + matching.length + ' 个同名项目，其中 ' + matching.filter(row => sameProjectConfig(row.config, pending)).length
            + ' 个内容一致。无法确定是哪次新建，请先查看项目清单。');
          checkinChanged('read');
        } else {
          setPending(undefined);
          setError('');
          setResult('清单中未找到同名项目。请确认没有创建后再保存。');
        }
      }
    } catch (cause) {
      setResult((cause as Error).message || '暂时无法读取项目，请稍后再核对。');
    } finally { saving.current = false; setBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving.current || paused) return;
    const options = draft.fields.includes('choice') ? nextOptions(optionText) : [];
    if (!options) return;
    if (pending) { failure.current?.focus(); return; }
    if (matchesVerified) { onClose(); return; }
    const submitted = { ...draft, options };
    saving.current = true;
    setResult('');
    setBusy(true);
    setError('');
    try {
      const saved = await saveCheckinProject(request, submitted, project);
      onSaved?.(saved);
      checkinChanged();
      onClose();
    } catch (cause) {
      if (uncertainWrite(cause)) setPending(submitted);
      setError((cause as Error).message);
    }
    finally { saving.current = false; setBusy(false); }
  }
  return <Sheet open busy={busy} canClose={exit.canClose} title={project ? '编辑项目' : '新建打卡项目'} onOpenChange={open => { if (!open && !saving.current) exit.dismiss(); }}
    description={project ? '调整后续计划，已保存的记录继续保留。' : undefined}
    footer={<>
      <Button variant="quiet" disabled={busy} onClick={exit.dismiss}>取消</Button>
      <Button variant="primary" form="checkin-project-form" type="submit" disabled={!!paused} loading={busy}>
        {matchesVerified ? '确认一致并关闭' : '保存项目'}
      </Button>
    </>}>
    <form id="checkin-project-form" className="checkin-form" {...(busy ? { inert: '' } : {})} onSubmit={event => void save(event)}>
      {exit.dialog}
      {paused && <ProjectReadNotice paused={paused} />}
      {error && !nameError && <div ref={failure} tabIndex={-1}><InlineNotice tone="danger" title={error} /></div>}
      {pending && <div role="status">请先核对上次提交，再保存。
        <Button type="button" variant="quiet" disabled={busy} onClick={() => void compare()}>核对项目</Button>
      </div>}
      {result && <p role="status">{result}{matchesVerified === false && ' 另有修改尚未保存。'}</p>}
      {!project && <FormField id="checkin-template" label="模板"><Select id="checkin-template" label="模板" value={template}
        options={[{ value: 'custom', label: '自定义' }, ...CHECKIN_TEMPLATES.map((item, index) => ({ value: String(index), label: item.name }))]}
        onValueChange={value => {
          if (value === null) return;
          const next = value === 'custom' ? CHECKIN_DEFAULT : { ...CHECKIN_DEFAULT, ...CHECKIN_TEMPLATES[Number(value)] };
          setDraft(next); setOptionText(''); setTemplate(value); setOptionError('');
          if (nameError && draft.name !== next.name) setError('');
        }} /></FormField>}
      <FormField id="checkin-project-name" label="项目名称" required error={nameError}>
        <Input id="checkin-project-name" required maxLength={80} value={draft.name}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? 'checkin-project-name-description' : undefined}
          onChange={e => { change('name', e.target.value); if (nameError) setError(''); }} />
      </FormField>
      <div className="checkin-pair">
        <FormField id="checkin-project-category" label="分类"><Input id="checkin-project-category" maxLength={40} value={draft.category} onChange={e => change('category', e.target.value)} /></FormField>
        <FormField id="checkin-project-icon" label="图标"><Select id="checkin-project-icon" label="图标" value={draft.icon}
          options={iconOptions} onValueChange={value => { if (value) change('icon', value as CheckinConfig['icon']); }} /></FormField>
      </div>
      <FormField id="checkin-project-description" label="说明"><Textarea id="checkin-project-description" rows={2} maxLength={300} value={draft.description} onChange={e => change('description', e.target.value)} /></FormField>
      <div className="checkin-form-group checkin-repeat" role="group" aria-label="重复星期">
        <strong>重复星期</strong>
        <div className="checkin-presets" role="group" aria-label="常用组合">
          {Object.entries({每天:[0,1,2,3,4,5,6], 工作日:[1,2,3,4,5], 周末:[0,6]}).map(([name, days]) =>
            <Button key={name} size="small" variant="quiet" onClick={() => change('weekdays', days)}
              aria-pressed={days.length===draft.weekdays.length && days.every(day => draft.weekdays.includes(day))}>{name}</Button>)}
        </div>
        <div className="checkin-weekdays">{weekdays.map((name, day) => <Button key={name} size="small" variant="quiet" aria-label={'星期' + name}
          aria-pressed={draft.weekdays.includes(day)} onClick={() => change('weekdays', draft.weekdays.includes(day) ? draft.weekdays.filter(i => i !== day) : [...draft.weekdays, day])}>{name}</Button>)}</div>
      </div>
      <div className="checkin-form-group" role="group" aria-label="打卡时段">
        <div className="checkin-slot-heading">
          <strong>打卡时段</strong>
          <Popover title="打卡时间范围" trigger={<IconButton label="打卡时间范围" variant="quiet"><Info size={16} /></IconButton>}>
            每个计划时间前后各 12 小时内可打卡，超时自动过期。
          </Popover>
          <Button variant="quiet" tone="brand" size="small" disabled={draft.times.length >= 8}
          onClick={() => change('times', [...draft.times, ['08:00','12:00','18:00','22:00','09:00','13:00','19:00','23:00'].find(time => !draft.times.includes(time)) ?? '10:00'])}><Plus size={15} aria-hidden="true" />添加时段</Button>
        </div>
        {draft.times.map((time, index) => <div className="checkin-time-row" key={index}>
          <TimePicker label={'计划时间 ' + (index + 1)} value={time} onChange={next => change('times', draft.times.map((current, i) => i === index ? next : current))} />
          {draft.times.length > 1 && <Button variant="quiet" aria-label={'移除时段 ' + (index + 1)}
            onClick={() => change('times', draft.times.filter((_, i) => i !== index))}>移除</Button>}
        </div>)}
      </div>
      <div className="checkin-form-group" role="group" aria-label="记录字段">
        <strong>记录字段</strong>
        {CHECKIN_FIELDS.map(field => <div className="checkin-field-row" key={field}>
          <label><Checkbox label={fieldNames[field]} checked={draft.fields.includes(field)} onCheckedChange={checked => toggleField(field, checked)} />{fieldNames[field]}</label>
          {field !== 'done' && draft.fields.includes(field) && <label><Checkbox label={fieldNames[field] + '必填'} checked={draft.required.includes(field)}
            onCheckedChange={checked => change('required', checked ? [...draft.required, field] : draft.required.filter(item => item !== field))} />必填</label>}
        </div>)}
      </div>
      {draft.fields.includes('number') && <FormField id="checkin-unit" label="单位"><Input id="checkin-unit" maxLength={20} value={draft.unit} placeholder="例如 kg" onChange={e => change('unit', e.target.value)} /></FormField>}
      {draft.fields.includes('choice') && <>
        <div className="checkin-options">{draft.options.map(option => <Button key={option} variant="quiet" size="small"
          aria-label={'移除选项：' + option} disabled={busy} onClick={event => removeOption(option, event.currentTarget)}>{option} ×</Button>)}</div>
        <FormField id="checkin-options" label="常用选项" hint="按回车添加，也可以一次粘贴多行。" error={optionError}>
          <CheckinTagInput id="checkin-options" value={optionText} invalid={!!optionError}
            onChange={text => { setOptionText(text); setOptionError(''); }} onAdd={addOptions} disabled={busy} />
        </FormField>
        <label className="checkin-checkbox"><Checkbox label="允许多选" checked={draft.multi} onCheckedChange={value => change('multi', value)} />允许多选</label></>}
    </form>
  </Sheet>;
}
