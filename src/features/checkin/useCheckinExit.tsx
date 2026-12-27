import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../../ui';

export function useCheckinExit(label: string, values: unknown, close: () => void, busy: boolean) {
  const current = JSON.stringify(values);
  const initial = useRef(current);
  const [asking, setAsking] = useState(false);
  const changed = initial.current !== current;
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);
  const dismiss = () => { if (!busy) changed ? setAsking(true) : close(); };
  const dialog = asking && <ConfirmDialog open className="oui-discard" title={'放弃' + label + '的修改？'}
    description="关闭后，这次填写的内容将丢失。" cancelLabel="继续编辑" confirmLabel="放弃修改"
    onOpenChange={setAsking} onConfirm={close} />;
  const canClose = changed ? () => { dismiss(); return false; } : undefined;
  return { dismiss, dialog, canClose };
}
