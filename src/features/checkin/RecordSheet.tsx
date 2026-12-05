import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Checkbox, DateTimePicker, FilePicker, FormField, InlineNotice, Input, Select, Sheet, Textarea } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import { CHECKIN_OUTCOME_LABELS, type CheckinOutcome, type CheckinValues } from '../../utils/checkin';
import { checkinChanged, checkinRequest, localCheckinTime, updateCheckinRecord, type RecordTarget } from './api';
import './checkin.css';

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

export function RecordSheet({ target, onClose }: { target: RecordTarget; onClose: () => void }) {
  const { authHeaders } = useAuth();
  const { config, record } = target;
  const [outcome, setOutcome] = useState<CheckinOutcome>(record?.outcome ?? 'completed');
  const [number, setNumber] = useState(record?.numberValue?.toString() ?? '');
  const [choices, setChoices] = useState(record?.choices ?? []);
  const [note, setNote] = useState(record?.note ?? '');
  const [photos, setPhotos] = useState(record?.photoIds ?? []);
  const [actualAt, setActualAt] = useState(() => record ? localCheckinTime(record.actualAt, target.timezone)
    : target.day < target.today && target.instance?.state !== 'open'
      ? target.instance ? localCheckinTime(target.instance.startsAt, target.timezone) : target.day + 'T12:00' : '');
  const [showTime, setShowTime] = useState(() => !!actualAt);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const inProgress = useRef(false);
  const uploaded = useRef(new Set<string>());
  function discard() {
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
    if (inProgress.current) return;
    inProgress.current = true;
    setBusy(true);
    setError('');
    try {
      const values: CheckinValues = { outcome, numberValue: number === '' ? null : Number(number), choices, note, photoIds: photos };
      const unchanged = record && actualAt === localCheckinTime(record.actualAt, target.timezone);
      await updateCheckinRecord(authHeaders, target, values, unchanged ? undefined : actualAt || undefined);
      for (const id of photos) uploaded.current.delete(id);
      checkinChanged();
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
  return <Sheet open title={record ? '编辑记录' : config.name} description={target.instance ? '计划打卡' : '随手记录'} busy={busy}
    onOpenChange={open => { if (!open && !inProgress.current) discard(); }}
    footer={<><Button variant="quiet" disabled={busy} onClick={discard}>取消</Button><Button type="submit" form="checkin-record-form" variant="primary" loading={busy}>保存记录</Button></>}>
    <form id="checkin-record-form" className="checkin-form" onSubmit={event => void save(event)}>
      {error && <InlineNotice tone="danger" title={error} />}
      <FormField id="checkin-outcome" label="结果">
        <Select id="checkin-outcome" label="结果" disabled={busy} value={outcome}
          options={Object.entries(CHECKIN_OUTCOME_LABELS).map(([value, label]) => ({ value, label }))}
          onValueChange={value => { if (value) setOutcome(value as CheckinOutcome); }} />
      </FormField>
      {config.fields.includes('number') && <FormField id="checkin-number" label={config.unit ? '数值 · ' + config.unit : '数值'} required={config.required.includes('number')}>
        <Input id="checkin-number" type="number" inputMode="decimal" step="any" disabled={busy} value={number} onChange={event => setNumber(event.target.value)} />
      </FormField>}
      {config.fields.includes('choice') && <div className="checkin-form-group" role="group" aria-label="记录选项">
        <strong>记录选项</strong>
        {config.multi ? <div className="checkin-options">{config.options.map(option => <label key={option}><Checkbox label={option} disabled={busy} checked={choices.includes(option)}
          onCheckedChange={checked => setChoices(items => checked ? [...items, option] : items.filter(item => item !== option))} />{option}</label>)}</div>
          : <Select label="记录选项" value={choices[0] ?? null} disabled={busy} options={config.options.map(option => ({ value: option, label: option }))}
            onValueChange={value => setChoices(value ? [value] : [])} />}
      </div>}
      {config.fields.includes('note') && <FormField id="checkin-note" label="备注" required={config.required.includes('note')}>
        <Textarea id="checkin-note" rows={3} disabled={busy} maxLength={4000} value={note} onChange={event => setNote(event.target.value)} />
      </FormField>}
      {config.fields.includes('photo') && <div className="checkin-form-group">
        <strong>图片</strong>
        {photos.length > 0 && <ul className="checkin-photos">{photos.map((id, index) => <li key={id}><PhotoPreview id={id} /><Button type="button" size="small" variant="quiet"
          disabled={busy} aria-label={'移除图片 ' + (index + 1)} onClick={() => setPhotos(current => current.filter(photo => photo !== id))}>移除</Button></li>)}</ul>}
        <div className="checkin-actions">
          <FilePicker label="选照片" accept="image/jpeg,image/png,image/webp" disabled={busy || photos.length >= 3} onFile={file => void addPhoto(file)} />
          <FilePicker label="拍照" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={busy || photos.length >= 3} onFile={file => void addPhoto(file)} />
        </div>
      </div>}
      {showTime ? <div className="checkin-form-group"><strong>实际发生时间</strong><DateTimePicker label="实际发生" value={actualAt} onChange={setActualAt} /></div>
        : <div><Button variant="quiet" size="small" disabled={busy} onClick={() => { setActualAt(localCheckinTime(new Date(), target.timezone)); setShowTime(true); }}>填写实际发生时间</Button></div>}
    </form>
  </Sheet>;
}
