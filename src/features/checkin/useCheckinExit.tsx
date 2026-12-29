import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../../ui';

export function useCheckinExit(label: string, values: unknown, close: () => void, busy: boolean,
  verification?: { pending: boolean; matchesVerified?: boolean }) {
  const current = JSON.stringify(values);
  const initial = useRef(current);
  const [asking, setAsking] = useState(false);
  // A verified read may establish a newer baseline without replacing the draft.
  const changed = verification?.pending || !(verification?.matchesVerified ?? (initial.current === current));
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);
  const dismiss = () => { if (!busy) changed ? setAsking(true) : close(); };
  const dialog = asking && <ConfirmDialog open className="oui-discard" title={'放弃' + label + '的修改？'}
    description={verification?.pending
      ? '保存结果还未核对。关闭会丢失填写内容和核对入口，不会撤销可能已保存的项目修改。'
      : '关闭后，这次填写的内容将丢失。'}
    cancelLabel="继续编辑" confirmLabel="放弃修改"
    onOpenChange={setAsking} onConfirm={close} />;
  const canClose = changed ? () => { dismiss(); return false; } : undefined;
  return { dismiss, dialog, canClose, changed };
}
