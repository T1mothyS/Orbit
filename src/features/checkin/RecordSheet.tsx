import { useInlineDraft } from '../../hooks/useInlineDraft';
import { usePlannedCheckin } from './usePlannedCheckin';
import { useCheckinExit } from './useCheckinExit';
import { Camera, ImagePlus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, Checkbox, DateTimePicker, FilePicker, FormField, InlineNotice, Input, SegmentedControl, Sheet, TagSelector, Textarea } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import { CHECKIN_OUTCOME_LABELS, type CheckinOutcome, type CheckinRecord, type CheckinValues } from '../../utils/checkin';
import { checkinChanged, checkinRequest, localCheckinTime, updateCheckinRecord, type RecordTarget } from './api';
import './checkin.css';

const outcomes = (Object.keys(CHECKIN_OUTCOME_LABELS) as CheckinOutcome[]).map(value => ({
  value, label: value === 'incomplete' ? '未完成·跳过' : CHECKIN_OUTCOME_LABELS[value],
}));

function PhotoPreview({ id }: { id: string }) {
  const { authHeaders } = useAuth();
  const [url, setUrl] = useState('');
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let preview = '';
    void fetch('/api/checkin/photos/' + id, { headers: authHeaders(), signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const bytes = await response.blob();
        if (controller.signal.aborted) return;
        preview = URL.createObjectURL(bytes);
        setUrl(preview);
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => { controller.abort(); if (preview) URL.revokeObjectURL(preview); };
  }, [authHeaders, id]);
  return url ? <img src={url} alt="打卡图片" /> : <span>{error ? '图片无法打开' : '读取图片…'}</span>;
}

