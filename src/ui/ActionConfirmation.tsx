import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ConfirmDialog, ConfirmPopover } from './Overlay';

export interface ActionConfirmationOptions {
  title: string; description: string; confirmLabel?: string; kind?: 'dialog' | 'popover'; key?: string;
  anchor?: HTMLElement | null; portalContainer?: HTMLElement | null;
  blockRetry?: (cause: unknown) => boolean;
  onScopeError?: () => void;
}
type Pending = ActionConfirmationOptions & {
  scope?: string;
  operation: () => unknown | Promise<unknown>;
  resolve: (accepted: boolean) => void;
  anchor: HTMLElement | null;
  portalContainer: HTMLElement | null;
  error?: string;
  retryBlocked?: boolean;
};
/** Owns one pending operation; confirmation never reads a later selection or runs twice. */
export function useActionConfirmation(scope?: string) {
  const [request, setRequest] = useState<Pending | null>(null), [busy, setBusy] = useState(false);
  const activeScope = useRef(scope);
  const current = useRef<Pending | null>(null), executing = useRef(false), mounted = useRef(true), returnFocus = useRef<HTMLElement | null>(null);
  const finish = useCallback((accepted: boolean) => {
    current.current?.resolve(accepted); current.current = null; executing.current = false;
    if (mounted.current) { setRequest(null); setBusy(false); }
  }, []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; current.current?.resolve(false); current.current = null; }; }, []);
  // A route may change while a dialog is open. Let a confirmed operation finish
  // under its original lock, but never carry an idle prompt to a different scope.
  useLayoutEffect(() => {
    activeScope.current = scope;
    if (request && request.scope !== scope && !executing.current) finish(false);
  }, [scope, request, finish]);
  const run = useCallback((options: ActionConfirmationOptions, operation: Pending['operation']) => {
    if (current.current) return Promise.resolve(false);
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const anchor = options.anchor ?? active;
    const nativeDialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
    const portalContainer = options.portalContainer ?? active?.closest<HTMLDialogElement>('dialog[open]') ?? nativeDialogs.item(nativeDialogs.length - 1);
    returnFocus.current = anchor?.matches('button,a,input,select,textarea,[tabindex]') ? anchor : anchor?.querySelector<HTMLElement>('button,a,[tabindex]') ?? active;
    return new Promise<boolean>(resolve => {
      const pending = { ...options, scope, operation, resolve, anchor, portalContainer };
      current.current = pending; setBusy(false);
      setRequest(pending);
    });
  }, [scope]);
  const accept = async () => {
    const pending = current.current;
    if (!pending || pending !== request || executing.current || pending.retryBlocked) return;
    if (pending.scope !== activeScope.current) { finish(false); return; }
    executing.current = true; setBusy(true);
    try {
      const result = await pending.operation();
      if (result === false) throw new Error('操作未完成，内容已保留，请重试。');
      finish(true);
    } catch (cause) {
      executing.current = false;
      if (!mounted.current || current.current !== pending) return;
      if (pending.scope !== activeScope.current) {
        finish(false);
        pending.onScopeError?.();
        return;
      }
      const failed = {
        ...pending,
        error: cause instanceof Error && cause.message.trim() ? cause.message : '操作失败，请重试。',
        retryBlocked: pending.blockRetry?.(cause),
      };
      current.current = failed;
      setRequest(failed);
      setBusy(false);
    }
  };
  const cancel = (open: boolean) => { if (!open && !executing.current) finish(false); };
  const discard = (dirty: boolean, operation: () => void, description = '放弃本次未保存的编辑？', anchor?: HTMLElement | null) => {
    if (!dirty) return true;
    void run({ title: '放弃未保存的修改？', description, confirmLabel: '放弃修改', anchor }, operation); return false;
  };
  const error = busy ? undefined : request?.error;
  const dialog = request && (request.kind === 'popover' && request.anchor?.isConnected
    ? <ConfirmPopover open title={request.title} description={request.description} confirmLabel={request.confirmLabel || '确认操作'} anchor={request.anchor} portalContainer={request.portalContainer} returnFocus={returnFocus} onOpenChange={cancel} onConfirm={() => void accept()} confirmDisabled={request.retryBlocked} busy={busy} error={error} />
    : <ConfirmDialog open title={request.title} description={request.description} confirmLabel={request.confirmLabel || '确认操作'} portalContainer={request.portalContainer} returnFocus={returnFocus} onOpenChange={cancel} onConfirm={() => void accept()} confirmDisabled={request.retryBlocked} busy={busy}>{error && <p className="oui-confirm-error" role="alert">{error}</p>}</ConfirmDialog>);
  return { run, discard, dialog, open: !!request, busy: busy ? request?.key || 'action' : null };
}
export type ActionConfirmation = ReturnType<typeof useActionConfirmation>;
