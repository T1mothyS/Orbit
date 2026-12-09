import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '../../ui';

interface ConfirmationOptions {
  title: string;
  description: string;
  confirmLabel: string;
  detail?: ReactNode;
}

const Confirmation = createContext<(options: string | ConfirmationOptions) => Promise<boolean>>(async () => false);
export const useSettingsConfirm = () => useContext(Confirmation);

export function SettingsConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmationOptions>();
  const [open, setOpen] = useState(false);
  const resolver = useRef<(accepted: boolean) => void>();
  const finish = (accepted: boolean) => {
    resolver.current?.(accepted);
    resolver.current = undefined;
    setOpen(false);
  };
  useEffect(() => () => { resolver.current?.(false); }, []);
  const confirm = useCallback((request: string | ConfirmationOptions) => new Promise<boolean>(resolve => {
    resolver.current?.(false);
    resolver.current = resolve;
    setOptions(typeof request === 'string' ? {
      title: '确认操作',
      description: request,
      confirmLabel: '确认继续',
      detail: '请核对影响范围，取消不会执行本次操作。',
    } : request);
    setOpen(true);
  }), []);
  return <Confirmation.Provider value={confirm}>
    {children}
    {options && <ConfirmDialog open={open} onOpenChange={next => { if (!next) finish(false); }} title={options.title}
      description={options.description} confirmLabel={options.confirmLabel} onConfirm={() => finish(true)}>
      {options.detail && <p className="oui-help">{options.detail}</p>}
    </ConfirmDialog>}
  </Confirmation.Provider>;
}
