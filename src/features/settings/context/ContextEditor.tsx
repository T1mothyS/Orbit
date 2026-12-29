import { useEffect,useId,useState } from 'react';
import { useLocation } from 'react-router-dom';
import { resolveSetting } from '../../../utils/module-settings';
import { compareContext } from '../state';
import type { CloudContextEnvelope } from '../../../services/daily-report-context';
import { ProfileChoice } from './ProfileChoice';
import { useTouchPicker } from '../../../ui/PickerOverlay';
import { Circle, CircleCheck, Check, Pencil, Plus, Trash2 } from 'lucide-react';
import {  Button, Dialog, IconButton, Input, Sheet, StepSlider, Switch, Textarea, SettingRow, Section  } from '../../../ui';
import {
CONTEXT_GROUPS,THESIS_FIELDS,contextAt,contextFieldErrors,contextInputWarnings,contextStockPaths,
createContextThesis,isContextObject,resolveContextThesis,
type ContextField,type ContextObject,type ContextPath
} from '../../../utils/daily-report-context';
import { SettingsDetail } from '../SettingsDetail';
import { useSettingsConfirm } from '../SettingsConfirm';
import { useContextState } from '../SettingsState';

// Stay under the mounted settings workspace. Legacy app entry routes
// represent a new visit and would replace both the drafts and return path.
function relatedSetting(id: string) {
  const target = resolveSetting(id);
  return target.kind === 'known' ? target.path + '?settings=' + encodeURIComponent(id) : '/settings';
}

