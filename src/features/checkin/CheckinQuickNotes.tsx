import { useRef, useState } from 'react';
import { usePageRequest } from '../../hooks/usePageRequest';
import { saveCheckinNote } from '../../services/checkin-notes';
import { useInlineDraft } from '../../hooks/useInlineDraft';
import { Check } from 'lucide-react';
import { Button, ConfirmDialog, IconButton, InlineNotice, Input, Select, useActionConfirmation } from '../../ui';
import { CHECKIN_NOTE_LIMIT, type CheckinDay, type CheckinProject, type CheckinRecord } from '../../utils/checkin';
import { checkinChanged, localCheckinTime, undoCheckin, type HeadersFactory } from './api';

export function CheckinQuickNotes({ authHeaders, day, projects, onLegacyRecord, allowCreate, paused }: {
  authHeaders: HeadersFactory;
  day: CheckinDay;
  projects: CheckinProject[];
  onLegacyRecord: (item: CheckinDay['adHoc'][number]) => void;
  allowCreate: boolean;
  paused: boolean;
}) {
  const request = usePageRequest();
  const createField = useRef<HTMLInputElement>(null);
  const editField = useRef<HTMLInputElement>(null);
  const [review, setReview] = useState<'create' | { id: string }>();
  const [draft, setDraft] = useState('');
  const [project, setProject] = useState('free');
  const [editing, setEditing] = useState<{ record: CheckinRecord; text: string }>();
  const [deleting, setDeleting] = useState<CheckinRecord>();
  const [latest, setLatest] = useState<CheckinRecord>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const missingProject = project !== 'free' && !projects.some(item => item.projectId === project);
  const confirmation = useActionConfirmation();
  const changed = !!editing && editing.text.trim() !== editing.record.note.trim();
  const reviewingEdit = !!review && review !== 'create' && review.id === editing?.record.id;
  useInlineDraft(!!draft.trim() || changed || reviewingEdit);
  const current = editing && day.adHoc.find(row => row.record.id === editing.record.id)?.record;
  const stale = !!editing && editing.record.version !== current?.version;
  function changeEditor(record?: CheckinRecord) {
    const change = () => {
      if (reviewingEdit) setReview(undefined);
      setEditing(record ? { record, text: record.note } : undefined);
    };
    const message = reviewingEdit
      ? '这条随手记的保存结果尚未确认。放弃修改会清除输入和核对提示，已经保存的内容仍会保留。'
      : '当前随手记中未保存的修改将丢失。';
    if (confirmation.discard(changed || reviewingEdit, change, message)) change();
  }

  function unconfirmed(target: 'create' | { id: string }) {
    setReview(target);
    return 'read' as const;
  }

  async function mutate(operation: () => Promise<void | 'read'>) {
    if (lock.current || paused) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const action = await operation();
      checkinChanged(action === 'read' ? 'read' : 'write');
    }
    catch (cause) { setError((cause as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }

  function editor(edit: NonNullable<typeof editing>) {
    return <form className="checkin-quick-edit" onSubmit={event => {
      event.preventDefault();
      if (review || stale || !edit.text.trim()) return;
      void mutate(async () => {
        setLatest(undefined);
        const record = await saveCheckinNote(request, { original: edit.record }, edit.text);
        if (!record) return unconfirmed({ id: edit.record.id });
        setEditing(undefined);
      });
    }}>
      <Input ref={editField} aria-label="编辑随手记正文" autoFocus value={edit.text} maxLength={CHECKIN_NOTE_LIMIT}
        disabled={busy} onChange={event => setEditing({ ...edit, text: event.target.value })} />
      <Button variant="quiet" size="small" disabled={busy} onClick={() => changeEditor()}>取消</Button>
      <Button type="submit" size="small" disabled={paused || busy || !!review || stale || !edit.text.trim()}>保存</Button>
    </form>;
  }

  if (!allowCreate && !day.adHoc.length && !editing && !deleting) return null;
  return <section className="checkin-surface" aria-label="随手记">
    {confirmation.dialog}
    <header className="checkin-list-heading"><h2>随手记</h2></header>
    {error && <InlineNotice tone="danger" title={error} />}
    {allowCreate && <form className="checkin-quick-input" onSubmit={event => {
      event.preventDefault();
      if (review || !draft.trim() || missingProject) return;
      void mutate(async () => {
        setLatest(undefined);
        const record = await saveCheckinNote(request, {
          timezone: day.timezone, projectId: project === 'free' ? null : project,
        }, draft);
        if (!record || day.adHoc.some(item => item.record.id === record.id)) return unconfirmed('create');
        setLatest(record);
        setDraft('');
      });
    }}>
      <Input ref={createField} aria-label="随手记正文" placeholder="随手记一笔…" maxLength={CHECKIN_NOTE_LIMIT}
        value={draft} onChange={event => setDraft(event.target.value)} disabled={busy} />
      <Select label="关联项目" value={project} disabled={busy || paused}
        options={[{ value: 'free', label: '自由记' },
          ...(missingProject ? [{ value: project, label: '请选择项目', disabled: true }] : []), ...projects.map(item => ({ value: item.projectId, label: item.config.name }))]}
        onValueChange={value => setProject(value ?? 'free')} />
      <IconButton type="submit" variant="primary" label="保存随手记" disabled={paused || !!review || missingProject || !draft.trim() || busy}><Check size={18} aria-hidden="true" /></IconButton>
    </form>}
    {allowCreate && missingProject && !paused && <p role="status">原项目已不可选，请重新选择关联项目或自由记。</p>}
    {review && <div className="checkin-feedback checkin-receipt" role="status">
      <span>随手记保存结果待核对。已保留输入，请先查看{review === 'create' ? '当天列表' : '原记录'}，避免重复保存。</span>
      {reviewingEdit && current && !paused && <span>当前记录为「{current.note}」</span>}
      <Button size="small" variant="quiet" disabled={paused || busy} onClick={() => {
        setReview(undefined);
        const field = review === 'create' ? createField.current : editField.current;
        (field ?? createField.current ?? editField.current)?.focus();
      }}>我已核对</Button>
    </div>}
    {latest && <div className="checkin-feedback" role="status">已保存随手记
      <Button size="small" variant="quiet" disabled={paused || busy} onClick={() => void mutate(async () => {
        await undoCheckin(authHeaders, latest.id, latest.version);
        setLatest(undefined);
      })}>撤销</Button></div>}
    {stale && <p role="status">{current ? '原记录已变更。' : '原记录已不在当前日期。'}已保留输入，请先复制需要的文字，再取消编辑。</p>}
    {editing && !current && editor(editing)}
    {day.adHoc.length > 0 && <ul className="checkin-list">{day.adHoc.map(item => {
      const { record, config } = item;
      const quick = record.revisionId === null;
      const edit = editing?.record.id === record.id ? editing : undefined;
      return <li className="checkin-row" key={record.id}>
        {edit ? editor(edit) : <>
          <div className="checkin-row-copy">
            {quick ? <strong>{record.note}</strong> : <strong>{config.name}</strong>}
            <span>{[localCheckinTime(record.actualAt, day.timezone).split('T')[1], quick ? config.name : [
              record.numberValue === null ? '' : [record.numberValue, config.unit].filter(Boolean).join(' '),
              record.choices.join('、'), record.note, record.photoIds.length ? record.photoIds.length + ' 张图片' : '',
            ].filter(Boolean).join(' · ')].filter(Boolean).join(' · ')}</span>
          </div>
          <div className="checkin-actions">
            <Button size="small" variant="quiet" disabled={paused || busy} onClick={() => quick ? changeEditor(record) : onLegacyRecord(item)}>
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