export function RecordSheet({ target, onClose, onSaved, inline = false, paused: pending, deadline }: {
  target: RecordTarget;
  onClose: () => void;
  onSaved?: (record: CheckinRecord) => void;
  inline?: boolean;
  paused?: { message: string; retry?: () => void; retryLabel?: string };
  deadline?: number;
}) {
  const { authHeaders } = useAuth();
  const { config, record } = target;
  const planned = usePlannedCheckin('form');
  const slot = record ? undefined : target.instance;
  const verifying = slot && planned.blocked(slot);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (deadline === undefined) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline]);
  const paused = expired ? { message: '打卡时段已结束，填写的内容已保留。' } : pending;
  const id = useId();
  const [outcome, setOutcome] = useState<CheckinOutcome>(record?.outcome ?? 'completed');
  const [number, setNumber] = useState(record?.numberValue?.toString() ?? '');
  const [choices, setChoices] = useState(record?.choices ?? []);
  const [choiceText, setChoiceText] = useState('');
  const [rememberChoices, setRememberChoices] = useState(false);
  const [note, setNote] = useState(record?.note ?? '');
  const [photos, setPhotos] = useState(record?.photoIds ?? []);
  const [actualAt, setActualAt] = useState(() => record ? localCheckinTime(record.actualAt, target.timezone)
    : target.day < target.today && target.instance?.state !== 'open'
      ? target.instance ? localCheckinTime(target.instance.startsAt, target.timezone) : target.day + 'T12:00' : '');
  const [showTime, setShowTime] = useState(() => !!actualAt);
  const [timeValid, setTimeValid] = useState(true);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const exit = useCheckinExit('打卡记录', [outcome, number === '' ? null : Number(number), choices, choiceText.trim(),
    rememberChoices, note.trim(), photos, actualAt, timeValid], discard, busy);
  useInlineDraft(inline && (exit.changed || busy || !!verifying));
  useEffect(() => { setError(''); }, [outcome]);
  const failure = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!error || busy) return;
    if (/数值/.test(error)) document.getElementById(id + '-number')?.focus();
    else failure.current?.focus(); }, [error, busy, id]);
  const inProgress = useRef(false);
  const uploaded = useRef(new Set<string>());
  const skipped = outcome === 'incomplete';
  const requires = (field: typeof config.required[number]) => outcome === 'completed' && config.required.includes(field);
  const pendingChoice = choiceText.trim();
  const hasCustomChoice = choices.some(label => !config.options.includes(label))
    || (pendingChoice && !config.options.includes(pendingChoice));
  function discard() {
    // Keep the current sheet's receipt authoritative until the user leaves.
    if (verifying) checkinChanged('read');
    for (const id of uploaded.current) void checkinRequest(authHeaders, '/photos/' + id, { method: 'DELETE' }).catch(() => {});
    uploaded.current.clear();
    onClose();
  }
  async function addPhoto(file: File) {
    if (inProgress.current || photos.length >= 3) return;
    if (file.size > 5 * 1024 * 1024) { setError('请选 5 MB 以内的图片。'); return; }
    inProgress.current = true;
    setBusy(true);
    setError('');
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('无法读取图片'));
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.readAsDataURL(file);
      });
      const response = await checkinRequest<{ id: string }>(authHeaders, '/photos', { method: 'POST', body: JSON.stringify({ name: file.name, mime: file.type, base64 }) });
      uploaded.current.add(response.id);
      setPhotos(current => [...current, response.id]);
    } catch (cause) { setError((cause as Error).message); }
    finally { inProgress.current = false; setBusy(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    // Background tabs and wall-clock changes can put the timer behind the user.
    if (deadline !== undefined && Date.now() >= deadline) { setExpired(true); return; }
    if (inProgress.current || !timeValid || paused || verifying) return;
    if (requires('number') && !number) {
      setError('请填写数值。');
      document.getElementById(id + '-number')?.focus();
      return;
    }
    inProgress.current = true;
    setBusy(true);
    setError('');
    try {
      const selected = !pendingChoice ? choices : config.multi ? [...new Set([...choices, pendingChoice])] : [pendingChoice];
      if (selected.some(label => label.length > 60)) throw new Error('每个选项最多 60 字');
      if (selected.length > 24) throw new Error('本次记录最多选择 24 项');
      const values: CheckinValues = { outcome, numberValue: number === '' ? null : Number(number), choices: selected,
        note: skipped || config.fields.includes('note') ? note : '', photoIds: photos };
      const unchanged = record && actualAt === localCheckinTime(record.actualAt, target.timezone);
      const time = unchanged ? undefined : actualAt || undefined;
      const remember = rememberChoices && selected.some(label => !config.options.includes(label));
      const saved = slot
        ? await planned.submit(slot, target.timezone, values, time, remember)
        : (await updateCheckinRecord(authHeaders, target, values, time, remember)).record;
      if (!saved) return;
      for (const id of photos) uploaded.current.delete(id);
      checkinChanged();
      onSaved?.(saved);
      discard();
    } catch (cause) { setError((cause as Error).message); }
    finally { inProgress.current = false; setBusy(false); }
  }
  if (target.readOnly && record) return <Sheet open title={config.name} description={CHECKIN_OUTCOME_LABELS[record.outcome]}
    onOpenChange={open => { if (!open) onClose(); }} footer={<Button variant="quiet" onClick={onClose}>关闭</Button>}>
    <div className="checkin-form">
      <span>实际发生于 {localCheckinTime(record.actualAt, target.timezone).replace('T', ' ')}</span>
      {record.numberValue !== null && <strong>{record.numberValue} {config.unit}</strong>}
      {record.choices.length > 0 && <span>{record.choices.join('、')}</span>}
      {record.note && <p>{record.note}</p>}
      {record.photoIds.length > 0 && <ul className="checkin-photos">{record.photoIds.map(id => <li key={id}><PhotoPreview id={id} /></li>)}</ul>}
    </div>
  </Sheet>;
  const form = <form id={id} className="checkin-form" onSubmit={event => void save(event)}>
      {exit.dialog}
      {planned.feedback}
      {paused && (!verifying || expired) && <div role="status">{paused.message}
        {paused.retry && <Button variant="quiet" size="small" type="button" onClick={paused.retry}>{paused.retryLabel ?? '重试首页'}</Button>}
      </div>}
      {error && <div ref={failure} tabIndex={-1}><InlineNotice tone="danger" title={error} /></div>}
      <div className="checkin-form-group">
        <strong>结果</strong>
        <SegmentedControl label="结果" options={outcomes} value={outcome} onChange={setOutcome} disabled={busy} />
        {skipped && <p className="oui-help">跳过时无需填写必填项，可以直接写备注并保存。</p>}
      </div>
      {config.fields.includes('number') && <FormField id={id + '-number'} label={config.unit ? '数值 · ' + config.unit : '数值'} required={requires('number')}>
        <Input id={id + '-number'} type="number" inputMode="decimal" step="any" disabled={busy} value={number} onChange={event => { setNumber(event.target.value); if (/数值/.test(error)) setError(''); }} />
      </FormField>}
      {config.fields.includes('choice') && <div className="checkin-form-group">
        <strong>记录选项{requires('choice') ? '（必填）' : ''}</strong>
        <TagSelector label="记录选项" presets={config.options} value={choices} onValueChange={setChoices}
          inputValue={choiceText} onInputValueChange={setChoiceText} multiple={config.multi} maxTags={24} maxLength={60} disabled={busy} />
        {hasCustomChoice && <label className="checkin-checkbox">
          <Checkbox label="顺便加入该项目常用选项" checked={rememberChoices} disabled={busy} onCheckedChange={setRememberChoices} />顺便加入该项目常用选项
        </label>}
      </div>}
      {(skipped || config.fields.includes('note')) && <FormField id={id + '-note'} label="备注" required={requires('note')}>
        <Textarea id={id + '-note'} rows={3} disabled={busy} maxLength={4000} value={note} onChange={event => setNote(event.target.value)} />
      </FormField>}
      {config.fields.includes('photo') && <div className="checkin-form-group">
        <strong>图片</strong>
        {photos.length > 0 && <ul className="checkin-photos">{photos.map((id, index) => <li key={id}><PhotoPreview id={id} /><Button type="button" size="small" variant="quiet"
          disabled={busy} aria-label={'移除图片 ' + (index + 1)} onClick={() => setPhotos(current => current.filter(photo => photo !== id))}>移除</Button></li>)}</ul>}
        <div className="checkin-actions">
          <FilePicker iconOnly icon={<ImagePlus size={20} aria-hidden="true" />} label="选照片" accept="image/jpeg,image/png,image/webp" disabled={busy || photos.length >= 3} onFile={file => void addPhoto(file)} />
          <FilePicker iconOnly icon={<Camera size={20} aria-hidden="true" />} label="拍照" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={busy || photos.length >= 3} onFile={file => void addPhoto(file)} />
        </div>
      </div>}
      {showTime ? <div className="checkin-form-group"><strong>实际发生时间</strong><DateTimePicker today={target.today} label="实际发生" value={actualAt}
        onChange={setActualAt} commitOnly onValidityChange={setTimeValid} disabled={busy} /></div>
        : <div><Button variant="quiet" size="small" disabled={busy} onClick={() => { setActualAt(localCheckinTime(new Date(), target.timezone)); setShowTime(true); }}>填写实际发生时间</Button></div>}
      {inline && <div className="checkin-actions">
        <Button variant="quiet" disabled={busy} onClick={exit.dismiss}>取消</Button><Button type="submit" variant="primary" disabled={!timeValid || !!paused || verifying} loading={busy}>保存记录</Button>
      </div>}
    </form>;
  if (inline) return form;
  return <Sheet open title={record ? '编辑记录' : config.name} description={target.instance ? '计划打卡' : '随手记录'} busy={busy} canClose={exit.canClose}
    onOpenChange={open => { if (!open && !inProgress.current) exit.dismiss(); }}
    footer={<><Button variant="quiet" disabled={busy} onClick={exit.dismiss}>取消</Button><Button type="submit" form={id} variant="primary" disabled={!timeValid || !!paused || verifying} loading={busy}>保存记录</Button></>}>
    {form}
  </Sheet>;
}
