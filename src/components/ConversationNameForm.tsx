import { useRef, useState } from 'react';
import type { OrbitConversation } from '../services/conversations';
import { Button, Input } from '../ui';
import { uncertainWrite } from '../utils/writeRecovery';

type Props = {
  row: Pick<OrbitConversation, 'id' | 'title'>;
  save: (value: string) => Promise<void>;
  read: () => Promise<OrbitConversation[] | undefined>;
  close: () => void;
};

export function ConversationNameForm({ row, save, read, close }: Props) {
  const [title, setTitle] = useState(row.title);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);

  async function submit() {
    if (active.current || !title.trim()) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      if (pending) {
        const current = (await read())?.find(item => item.id === row.id);
        if (!current) return setError('未能核对对话名称，请稍后重试。');
        if (current.title !== title.trim()) {
          setPending(false);
          setError(`当前名称是「${current.title}」。请确认是否仍要保存。`);
          return;
        }
      } else {
        await save(title);
      }
      close();
    } catch (cause) {
      if (pending || uncertainWrite(cause)) {
        setPending(true);
        setError('改名结果待确认，请先核对对话名称。');
      } else {
        setError(cause instanceof Error ? cause.message : '对话名称未保存。');
      }
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <form className="orbit-dialog-row" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <Input aria-label="对话名称" value={title} maxLength={100} disabled={busy} readOnly={pending} autoFocus
      onChange={event => { setTitle(event.target.value); setError(''); }} />
    <Button type="submit" variant="primary" disabled={!title.trim()} loading={busy}>{pending ? '核对名称' : '保存'}</Button>
    <Button type="button" disabled={busy} onClick={close}>取消</Button>
    {error && <span role="alert">{error}</span>}
  </form>;
}