export function ContextEditor({mode = 'report'}: {mode?: 'profile' | 'report'}) {
 const {state} = useLocation();
 const {owner, saved, draft, busy, error, conflict, notice} = useContextState();
 const loading = busy && !saved, saving = busy && !!saved, dirty = owner.dirty(mode);
 const compactStatus = !dirty && !saving;
 const [openGroups,setOpenGroups] = useState<Record<string,boolean>>({});
 useEffect(() => { void owner.ensure(); },[owner]);
 const fieldsErrors=contextFieldErrors(owner.validationContext(mode)), warnings=contextInputWarnings(draft);
 const background=contextAt(draft,['profile','background','career_context']);
 const profileSummary=typeof background==='string' && background.trim() ? background.trim().slice(0,80) : '尚未填写背景';
 const change=owner.change;
 const setDraft=(update: (current: ContextObject)=>ContextObject)=>owner.update(update);
 const [latest, setLatest] = useState<CloudContextEnvelope>();
 const [choices, setChoices] = useState<Record<string, string>>({});
 const reload = async () => {
   if (!saved) return owner.reload();
   const next = await owner.readLatest();
   if (!next) return;
   const { differences } = compareContext(saved.context, draft, next.context);
   setChoices(Object.fromEntries(differences.filter(item => !item.both).map(item => [JSON.stringify(item.path), 'local'])));
   setLatest(next);
 };
 const differences = latest && saved ? compareContext(saved.context, draft, latest.context).differences : [];
 const save=()=>owner.save(mode);
  const stocks = contextStockPaths(draft);
  const frameworks: { path: ContextPath; value: ContextObject; target?: ContextPath }[] = [];
  if (isContextObject(draft.theses)) for (const [key, value] of Object.entries(draft.theses)) {
    if (isContextObject(value)) frameworks.push({ path: ['theses', key], value });
  }
  for (const targetPath of stocks) {
    const target = contextAt(draft, targetPath);
    if (!isContextObject(target)) continue;
    const resolved = resolveContextThesis(draft, target);
    if (resolved?.path[0] === 'thesis') frameworks.push({ path: [...targetPath, 'thesis'], value: resolved.value, target: targetPath });
    else if (resolved) {
      const framework = frameworks.find(item => item.path[1] === resolved.path[1]);
      if (framework && !framework.target) framework.target = targetPath;
    }
  }
  const focusFramework = (path: ContextPath) => {
    setOpenGroups(current => ({ ...current, theses: true }));
    // Open the group before moving focus; no content or paths are written to the URL.
    requestAnimationFrame(() => document.getElementById(fieldId(path))?.focus());
  };
  const targetActions = (path: ContextPath, value: ContextObject) => {
    const resolved = resolveContextThesis(draft, value);
    return <div className="context-target-actions">
      {resolved ? <Button type="button"  onClick={() => focusFramework(resolved.path[0] === 'thesis' ? [...path, 'thesis'] : resolved.path)}>编辑研究框架</Button>
        : <><span>尚无有效研究框架</span><Button type="button"  onClick={() => {
          setDraft(current => createContextThesis(current, path)); setOpenGroups(current => ({ ...current, theses: true }));
        }}>建立研究框架</Button></>}
    </div>;
  };
  return <div className="context-page" id={mode==='profile'?'library-personal-preferences':'setting-daily-report-17lgo36'} tabIndex={-1} aria-busy={loading}>
    <div className="context-shell">
      {(!compactStatus || loading) && <div className="context-savebar" data-compact={compactStatus || undefined}>
        <div><span role="status">{saving ? '正在保存…' : loading ? '正在读取资料…' : saved ? dirty ? '有未保存修改' : saved.version ? '已保存' : '尚未填写' : '资料读取失败'}</span>
          {saved?.updatedAt && <time className="context-help context-last-saved" dateTime={saved.updatedAt} title="最近保存时间">{new Date(saved.updatedAt).toLocaleString('zh-CN')}</time>}
          {!compactStatus && <p className="context-help">{mode === 'profile' ? '资料用于个性化日报，填写的时区不会改动日程时间。' : '保存偏好后，下次生成日报时生效。'}</p>}</div>
        {!compactStatus && <div className="context-buttons"><Button type="button" variant="quiet" disabled={loading || saving || !saved || !dirty} onClick={() => { owner.reset(mode); }}>取消</Button>
          <Button type="button" variant="primary" disabled={loading || saving || !dirty || conflict || !!fieldsErrors.length} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</Button></div>}
      </div>}
      {error && <div className="context-notice error" role="alert"><p>{error}</p><Button type="button" disabled={saving || loading}  onClick={conflict || !saved ? reload : save}>{conflict ? '核对新版' : saved ? '重试保存' : '重试读取'}</Button></div>}
      {latest && <Dialog open title="核对新版" onOpenChange={() => setLatest(undefined)}
        footer={<><Button variant="quiet" onClick={() => setLatest(undefined)}>取消</Button>
          <Button variant="primary" disabled={differences.some(d => !choices[JSON.stringify(d.path)])} onClick={() => {
            owner.reconcile(latest, new Set(Object.keys(choices).filter(key => choices[key] === 'remote')));
            setLatest(undefined);
          }}>更新草稿</Button></>}>
        {!differences.length && <p>你的修改与新版一致。</p>}
        {differences.map(({path, local, remote}) => {
          let fields: readonly ContextField[] = CONTEXT_GROUPS;
          const labels = path.map(part => {
            const match = fields.find(field => field.key === part);
            fields = match?.fields || [];
            return match?.label || part;
          });
          const key = JSON.stringify(path);
          return <fieldset key={key} className="context-compare"><legend>{labels.join(' · ')}</legend>
            {(['local','remote'] as const).map(side => {
              const value = side === 'local' ? local : remote;
              return <Button key={side} variant="quiet" tone={choices[key] === side ? "brand" : "neutral"} aria-pressed={choices[key] === side}
                onClick={() => setChoices(previous => ({ ...previous, [key]: side }))}>
                {choices[key] === side ? <CircleCheck size={18} aria-hidden /> : <Circle size={18} aria-hidden />}
                <span><strong>{side === 'local' ? '我的草稿' : '最新版本'}</strong>
                {value == null || value === '' ? '未填写' : typeof value === 'string' ? value : JSON.stringify(value)}</span></Button>;
            })}
          </fieldset>;
        })}
      </Dialog>}
      {notice && <p role="status" className="context-notice">{notice}</p>}
      {saved && !loading && <>
        {!!fieldsErrors.length && <div className="context-notice error" role="alert">{fieldsErrors.map((message, i) => <p key={i}>{message}</p>)}</div>}
        <fieldset className="context-form" disabled={saving}>
          {mode === 'profile' ? <ObjectFields fields={CONTEXT_GROUPS[0].fields || []} path={['profile']} context={draft} onChange={change} />
          : <>
          <Section layout="grouped" title="阅读内容">
            <ObjectFields fields={CONTEXT_GROUPS[1].fields || []} path={['preferences']} context={draft} onChange={change} />
          </Section>
          <Section layout="grouped" title="关注与研究">
          {CONTEXT_GROUPS.slice(2).map(group => <SettingsDetail key={group.key} label={group.label}
            value={group.key === 'watchlist' && warnings.length ? `${warnings.length} 项待核对` : summary(draft[group.key])}>
            {group.key === 'watchlist' && <div className="context-warnings">
              <strong>关注名单检查</strong>
              {warnings.length ? warnings.map((message, i) => <p key={i}>{message}</p>) : <p>关注名单和研究框架已填写完整。</p>}
            </div>}
            {group.key === 'watchlist' && Array.isArray(draft.watchlist)
              ? <ContextFieldView field={{ key: 'watchlist', label: '股票', kind: 'objects', fields: CONTEXT_GROUPS[3].fields![1].fields }} path={['watchlist']} context={draft} onChange={change} targetActions={targetActions} />
              : <ObjectFields fields={group.fields || []} path={[group.key]} context={draft} onChange={change} targetActions={targetActions} />}
          </SettingsDetail>)}
          <SettingsDetail label="研究框架" value={frameworks.length ? `${frameworks.length} 项` : '未设置'}
            expanded={!!openGroups.theses} onExpandedChange={theses => setOpenGroups({theses})}>
            <p className="context-help">为关注对象补充日报使用的研究框架。</p>
            {frameworks.length ? frameworks.map(({ path, value, target }, i) => <section className="context-item" tabIndex={-1} id={fieldId(path)} key={JSON.stringify(path)} aria-label={`研究框架第${i + 1}项`}>
              <h3>{typeof value.name === 'string' && value.name || typeof value.symbol === 'string' && value.symbol || `研究框架 ${i + 1}`}</h3>
              {!target && <p className="context-help">当前没有有效关联的关注对象，内容仍保留。</p>}
              <ObjectFields fields={THESIS_FIELDS} path={path} context={draft} onChange={(fieldPath, value) => {
                const key = fieldPath[fieldPath.length - 1];
                if (target && ['name', 'symbol'].includes(String(key)) && fieldPath.length === path.length + 1) change([...target, key], value);
                else change(fieldPath, value);
              }} />
            </section>) : <p className="context-help">还没有研究框架，可在关注对象下建立。</p>}
          </SettingsDetail>
          </Section></>}
        </fieldset>
        <nav aria-label="相关设置"><Section layout="grouped" title="相关设置">
          {mode === 'report' && <SettingRow label="编辑个人资料" value={profileSummary} to="/settings/account/profile" state={state} />}
          <SettingRow label="知识库导出" to={relatedSetting('library-full-export')} state={state} />
          <SettingRow label="知识库发布设置" to={relatedSetting('setting-library-16152wn')} state={state} />
          {mode === 'profile' && <SettingRow label="日报接收设置" to={relatedSetting('setting-daily-report-16vp9eg')} state={state} />}
        </Section></nav>
      </>}
    </div>
  </div>;
}

