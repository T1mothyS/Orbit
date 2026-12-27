import { recipientLabel } from '../display';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { KeyRound, LogOut, Pencil } from 'lucide-react';
import { AccountAvatar } from '../../../components/AccountAvatar';
import { useAuth } from '../../../hooks/useAuth';
import { Badge, ConfirmDialog, CopyButton, IconButton, IconLink, Section, Tooltip, useToast } from '../../../ui';
import { SettingRow } from '../SettingFields';
import { PasswordForm } from './PasswordForm';
import './account.css';

export default function AccountPage() {
  const { user, logout } = useAuth(), navigate = useNavigate(), toast = useToast();
  const [editing, setEditing] = useState(false), [confirm, setConfirm] = useState(false);
  const passwordTrigger = useRef<HTMLButtonElement>(null), logoutTrigger = useRef<HTMLButtonElement>(null);
  const location = useLocation();

  useEffect(() => {
    if (new URLSearchParams(location.search).get('settings') === 'account-password') setEditing(true);
  }, [location.search]);

  const closePassword = () => {
    setEditing(false);
    requestAnimationFrame(() => passwordTrigger.current?.focus());
  };

  if (!user) return null;
  return <>
    <Section layout="grouped" title="账号信息" id="settings-account">
      <div className="settings-account-card">
        <IconLink to="/settings/account/avatar" state={location.state} label="管理用户头像" className="settings-avatar-link">
          <AccountAvatar email={user.email} size={48} />
          <span className="settings-avatar-edit" aria-hidden="true"><Pencil size={11} strokeWidth={1.5} /></span>
        </IconLink>
        <div className="settings-account-details">
          <div className="settings-account-identity" id="setting-account-m2enu0" tabIndex={-1}>
            {recipientLabel(user.email) === user.email ? <strong>{user.email}</strong> :
              <details className="account-full-email"><summary>{recipientLabel(user.email)}</summary><span>{user.email}</span></details>}
            <Badge compact>{user.role === 'admin' ? '管理员' : '普通用户'}</Badge>
          </div>
          <div className="settings-account-id-row">
            <code id="setting-account-3jrccd" tabIndex={-1} className="settings-account-id">{user.id}</code>
            <CopyButton text={user.id} size="small" label="复制用户 ID" tooltip="复制 ID" onCopied={ok => ok && toast.show({ title: '用户 ID 已复制' })} />
          </div>
        </div>
      </div>
    </Section>
    <Section layout="grouped" title="登录与安全">
      <SettingRow compact id="account-password" label="登录密码" description="修改后，所有设备都需要重新登录。">
        <Tooltip content="修改密码"><IconButton ref={passwordTrigger} label="修改密码" shape="circle" surface="soft"
          aria-expanded={editing} aria-controls={editing ? 'account-password-form' : undefined} onClick={() => setEditing(true)}>
          <KeyRound size={18} strokeWidth={1.5} aria-hidden="true" />
        </IconButton></Tooltip>
      </SettingRow>
      {editing && <div className="settings-password-area" id="account-password-form"><PasswordForm onCancel={closePassword} /></div>}
      <SettingRow compact id="setting-account-1icbw7k" label="当前登录" headingAction={<Badge tone="success" compact>已登录</Badge>}
        description="退出后，本机需要重新登录。">
        <Tooltip content="退出登录"><IconButton ref={logoutTrigger} shape="circle" surface="soft" tone="danger" label="退出登录"
          onClick={() => setConfirm(true)}><LogOut size={18} strokeWidth={1.5} aria-hidden="true" /></IconButton></Tooltip>
      </SettingRow>
    </Section>
    <ConfirmDialog open={confirm} onOpenChange={setConfirm} returnFocus={logoutTrigger} title="退出当前登录？"
      description="本机的未发送对话草稿将清空。" confirmLabel="退出登录" onConfirm={() => { logout(); navigate('/login', { replace: true }); }}>
      <p className="oui-help">账号数据和其他设备的登录不受此操作影响。</p>
    </ConfirmDialog>
  </>;
}
