import { useId } from 'react';
import { Button, Input } from '../ui';
import { proofAccept } from '../services/completion-proof';

export function ProofFileInput({ files, onChange, disabled }: {
  files: File[]; onChange: (files: File[]) => void; disabled: boolean;
}) {
  const id = useId();
  return <div className="form-label full completion-file-picker">
    <label htmlFor={id}>完成证明附件</label>
    <span className="proof-choose">选择图片或 PDF
      <Input id={id} type="file" aria-label="完成证明附件" aria-describedby={id + '-selected'} multiple accept={proofAccept}
        disabled={disabled} onChange={event => {
          const selected = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (selected.length) onChange(selected);
        }} />
    </span>
    <small id={id + '-selected'} aria-live="polite">
      {files.length > 5 ? '已选 ' + files.length + ' 个文件，请重新选择。'
        : files.map((file, index) => <span key={index}>{file.name}</span>)}
    </small>
    {!!files.length && !disabled &&
      <Button variant="quiet" onClick={() => onChange([])}>清空所选附件</Button>}
  </div>;
}
