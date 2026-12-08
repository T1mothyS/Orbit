import { useAuth } from '../../../hooks/useAuth';
import { Section } from '../../../ui';
import { AvatarEditor } from './AvatarEditor';
import './account.css';

export default function AvatarPage() {
  const { user } = useAuth();
  if (!user) return null;
  return <div className="settings-avatar-page">
    <Section layout="grouped" title="当前头像" id="setting-account-i5oc5l">
      <AvatarEditor key={user.id} email={user.email} />
    </Section>
  </div>;
}
