import type { CSSProperties } from 'react';
import { SurfaceButton } from '../ui';
import { BriefcaseBusiness, CarFront, Check, HeartPulse, House, MoreHorizontal, UsersRound } from 'lucide-react';
import { SCHEDULE_CATEGORIES } from '../utils/scheduleCategories';

interface ScheduleSidebarProps {
  activeCategoryIds: string[];
  onActiveChange: (ids: string[]) => void;
}

function CategoryIcon({ id }: { id: string }) {
  const props = { size: 15, strokeWidth: 1.9 };
  if (id === 'travel') return <CarFront {...props} />;
  if (id === 'work') return <BriefcaseBusiness {...props} />;
  if (id === 'social') return <UsersRound {...props} />;
  if (id === 'life') return <House {...props} />;
  if (id === 'health') return <HeartPulse {...props} />;
  return <MoreHorizontal {...props} />;
}

export function ScheduleSidebar({ activeCategoryIds, onActiveChange }: ScheduleSidebarProps) {
  const allSelected = activeCategoryIds.length === SCHEDULE_CATEGORIES.length;

  function toggle(id: string) {
    if (!activeCategoryIds.includes(id)) onActiveChange([...activeCategoryIds, id]);
    else if (activeCategoryIds.length > 1) onActiveChange(activeCategoryIds.filter(item => item !== id));
  }

  return (
    <section className="schedule-sidebar-panel" aria-label="日程分类">
      <div className="schedule-sidebar-heading"><strong className="schedule-sidebar-title">日程分类</strong></div>
      <div className="schedule-category-options">
        <SurfaceButton aria-pressed={allSelected} onClick={() =>
          onActiveChange(allSelected ? [SCHEDULE_CATEGORIES[0].id] : SCHEDULE_CATEGORIES.map(category => category.id))}>
          <span className="system-calendar-check">{allSelected && <Check size={11} />}</span>
          <span>全部分类</span>
        </SurfaceButton>
        {SCHEDULE_CATEGORIES.map(({ id, name, color }) => {
          const active = activeCategoryIds.includes(id);
          return (
            <SurfaceButton key={id} style={{ '--category-tone': color } as CSSProperties}
              aria-pressed={active} aria-disabled={active && activeCategoryIds.length === 1 || undefined}
              onClick={() => toggle(id)}>
              <span className="system-calendar-check">{active && <Check size={11} />}</span>
              <span className="schedule-category-icon"><CategoryIcon id={id} /></span>
              <span>{name}</span>
            </SurfaceButton>
          );
        })}
      </div>
    </section>
  );
}
