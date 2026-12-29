import { Edit3, Paperclip, Trash2, Undo2, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { OrbitDialog } from '../../components/OrbitDialog';
import { ProofFileInput } from '../../components/ProofFileInput';
import { Button, DatePicker, IconButton, InlineNotice, Input, SurfaceButton, Textarea, isCalendarDate } from '../../ui';
import {
  downloadProof, fieldsMatch, fileDetails, proofAmount, proofProblem, readProof, reconcileFiles, removeProof, saveProof,
  uploadProof, validProofFields, type ProofFile, type ProofSource, type ProofSummary,
} from '../../services/completion-proof';
import type { JsonFetcher } from '../../services/json-client';
import { requestError } from '../../utils/request-error';
import { uncertainWrite } from '../../utils/writeRecovery';

const labels = { amount: '金额', note: '完成备注', billDate: '账单日期' };
type Key = keyof typeof labels;
const keys = Object.keys(labels) as Key[];
function draftOf(record: Omit<ProofSummary, 'attachments'>) {
  return { amount: record.amountCents == null ? '' : (record.amountCents / 100).toFixed(2),
    note: record.note?.trim() || '', billDate: record.billDate || '' };
}
type Draft = ReturnType<typeof draftOf>;

function sameField(key: Key, a: Draft, b: Draft) {
  if (key === 'amount') return a.amount === b.amount || (proofAmount(a.amount) !== undefined && proofAmount(a.amount) === proofAmount(b.amount));
  if (key === 'note') return a.note.trim() === b.note.trim();
  return a.billDate === b.billDate;
}

export function CompletionEditor({ title, initial, target, request, onClose }: {
  title: string; initial: ProofSummary; target: ProofSource & { completionId: string };
  request: JsonFetcher; onClose: (refresh: boolean) => void;
}) {
  const busy = useRef(false);
  const refresh = useRef(false);
  const choice = useRef<HTMLButtonElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const [saving, setSaving] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [error, setError] = useState('');
  const [baseline, setBaseline] = useState(() => draftOf(initial));
  const [draft, setDraft] = useState(baseline);
  const [conflict, setConflict] = useState<Key[]>([]);
  const [existing, setExisting] = useState(initial.attachments);
  const [remove, setRemove] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const locked = saving || needsCheck;
  const dirty = !!(files.length || remove.length || keys.some(key => !sameField(key, draft, baseline)));

  useLayoutEffect(() => {
    if (!returnFocus.current) return;
    returnFocus.current = false;
    (choice.current ?? submit.current)?.focus();
  }, [conflict]);

  function resolve(key: Key, latest: boolean) {
    returnFocus.current = true;
    if (latest) setDraft({ ...draft, [key]: baseline[key] });
    setConflict(conflict.filter(field => field !== key));
    if (conflict.length === 1) setError('');
  }

  const save = async () => {
    if (busy.current || conflict.length) return;
    if (draft.billDate && !isCalendarDate(draft.billDate)) return setError('请选择有效的账单日期');
    const amountCents = proofAmount(draft.amount);
    if (amountCents === undefined) {
      return setError('金额应为非负数字，最多保留两位小数');
    }
    const problem = proofProblem(files);
    if (problem && !needsCheck) return setError(problem);
    const fields = { note: draft.note.trim(), amountCents, currency: initial.currency, billDate: draft.billDate };
    busy.current = true;
    setSaving(true);
    setError('');
    let reading = true;
    try {
      // History supplies fingerprints that the action list deliberately omits.
      // It is also the only read-back after an unconfirmed write.
      const latest = await readProof(request, target);
      if (!latest || !validProofFields(latest.record)) throw new Error();
      if (latest.record.currency !== initial.currency) {
        refresh.current = true;
        setNeedsCheck(true);
        setError('币种已变化，请关闭后重新打开完成记录，核对金额。');
        return;
      }
      const current = fileDetails(latest.attachments);
      const { remaining, removals } = await reconcileFiles(files, current, remove);
      request.assertCurrent?.();
      const next = draftOf(latest.record);
      const changed = keys.filter(key => !sameField(key, next, baseline) && !sameField(key, next, draft));
      const changedFiles = current.length !== existing.length || current.some(file => !existing.some(old => old.id === file.id));
      const same = fieldsMatch(latest.record, fields);
      setExisting(current);
      setRemove(removals);
      setFiles(remaining);
      setBaseline(next);
      setNeedsCheck(false);
      if (changed.length || changedFiles || needsCheck) {
        refresh.current = true;
        if (changed.length) {
          setConflict(changed);
          setError('完成记录已变化，请逐项对照，再保存修改。');
          return;
        }
        if (!same || remaining.length || removals.length) {
          setError('已核对，仍有修改待保存。请确认内容。');
          return;
        }
      }
      if (current.length + remaining.length > 5) {
        setError('最多保留 5 个附件。待删除的附件仍占名额，请分开保存。');
        return;
      }

      reading = false;
      refresh.current = true;
      if (!same) {
        await saveProof(request, target, fields);
        setBaseline(draftOf(fields));
      }
      // Keep originals until every replacement is accounted for.
      let pending = removals;
      if (remaining.length) {
        const uploaded = fileDetails(await uploadProof(request, target, remaining));
        pending = removals.filter(id => !uploaded.some(file => file.id === id));
        setRemove(pending);
        setFiles([]);
        setExisting([...new Map([...current, ...uploaded].map(file => [file.id, file])).values()]);
      }
      for (const id of pending) {
        await removeProof(request, id);
        setExisting(all => all.filter(file => file.id !== id));
        setRemove(ids => ids.filter(other => other !== id));
      }
      onClose(true);
    } catch (reason) {
      if (reading) setError('暂时无法核对完成记录，请稍后再试。');
      else if (uncertainWrite(reason)) {
        setNeedsCheck(true);
        setError('保存结果待核对。请先核对完成记录。');
      } else setError(requestError(reason, '保存完成记录失败', true));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const openFile = async (file: ProofFile) => {
    try { await downloadProof(request, file); }
    catch { setError('附件读取失败，请重试。'); }
  };

  return <OrbitDialog label="编辑完成记录" busy={saving} error={error} onClose={() => onClose(refresh.current)}
    discardMessage={needsCheck ? '保存结果仍待核对。关闭后请检查完成记录和附件。' : '放弃修改后，尚未保存的内容将丢失。是否继续？'}
    canClose={() => !dirty && !needsCheck}>{close =>
    <div className="complete-modal completion-proof-modal">
      <IconButton label="关闭" variant="quiet" className="modal-close" onClick={close} disabled={saving}><X size={16} /></IconButton>
      <div className="complete-icon"><Edit3 size={24} /></div>
      <h2>编辑“{title}”的完成记录</h2>
      {error && <InlineNotice tone="danger" title={error} />}
      {conflict.map(key => <section className="proof-compare" key={key} aria-label={labels[key]}>
        <strong>{labels[key]}</strong>
        <p>最新　{baseline[key] || '未填写'}</p>
        <p>我的　{draft[key] || '未填写'}</p>
        <div className="reminder-recovery-actions">
          <Button ref={conflict[0] === key ? choice : undefined} aria-label={'保留我的' + labels[key]} onClick={() => resolve(key, false)}>保留我的</Button>
          <Button aria-label={'采用最新' + labels[key]} onClick={() => resolve(key, true)}>采用最新</Button>
        </div>
      </section>)}
      <fieldset className="orbit-form-fields completion-proof-grid" disabled={locked || !!conflict.length}>
        <label className="form-label">金额（{initial.currency === 'CNY' ? '元' : initial.currency}）
          <Input inputMode="decimal" value={draft.amount} onChange={event => setDraft({ ...draft, amount: event.target.value })} placeholder="例如 128.50" />
        </label>
        <div className="form-label"><span>账单日期</span>
          <DatePicker label="账单日期" value={draft.billDate} disabled={locked || !!conflict.length}
            onChange={billDate => setDraft({ ...draft, billDate })} onDraftChange={billDate => setDraft({ ...draft, billDate })} />
        </div>
        <label className="form-label full">完成备注
          <Textarea rows={3} value={draft.note} onChange={event => setDraft({ ...draft, note: event.target.value })} placeholder="例如：已核对账单并完成付款" />
        </label>
        {existing.length > 0 && <div className="form-label full completion-attachment-list">
          <span>已有证明附件{remove.length > 0 && ' · 保存时删除 ' + remove.length + ' 个'}</span>
          {existing.map(file => {
            const marked = remove.includes(file.id);
            return <div key={file.id} className="completion-attachment-row">
              <SurfaceButton onClick={() => openFile(file)}><Paperclip size={13} />
                <span>{marked && '待删除 · '}{file.originalName}</span>
              </SurfaceButton>
              <IconButton variant="quiet" label={(marked ? '撤销删除 ' : '删除附件 ') + file.originalName}
                tone={marked ? 'neutral' : 'danger'} onClick={() => setRemove(marked ? remove.filter(id => id !== file.id) : [...remove, file.id])}>
                {marked ? <Undo2 size={16} /> : <Trash2 size={16} />}
              </IconButton>
            </div>;
          })}
        </div>}
        <ProofFileInput files={files} disabled={locked || !!conflict.length} onChange={next => { setFiles(next); setError(''); }} />
      </fieldset>
      <div className="modal-foot">
        <Button variant="quiet" onClick={close} disabled={saving}>取消</Button>
        <Button ref={submit} variant="primary" onClick={save} disabled={saving || !!conflict.length}>
          {saving ? '处理中…' : needsCheck ? '核对完成记录' : '保存修改'}
        </Button>
      </div>
    </div>}
  </OrbitDialog>;
}
