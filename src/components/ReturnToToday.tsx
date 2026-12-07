import { ArrowLeft } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { IconLink } from '../ui';
import { SecondaryPageHeader } from '../layouts/SecondaryPageHeader';

const back = { to: '/today', state: { settingsFocusReturn: true }, label: '返回今日行动中心' };

export function ReturnToToday({ title, heading, headingId, actions }: { title?: string; heading?: RefObject<HTMLHeadingElement>; headingId?: string; actions?: ReactNode } = {}) {
  if (title) return <SecondaryPageHeader compact title={title} heading={heading} headingId={headingId} back={back} actions={actions} />;
  return <div className="orbit-page-return"><IconLink {...back}><ArrowLeft size={18} aria-hidden="true" /></IconLink></div>;
}
