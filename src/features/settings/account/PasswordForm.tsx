import { useEffect,useRef,useState,type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../../hooks/useAuth';
import { JsonRequestError } from '../../../services/json-client';
import { changePassword, sessionRejected, TOKEN_KEY } from '../../../services/session';
import { Button,FormField,InlineNotice,PasswordInput } from '../../../ui';
import { newPasswordError } from '../../../utils/password-policy';

export function PasswordForm({ onCancel }: { onCancel: () => void }) {
  const { token, endSession } = useAuth(), navigate = useNavigate();
  const [current, setCurrent] = useState(''), [next, setNext] = useState(''), [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({}), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const mounted = useRef(false), request = useRef<AbortController>(), locked = useRef(false), currentInput = useRef<HTMLInputElement>(null), newInput = useRef<HTMLInputElement>(null), confirmInput = useRef<HTMLInputElement>(null);
  useEffect(() => { mounted.current = true; currentInput.current?.focus(); return () => { mounted.current = false; request.current?.abort(); }; }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (locked.current) return;
    const validation: Record<string, string> = {};
    if (!current) validation.current = '请输入当前密码。';
    const invalid = newPasswordError(next); if (invalid) validation.next = invalid;
    if (next !== confirm) validation.confirm = '两次新密码不一致。';
    setErrors(validation); setMessage('');
    if (Object.keys(validation).length) { (validation.current ? currentInput : validation.next ? newInput : confirmInput).current?.focus(); return; }
    if (!token || token !== localStorage.getItem(TOKEN_KEY)) {
      setMessage('登录状态已变化，请重新进入账户与安全。');
      return;
    }
    const controller = new AbortController(); request.current = controller;
    locked.current = true; setBusy(true);
    const active = () => mounted.current && !controller.signal.aborted && token === localStorage.getItem(TOKEN_KEY);
    try {
      await changePassword(token, current, next, controller.signal);
      if (!active()) return;
      endSession('密码已更新，请使用新密码重新登录。');
      navigate('/login', { replace: true });
    } catch (error) {
      if (!active()) return;
      if (sessionRejected(error, 'password')) {
        endSession('登录状态已变化，请重新登录后检查。');
        navigate('/login', { replace: true });
      } else if (!(error instanceof JsonRequestError) || !error.reported) {
        setMessage('修改结果暂时无法确认，请重新登录后检查密码，再重试。');
      } else if (error.status === 400 && error.code === 'CURRENT_PASSWORD_INVALID') {
        setErrors({ current: error.message }); setCurrent(''); currentInput.current?.focus();
      } else if (error.status === 400 && error.code === 'PASSWORD_UNCHANGED') setErrors({ next: error.message });
      else setMessage(error.message);
    } finally { locked.current = false; if (mounted.current) setBusy(false); }
  };
  return <form className="settings-password-form" onSubmit={submit} noValidate aria-label="修改登录密码" aria-busy={busy || undefined}>
    <FormField id="account-current-password" label="当前密码" error={errors.current}><PasswordInput id="account-current-password" name="current-password" ref={currentInput} aria-label="当前密码" autoComplete="current-password" value={current} onChange={event => setCurrent(event.target.value)} disabled={busy} aria-invalid={!!errors.current} aria-describedby={errors.current ? 'account-current-password-description' : undefined} /></FormField>
    <FormField id="account-new-password" label="新密码" help="至少 8 个字符，建议使用字母、数字和符号。" error={errors.next}><PasswordInput id="account-new-password" name="new-password" ref={newInput} aria-label="新密码" autoComplete="new-password" value={next} onChange={event => setNext(event.target.value)} disabled={busy} aria-invalid={!!errors.next} aria-describedby={errors.next ? "account-new-password-description" : undefined} /></FormField>
    <FormField id="account-confirm-password" label="确认新密码" error={errors.confirm}><PasswordInput id="account-confirm-password" name="confirm-password" ref={confirmInput} aria-label="确认新密码" autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} disabled={busy} aria-invalid={!!errors.confirm} aria-describedby={errors.confirm ? 'account-confirm-password-description' : undefined} /></FormField>
    {message && <InlineNotice tone="danger" title={message} />}
    <div className="settings-account-actions"><Button type="submit" variant="primary" loading={busy}>更新并重新登录</Button><Button disabled={busy} onClick={onCancel}>取消</Button></div>
  </form>;
}
