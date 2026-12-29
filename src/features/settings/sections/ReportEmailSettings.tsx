import { recipientLabel } from '../display';
import { useLocation } from 'react-router-dom';
import { Button, InlineNotice, LoadingState, Switch, SettingRow } from '../../../ui';
import { SettingSection } from '../SettingFields';
import { useAuth } from '../../../hooks/useAuth';
import { useNotificationView } from '../SettingsState';

export function ReportEmailSettings() {
  const { user } = useAuth(), navigation = useLocation();
  const { owner, saved, draft, pending, loading, error, notice, readRequired, stale, retry } = useNotificationView();
  const feedback = loading ? <LoadingState label="读取邮件设置中…" />
    : error ? <InlineNotice tone="danger" title={error + stale}>
      {readRequired && <Button onClick={() => void retry()}>重试邮件设置</Button>}
    </InlineNotice>
    : notice && <p role="status" className="oui-help">{notice}</p>;
  return <SettingSection id="report-email" title="邮件通知" footer={feedback}>
    <SettingRow compact id="setting-notifications-1ov9hhr" label="日报邮件">
      <Switch data-setting-focus label="日报邮件" checked={draft.reportEmailEnabled === true}
        disabled={!saved || loading || readRequired || pending > 0}
        onCheckedChange={value => void owner.saveImmediate({ reportEmailEnabled: value })} />
    </SettingRow>
    <SettingRow label="接收邮箱" valueBelow aria-label="编辑共享收件邮箱" to="/settings/notifications?settings=setting-notifications-x4nqrq" state={navigation.state}
      value={saved?.reminderEmail && saved.reminderEmail !== user?.email ? recipientLabel(saved.reminderEmail) : '注册邮箱'} />
  </SettingSection>;
}
