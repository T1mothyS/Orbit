import { ChevronRight } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { settingsCategories } from './navigation';

export default function SettingsHomePage({ preview = false }: { preview?: boolean }) {
  const location = useLocation();
  const entries = settingsCategories.map(item => {
    const descriptionId = preview ? undefined : `settings-category-description-${item.id}`;
    const content = <><span className="settings-category-icon"><item.icon size={18} aria-hidden="true" /></span><span className="settings-category-copy"><strong>{item.title}</strong><span id={descriptionId}>{item.description}</span></span><ChevronRight size={16} aria-hidden="true" /></>;
    return <div className="settings-category-entry" key={item.id}>{preview
      ? <span className="settings-category-row">{content}</span>
      : <Link className="settings-category-row" to={item.to} state={location.state} aria-label={item.title} aria-describedby={descriptionId}>{content}</Link>}</div>;
  });
  return preview ? <div className="settings-category-list">{entries}</div> : <nav className="settings-category-list" aria-label="设置入口">{entries}</nav>;
}