function summary(value: unknown): string {
  if (Array.isArray(value)) return value.length ? `${value.length} 项` : '未设置';
  if (isContextObject(value)) return Object.values(value).some(v => summary(v) !== '未设置') ? '已设置' : '未设置';
  return typeof value === 'number' || typeof value === 'string' && value.trim() ? String(value) : '未设置';
}

const hiddenFields = new Set(['version', 'updated_at', 'id', 'thesis_file', 'thesis']);
const extraLabels: Record<string, string> = { rationale: '研究理由', signal: '观察信号', positive_signals: '支持信号', risks: '风险', disconfirming_evidence: '反证', questions: '核查问题', focus: '关注角度' };
const fieldId = (path: ContextPath) => 'context-' + path.map(String).map(encodeURIComponent).join('-');
interface FieldProps {
  context: ContextObject;
  path: ContextPath;
  onChange: (path: ContextPath, value: unknown) => void;
  targetActions?: (path: ContextPath, value: ContextObject) => React.ReactNode;
}
const readingPresets = [5, 10, 15, 20, 30];
function ReadingDuration({value, onPick, children}: {
  value: unknown; onPick: (minutes: number) => void; children: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const custom = editing || typeof value !== 'number' || !readingPresets.includes(value);
  return <div role="group" aria-label="阅读时长选项">
    {readingPresets.map(minutes => {
      const selected = !custom && value === minutes;
      return <SettingRow key={minutes} label={minutes + ' 分钟'} aria-pressed={selected}
        chevron={false} trailingIcon={selected ? <Check size={18}/> : undefined}
        onPress={() => { setEditing(false); onPick(minutes); }}/>;
    })}
    <SettingRow label="自定义时长" aria-pressed={custom} chevron={false}
      trailingIcon={custom ? <Check size={18}/> : undefined} onPress={() => setEditing(true)}/>
    {custom && children}
  </div>;
}

function ObjectFields({ fields, context, path, onChange, targetActions }: FieldProps & { fields: ContextField[] }) {
  const value = contextAt(context, path);
  if (value !== undefined && value !== null && !isContextObject(value)) return <p className="context-help" role="alert">这一组资料格式不兼容，原内容已保留，请先核对资料。</p>;
  const known = new Set(fields.map(field => field.key));
  const extra = isContextObject(value) ? Object.entries(value).filter(([key]) => !known.has(key) && !hiddenFields.has(key)).map(([key, item]): ContextField => ({
    key, label: extraLabels[key] || key, kind: isContextObject(item) ? 'object' : Array.isArray(item) ? item.length && item.every(isContextObject) ? 'objects' : 'texts' : typeof item === 'number' ? 'number' : typeof item === 'boolean' ? 'boolean' : 'text', fields: [],
  })) : [];
  const all = [...fields, ...extra];
  const editor = (field: ContextField, nested = false) => <ContextFieldView nested={nested} key={field.key} field={field} context={context} path={[...path, field.key]} onChange={onChange} targetActions={targetActions} />;
  const row = (field: ContextField) => {
    const current = contextAt(context, [...path, field.key]);
    if (path[0] === 'profile' && path[1] === 'identity' && ['language','timezone'].includes(field.key)
      && (current == null || typeof current === 'string')) {
      return <ProfileChoice key={field.key} name={field.label} zone={field.key === 'timezone'}
        value={typeof current === 'string' ? current : ''} onChange={next => onChange([...path, field.key], next)}/>;
    }
    const duration = field.key === 'target_reading_time_minutes';
    return <SettingsDetail key={field.key} label={duration ? '阅读时长' : field.label}
      value={duration && typeof current === 'number' ? `${current} 分钟` : summary(current)}>
      {duration ? <ReadingDuration value={current} onPick={minutes => onChange([...path, field.key], minutes)}>
        {editor(field)}
      </ReadingDuration> : field.kind === 'object'
        ? <ObjectFields fields={field.fields || []} context={context} path={[...path, field.key]} onChange={onChange} targetActions={targetActions} />
        : editor(field, true)}
    </SettingsDetail>;
  };
  if (path.length === 1 && path[0] === 'preferences') {
    const duration = all.find(field => field.key === 'target_reading_time_minutes');
    const rules = all.filter(field => field !== duration);
    return <>
      {duration && row(duration)}
      <SettingsDetail label="内容与来源要求" description="偏好内容、避免内容和证据要求"
        value={rules.some(field => summary(contextAt(context, [...path, field.key])) !== '未设置') ? '已设置' : '未设置'}>
        <div className="context-fields">{rules.map(field => editor(field))}</div>
      </SettingsDetail>
    </>;
  }
  if (path.length === 1 && path[0] === 'profile') {
    const group = (field: ContextField, title: string) => <Section key={field.key} title={title} layout="grouped">
      <ObjectFields context={context} path={[...path, field.key]} fields={field.fields || []} onChange={onChange} />
    </Section>;
    return <>
      {group(fields[0], '基本信息')}
      <Section title="背景" layout="grouped">{all.filter(f => !['identity','information_preferences'].includes(f.key)).map(row)}</Section>
      {group(fields[4], '回答偏好')}
    </>;
  }
  if (path.length === 2 && path[0] === 'profile' && ['identity','information_preferences'].includes(String(path[1]))) return <>{all.map(row)}</>;
  return <div className="context-fields">{all.map(field => editor(field))}</div>;
}
function EditorPanel(props: React.ComponentProps<typeof Dialog>) {
  return useTouchPicker() ? <Sheet {...props} position="bottom"/> : <Dialog {...props}/>;
}

function TextItem({label, value, update, multiline}: {multiline?: boolean; label:string; value:string; update:(next:string) => void}) {
  const [draft, setDraft] = useState<string>();
  return <>
    <span className="settings-item-value" aria-label={label}>{value || '未填写'}</span>
    <IconButton variant="quiet" label={'编辑' + label} onClick={() => setDraft(value)}><Pencil size={16}/></IconButton>
    {draft !== undefined && <EditorPanel open title={'编辑' + label} onOpenChange={open => { if (!open) setDraft(undefined); }}
      footer={<div className="settings-actions">
        <Button variant="quiet" onClick={() => setDraft(undefined)}>取消</Button>
        <Button variant="primary" onClick={() => { update(draft); setDraft(undefined); }}>保存到草稿</Button>
      </div>}>
      <Textarea aria-label={label} rows={3} autoGrow={!multiline} className={multiline ? 'settings-background-editor' : undefined} value={draft} onChange={event => setDraft(event.target.value)}/>
    </EditorPanel>}
  </>;
}

function ContextFieldView({ field, context, path, onChange, targetActions, nested }: FieldProps & { field: ContextField; nested?: boolean }) {
  const id = useId(), value = contextAt(context, path);
  const confirm = useSettingsConfirm();
  const [adding, setAdding] = useState<string>();
  if (field.kind === 'object') return <section className="context-subgroup"><h3>{field.label}</h3><ObjectFields fields={field.fields || []} context={context} path={path} onChange={onChange} targetActions={targetActions} /></section>;
  if (field.kind === 'texts' || field.kind === 'objects') {
    if (value !== undefined && value !== null && !Array.isArray(value)) return <p role="alert" className="context-help">{field.label}列表格式不兼容，原内容已保留。</p>;
    const items = Array.isArray(value) ? value : [];
    const remove = (index: number) => <IconButton variant="quiet" className="settings-remove"
      label={`移除${field.label}第${index + 1}项`} onClick={async () => {
        if (await confirm(`移除${field.label}第${index + 1}项？保存页面后生效。`)) {
          onChange(path, items.filter((_, i) => i !== index));
        }
      }}><Trash2 size={17}/></IconButton>;
    const add = <Button type="button" variant="quiet" tone="brand" leadingIcon={<Plus size={16}/>}
      aria-label={'添加' + field.label} disabled={items.length >= 200} onClick={() => {
        if (field.kind === 'texts') { setAdding(''); return; }
        const target = field.label === '股票' || field.label === '公司';
        onChange(path, [...items, target ? {name: '', symbol: '', priority: 'medium', sectors: []} : {}]);
      }}>{nested ? '添加' + field.label : '添加'}</Button>;
    return <section className="context-list" aria-label={field.label}>
      {!nested && <div className="context-item-head"><h3>{field.label}</h3>{add}</div>}
      {adding !== undefined && <EditorPanel open title={'添加' + field.label} onOpenChange={open => {if (!open) setAdding(undefined);}}
        footer={<div className="settings-actions">
          <Button variant="quiet" onClick={() => setAdding(undefined)}>取消</Button>
          <Button variant="primary" disabled={!adding.trim()} onClick={() => {
            onChange(path, [...items, adding]); setAdding(undefined);
          }}>保存到草稿</Button>
        </div>}>
        <Textarea aria-label={field.label + '第' + (items.length + 1) + '项'} rows={3} autoGrow
          value={adding} onChange={e => setAdding(e.target.value)}/>
      </EditorPanel>}
      {items.map((item, index) => <div className={field.kind === 'objects' ? 'context-item' : 'context-text-item'} key={index}>
        {field.kind === 'objects' ? <><div className="context-item-head"><h4>{field.label} {index + 1}</h4>{remove(index)}</div>
          {isContextObject(item) ? <><ObjectFields fields={field.fields || []} context={context} path={[...path, index]} onChange={onChange} />
            {targetActions && contextStockPaths(context).some(p => JSON.stringify(p) === JSON.stringify([...path, index])) && targetActions([...path, index], item)}</> : <p role="alert">这一项格式不兼容，原内容已保留；可明确移除这一项。</p>}</>
          : <>{typeof item === 'string'
            ? <TextItem label={`${field.label}第${index + 1}项`} value={item} update={next => onChange([...path, index], next)}/>
            : <p role="alert">这一项格式不兼容，原内容已保留。</p>}
            {remove(index)}</>}
      </div>)}
      {nested && add}
    </section>;
  }
  const incompatible = value !== undefined && value !== null && typeof value !== (field.kind === 'number' ? 'number' : field.kind === 'boolean' ? 'boolean' : 'string');
  if (!incompatible && field.kind === 'text') {
    return <div className="settings-short-text" data-multiline={field.key === 'career_context' || undefined}><span>{field.label}</span>
      <TextItem multiline={field.key === 'career_context'} label={field.label} value={typeof value === 'string' ? value : ''} update={next => onChange(path, next)}/>
    </div>;
  }
  if (!incompatible && field.kind === 'boolean') {
    return <div className="context-item-head"><label htmlFor={id}>{field.label}</label>
      <Switch id={id} label={field.label} checked={value === true} onCheckedChange={next => onChange(path, next)}/>
    </div>;
  }
  if (!incompatible && field.kind === 'select') {
    const current = typeof value === 'string' ? value : '';
    const options = (field.options || []).map(([value, label]) => ({value, label}));
    if (field.key === 'priority') options.reverse();
    if (current && !options.some(option => option.value === current)) options.unshift({value:current, label:current});
    return <StepSlider label={field.label} value={current}
      options={[{value:'', label:'未设置'}, ...options]} onChange={next => onChange(path, next)}/>;
  }
  return <div className="context-field"><label htmlFor={id}>{field.label}</label>
    {incompatible ? <p role="alert">格式不兼容，原内容已保留。</p> : field.kind === 'number' ? <Input id={id} type="number" min={1} step={1} value={typeof value === 'number' ? value : ''} onChange={event => onChange(path, event.target.value === '' ? undefined : Number(event.target.value))} />
      : path[0] === 'profile' && path[1] === 'identity' && ['language', 'timezone'].includes(String(path[2]))
        ? <Input id={id} value={typeof value === 'string' ? value : ''} onChange={event => onChange(path, event.target.value)} />
        : <Textarea id={id} compact autoGrow rows={1} value={typeof value === 'string' ? value : ''} onChange={event => onChange(path, event.target.value)} />}
  </div>;
}
