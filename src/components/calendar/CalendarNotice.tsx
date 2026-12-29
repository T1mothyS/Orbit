import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, IconButton } from '../../ui';

export function CalendarNotice({ children, status, retry, label = '重新加载', dismiss, busy }: {
  children: ReactNode;
  status?: boolean;
  retry?: () => void;
  label?: string;
  dismiss?: () => void;
  busy?: boolean;
}) {
  return <div className={status ? 'calendar-operation-feedback' : 'orbit-inline-error calendar-operation-feedback'}
    role={status ? 'status' : 'alert'}>
    <span>{children}</span>
    {retry && <Button disabled={busy} onClick={retry}>{label}</Button>}
    {dismiss && <IconButton variant="quiet" label={status ? '取消打开日程' : '关闭日程提示'} onClick={dismiss}>
      <X size={16} aria-hidden="true" />
    </IconButton>}
  </div>;
}
