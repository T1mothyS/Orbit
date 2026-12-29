import { useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Button, ConfirmDialog, IconButton, InlineNotice, Input, Select } from '../../ui';
import { CHECKIN_NOTE_LIMIT, type CheckinDay, type CheckinProject, type CheckinRecord } from '../../utils/checkin';
import { checkinChanged, checkinRequest, localCheckinTime, undoCheckin, type HeadersFactory } from './api';

export function CheckinQuickNotes({ authHeaders, day, projects, onLegacyRecord, allowCreate, paused }: {
  authHeaders: HeadersFactory;
  day: CheckinDay;
  projects: CheckinProject[];
  onLegacyRecord: (item: CheckinDay['adHoc'][number]) => void;
  allowCreate: boolean;
  paused: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [project, setProject] = useState('free');
  const [editing, setEditing] = useState<{ record: CheckinRecord; text: string }>();
  const [deleting, setDeleting] = useState<CheckinRecord>();
  const [latest, setLatest] = useState<CheckinRecord>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const currentProject = projects.some(item => item.projectId === project) ? project : 'free';

  async function mutate(operation: () => Promise<void>) {
    if (lock.current || paused) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await operation(); checkinChanged(); }
    catch (cause) { setError((cause as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }

  return <section className="checkin-surface" aria-label="随手记">
    <header className="checkin-list-heading"><h2>随手记</h2></header>
    {error && <InlineNotice tone="danger" title={error} />}
    {allowCreate && <form className="checkin-quick-input" onSubmit={event => {
      event.preventDefault();
      if (!draft.trim()) return;
      void mutate(async () => {
        const { record } = await checkinRequest<{ record: CheckinRecord }>(authHeaders, '/records', {
          method: 'POST', body: JSON.stringify({ quickNote: true, projectId: currentProject === 'free' ? null : currentProject, note: draft }),
        });
        setLatest(record);
        setDraft('');
      });
    }}>
      <Input aria-label="随手记正文" placeholder="随手记一笔…" maxLength={CHECKIN_NOTE_LIMIT}
        value={draft} onChange={event => setDraft(event.target.value)} disabled={busy} />
      <Select label="关联项目" value={currentProject} disabled={busy || paused}
        options={[{ value: 'free', label: '自由记' }, ...projects.map(item => ({ value: item.projectId, label: item.config.name }))]}
        onValueChange={value => setProject(value ?? 'free')} />
      <IconButton type="submit" variant="primary" label="保存随手记" disabled={paused || !draft.trim() || busy}><Check size={18} aria-hidden="true" /></IconButton>
    </form>}
    {latest && <div className="checkin-feedback" role="status">已保存随手记
      <Button size="small" variant="quiet" disabled={paused || busy} onClick={() => void mutate(async () => {
        await undoCheckin(authHeaders, latest.id, latest.version);
        setLatest(undefined);
      })}>撤销</Button></div>}
    {day.adHoc.length > 0 && <ul className="checkin-list">{day.adHoc.map(item => {
      const { record, config } = item;
      const quick = record.revisionId === null;
      const edit = editing?.record.id === record.id ? editing : undefined;
      return <li className="checkin-row" key={record.id}>
        {edit ? <form className="checkin-quick-edit" onSubmit={event => {
          event.preventDefault();
          if (!edit.text.trim()) return;
          void mutate(async () => {
            await checkinRequest(authHeaders, '/records/' + record.id, {
              method: 'PATCH', body: JSON.stringify({ version: edit.record.version, note: edit.text }),
            });
            setLatest(undefined);
            setEditing(undefined);
          });
        }}>
          <Input aria-label="编辑随手记正文" autoFocus value={edit.text} maxLength={CHECKIN_NOTE_LIMIT}
            disabled={busy} onChange={event => setEditing({ ...edit, text: event.target.value })} />
          <Button variant="quiet" size="small" disabled={busy} onClick={() => setEditing(undefined)}>取消</Button>
          <Button type="submit" size="small" disabled={paused || busy || !edit.text.trim()}>保存</Button>
        </form> : <>
          <div className="checkin-row-copy">
            {quick ? <strong>{record.note}</strong> : <strong>{config.name}</strong>}
            <span>{[localCheckinTime(record.actualAt, day.timezone).split('T')[1], quick ? config.name : [
              record.numberValue === null ? '' : [record.numberValue, config.unit].filter(Boolean).join(' '),
              record.choices.join('、'), record.note, record.photoIds.length ? record.photoIds.length + ' 张图片' : '',
            ].filter(Boolean).join(' · ')].filter(Boolean).join(' · ')}</span>
          </div>
          <div className="checkin-actions">
            <Button size="small" variant="quiet" disabled={paused || busy} onClick={() => quick ? setEditing({ record, text: record.note }) : onLegacyRecord(item)}>
              {quick || record.day >= day.oldest ? '编辑' : '查看'}
            </Button>
            {quick && <Button size="small" variant="quiet" disabled={paused || busy} onClick={() => setDeleting(record)}>删除</Button>}
          </div>
        </>}
      </li>;
    })}</ul>}
    <ConfirmDialog open={!!deleting} title="删除这条随手记？" confirmLabel="删除" busy={busy} confirmDisabled={paused}
      onOpenChange={open => { if (!open) setDeleting(undefined); }} onConfirm={() => {
        if (!deleting) return;
        void mutate(async () => {
          await undoCheckin(authHeaders, deleting.id, deleting.version);
          if (latest?.id === deleting.id) setLatest(undefined);
          setDeleting(undefined);
        });
      }}>{deleting?.note}
      {paused && <p role="status">请等打卡内容刷新成功后再操作。</p>}
    </ConfirmDialog>
  </section>;
}
