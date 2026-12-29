import { CheckCircle2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { OrbitDialog } from '../../components/OrbitDialog';
import { ProofFileInput } from '../../components/ProofFileInput';
import { Button, DatePicker, InlineNotice, Input, Textarea, isCalendarDate } from '../../ui';
import type { ReminderTask } from '../../reminder-types';
import type { JsonFetcher } from '../../services/json-client';
import {
  fieldsMatch, proofAmount, proofProblem, readProof, reconcileFiles, saveProof, uploadProof, type ProofFile, type ProofSource,
} from '../../services/completion-proof';
import { requestError } from '../../utils/request-error';
import { uncertainWrite } from '../../utils/writeRecovery';

export function ReminderCompletion({ task, today, initialDay, owner, request, onClose, onDone }: {
  task: ReminderTask; today: string; initialDay: string; owner: string; request: JsonFetcher;
  onClose: (refresh: boolean) => void; onDone: (message: string) => void;
}) {
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [needsCheck, setNeedsCheck] = useState(false);
  const [completionId, setCompletionId] = useState<string>();
  const [day, setDay] = useState(initialDay);
  const [note, setNote] = useState('');
  const [amount, setAmount] = useState('');
  const [billDate, setBillDate] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [verifiedFiles, setVerifiedFiles] = useState<Partial<ProofFile>[]>();
  const locked = saving || needsCheck;
  const registered = !!completionId;
  const dirty = files.length > 0 || (!registered && !!(note.trim() || amount.trim() || billDate || day !== initialDay));

  const save = async () => {
    if (busy.current || !task.currentCycle?.id) return;
    if (!isCalendarDate(day)) return setError('请选择有效的实际完成日期');
    if (billDate && !isCalendarDate(billDate)) return setError('请选择有效的账单日期');
    const amountCents = proofAmount(amount);
    if (amountCents === undefined) {
      return setError('金额应为非负数字，最多保留两位小数');
    }
    const problem = proofProblem(files);
    if (problem) return setError(problem);

    const target: ProofSource = { owner, sourceType: 'reminder', sourceId: task.id,
      instanceId: task.currentCycle.id, completionId, legacy: !task.revision };
    const fields = { completedDate: day, note: note.trim(), amountCents, currency: 'CNY', billDate: billDate || null };
    busy.current = true;
    setSaving(true); setError('');
    let savedId = completionId;
    let checking = needsCheck;
    try {
      if (needsCheck) {
        const latest = await readProof(request, target);
        if (!latest) {
          setNeedsCheck(false);
          setError('本周期暂无完成记录，可重新登记。');
          return;
        }
        if (!fieldsMatch(latest.record, fields, registered && target.legacy)) {
          setError('本周期已有其他完成记录，请在今日页核对详情。');
          return;
        }
        const { remaining } = await reconcileFiles(files, latest.attachments);
        request.assertCurrent?.();
        setNeedsCheck(false);
        if (remaining.length) {
          setCompletionId(latest.id); setFiles(remaining);
          setVerifiedFiles(latest.attachments);
          setError(proofProblem(remaining, latest.attachments.length) || '已核对，还需上传 ' + remaining.length + ' 个附件。');
          return;
        }
        window.dispatchEvent(new Event('orbit:data-change'));
        onDone('已核对，完成记录已保存。');
        return;
      }

      if (!savedId) {
        savedId = await saveProof(request, target, fields);
        setCompletionId(savedId);
        window.dispatchEvent(new Event('orbit:data-change'));
      }
      if (files.length) {
        const destination = { ...target, completionId: savedId };
        // A second tab can receive the first tab's completion as its own
        // successful registration. Check existing files before uploading.
        let present = verifiedFiles;
        setVerifiedFiles(undefined);
        if (!present && !target.legacy) {
          checking = true;
          const latest = await readProof(request, destination);
          if (!latest || !fieldsMatch(latest.record, fields)) throw new Error();
          present = latest.attachments;
        }
        present ??= [];
        const { remaining } = await reconcileFiles(files, present);
        request.assertCurrent?.();
        checking = false;
        setFiles(remaining);
        const limit = proofProblem(remaining, present.length);
        if (limit) return setError(limit);
        if (remaining.length) await uploadProof(request, destination, remaining);
      }
      onDone('完成记录已保存');
    } catch (reason) {
      if (checking) {
        setNeedsCheck(true);
        return setError('暂时无法核对完成记录，请稍后再试。');
      }
      const uncertain = uncertainWrite(reason);
      const detail = requestError(reason, '保存失败', true);
      setNeedsCheck(uncertain);
      setError(uncertain ? savedId ? '附件上传结果待核对。' : '登记结果待核对。'
        : savedId ? '附件上传失败。' + detail : detail);
    } finally { busy.current = false; setSaving(false); }
  };

  return <OrbitDialog label="登记完成" busy={saving} error={error} onClose={() => onClose(registered || needsCheck)}
    canClose={() => !dirty && !needsCheck}
    discardMessage={needsCheck ? '保存结果仍待核对。关闭后请在今日页查看完成记录。' : '放弃修改后，尚未保存的内容将丢失。是否继续？'}>
    {close => <div className="complete-modal completion-proof-modal">
      <div className="complete-icon"><CheckCircle2 size={24} /></div>
      <h2>登记“{task.name}”已完成</h2>
      {!registered && <p>{task.type === 'sim' ? '请填写实际充值、消费或其他有效操作日期。' : '可同时登记金额、账单日期和完成证明。'}</p>}
      {error && <InlineNotice tone="danger" title={error} />}
      {registered && <p role="status">完成已登记。{files.length > 0 && '还有 ' + files.length + ' 个附件' + (needsCheck ? '待核对。' : '待上传。')}</p>}
      <fieldset disabled={locked} className="orbit-form-fields completion-proof-grid" data-registered={registered}>
        <div className="form-label"><span>实际完成日期</span>
          <DatePicker today={today} label="实际完成日期" disabled={locked || registered} required value={day} onChange={setDay} onDraftChange={setDay} />
        </div>
        <label className="form-label">金额（元，可选）
          <Input disabled={registered} inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="例如 128.50" />
        </label>
        <div className="form-label"><span>账单日期（可选）</span>
          <DatePicker today={today} label="账单日期（可选）" disabled={locked || registered} value={billDate} onChange={setBillDate} onDraftChange={setBillDate} />
        </div>
        <label className="form-label full">备注（可选）
          <Textarea disabled={registered} value={note} onChange={event => setNote(event.target.value)} placeholder="例如：已开启自动还款" rows={3} />
        </label>
        <ProofFileInput files={files} disabled={locked} onChange={next => { setFiles(next); setVerifiedFiles(undefined); setError(''); }} />
      </fieldset>
      <div className="modal-foot">
        <Button variant="quiet" onClick={close} disabled={saving}>取消</Button>
        <Button variant="primary" onClick={save} disabled={saving}>
          {saving ? needsCheck ? '核对中…' : '保存中…' : needsCheck ? '核对完成记录' : registered ? files.length ? '重试保存附件' : '完成' : '确认完成'}
        </Button>
      </div>
    </div>}
  </OrbitDialog>;
}
