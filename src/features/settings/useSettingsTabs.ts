import { useLocation, useNavigate } from 'react-router-dom';
import { settingsCategories } from './navigation';

export function useSettingsTabs(category: 'account' | 'reports' | 'statistics') {
  const location = useLocation();
  const navigate = useNavigate();
  const items = settingsCategories.find(item => item.id === category)?.children;
  if (!items?.length) throw new Error('设置分类缺少子页面');
  const active = items.find(item => item.to === location.pathname) ?? items[0];
  const select = (value: string) => {
    const target = items.find(item => item.id === value);
    // Focus and click may select the same tab before React renders the new location.
    if (target && target.to !== window.location.pathname) navigate(target.to, { state: location.state });
  };
  return { items, value: active.id, select };
}
