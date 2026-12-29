import { Check, MoonStar, PartyPopper } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { parseDateKey } from '../components/calendar/schedule-presentation';
import { useVisibleMinute } from '../hooks/useVisibleMinute';
import { toLocalDateKey } from '../components/calendar/calendarMeta';
import { Drawer, SurfaceButton } from '../ui';
import { CalendarView } from '../components/CalendarView';
import { ScheduleSidebar } from '../components/ScheduleSidebar';
import { MiniMonthCalendar } from '../components/calendar/MiniMonthCalendar';
import { SCHEDULE_CATEGORIES } from '../utils/scheduleCategories';

export interface SchedulePageProps {
  theme?: string;
  onToggleTheme?: () => void;
  onOpenSettings?: () => void;
  onOpenAdmin?: () => void;
  onOpenReminders?: () => void;
  user?: { id: string; email: string; role: 'admin' | 'user' } | null;
  onLogout?: () => void;
}

// A browser may permit reads but not writes, or deny storage altogether.
// The choice still applies to this view. Never write inside a state updater.
function useCalendarDisplay(key: string) {
  function read() {
    try { return { key, enabled: localStorage.getItem(key) !== 'false', temporary: false }; }
    catch { return { key, enabled: true, temporary: true }; }
  }
  const [value, setValue] = useState(read);
  if (value.key !== key) setValue(read());
  function toggle() {
    const enabled = !value.enabled;
    let temporary = false;
    try {
      localStorage.setItem(key, String(enabled));
      temporary = localStorage.getItem(key) !== String(enabled);
    } catch { temporary = true; }
    setValue({ key, enabled, temporary });
  }
  return { enabled: value.enabled, temporary: value.temporary, toggle };
}

const railQuery = '(max-width: 899px)';

export function SchedulePage({ user }: SchedulePageProps) {
  const location = useLocation(), navigate = useNavigate();
  const startCreating = location.state?.homeCreate === 'schedule';
  useEffect(() => {
    if (startCreating) navigate(location.pathname + location.search, { replace: true, state: null });
  }, [startCreating, navigate, location.pathname, location.search]);
  const { now } = useVisibleMinute(true);
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const [activeCategoryIds, setActiveCategoryIds] = useState<string[]>(() => SCHEDULE_CATEGORIES.map(category => category.id));
  const [selectedDate, setSelectedDate] = useState(() => parseDateKey(params.get('date') ?? '') ?? now);
  const [isRailOpen, setIsRailOpen] = useState(false);
  const [narrow, setNarrow] = useState(() => window.matchMedia(railQuery).matches);
  const navigationRef = useRef<HTMLDivElement | null>(null);
  const railPosition = useRef({ focused: false, index: -1, top: 0 });
  const attachNavigation = useCallback((node: HTMLDivElement | null) => {
    navigationRef.current = node;
    if (node) {
      node.scrollTop = railPosition.current.top;
      railPosition.current.top = 0;
    }
  }, []);
  const selectedKey = toLocalDateKey(selectedDate);
  const [cursor, setCursor] = useState(selectedDate);
  // Keep browsing a different month across drawer closes and layout changes.
  useLayoutEffect(() => {
    // Scrolling the agenda can select another day during keyboard navigation.
    if (!document.activeElement?.closest('.mini-month-grid')) setCursor(selectedDate);
  }, [selectedKey]);
  const lunar = useCalendarDisplay(`calendar:show-lunar:${user?.id || 'default'}`);
  const festivals = useCalendarDisplay(`calendar:show-festivals:${user?.id || 'default'}`);
  const [openSchedule, setOpenSchedule] = useState<{ id: string } | null>(null);

  useEffect(() => {
    const nextDate = parseDateKey(params.get('date') ?? '');
    if (nextDate) setSelectedDate(nextDate);
    // A new route can select the same item again with another date hint.
    const id = params.get('schedule');
    setOpenSchedule(id ? { id } : null);
  }, [params]);

  useLayoutEffect(() => {
    const media = window.matchMedia(railQuery);
    const change = () => {
      const section = navigationRef.current;
      const active = document.activeElement;
      // Both layouts render the same navigation subtree. Only its host changes.
      railPosition.current = {
        focused: !!active?.closest('.schedule-left-rail, .calendar-rail-trigger'),
        index: section ? Array.from(section.querySelectorAll('button')).findIndex(button => button === active) : -1,
        top: section?.scrollTop ?? railPosition.current.top,
      };
      setIsRailOpen(false);
      setNarrow(media.matches);
    };
    media.addEventListener('change', change);
    if (media.matches !== narrow) change();
    return () => media.removeEventListener('change', change);
  }, []);
  useLayoutEffect(() => {
    const position = railPosition.current;
    if (!position.focused) return;
    position.focused = false;
    const section = navigationRef.current;
    const target = narrow ? document.querySelector<HTMLElement>('.calendar-rail-trigger')
      : section?.querySelectorAll('button')[position.index] ?? section?.querySelector<HTMLElement>('.mini-month-grid button[tabindex="0"]');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }, [narrow]);

  const handleActiveChange = useCallback((ids: string[]) => {
    setActiveCategoryIds(ids);
  }, []);

  const navigation = (
    <div ref={attachNavigation} id="schedule-navigation-rail" className="schedule-rail-sections">
      <div
        className="schedule-rail-module schedule-rail-month"
      >
        <MiniMonthCalendar
          now={now}
          selectedDate={selectedDate}
          cursor={cursor}
          setCursor={setCursor}
          onSelectDate={(date) => {
            setOpenSchedule(null);
            setSelectedDate(date);
            setIsRailOpen(false);
          }}
          showLunar={lunar.enabled}
          showFestivals={festivals.enabled}
        />
      </div>
      <div
        className="schedule-rail-module schedule-rail-categories"
      >
        <ScheduleSidebar
          activeCategoryIds={activeCategoryIds}
          onActiveChange={handleActiveChange}
        />
      </div>
      <div
        className="schedule-rail-module schedule-rail-system"
      >
        <div className="system-calendar-list">
          <div className="system-calendar-heading">
            <strong>其他日历</strong>
          </div>
          {(lunar.temporary || festivals.temporary) &&
            <p className="oui-help" role="status">无法确认显示偏好已保存，当前选择可能仅在本页生效。</p>}
          <div className="system-calendar-items">
            <SurfaceButton aria-pressed={lunar.enabled} onClick={lunar.toggle}>
              <span className="system-calendar-check">{lunar.enabled && <Check size={11} />}</span>
              <MoonStar size={15} />
              <span>农历与节气</span>
            </SurfaceButton>
            <SurfaceButton aria-pressed={festivals.enabled} onClick={festivals.toggle}>
              <span className="system-calendar-check">{festivals.enabled && <Check size={11} />}</span>
              <PartyPopper size={15} />
              <span>节日</span>
            </SurfaceButton>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="schedule-workspace">
      <div className="schedule-workspace-body" data-compact={narrow || undefined}>
        {narrow ? (
          <Drawer side="left" size="wide" title="日历导航" className="schedule-left-rail" open={isRailOpen} onOpenChange={setIsRailOpen}>
            {navigation}
          </Drawer>
        ) : (
          <aside className="schedule-left-rail" aria-label="日历导航">{navigation}</aside>
        )}
        <section className="schedule-calendar-shell">
          <main className="schedule-calendar-main">
            <CalendarView
              now={now}
              activeCategoryIds={activeCategoryIds}
              startCreating={startCreating}
              openSchedule={openSchedule}
              selectedDate={selectedDate}
              onSelectedDateChange={setSelectedDate}
              showLunar={lunar.enabled}
              showFestivals={festivals.enabled}
              onOpenRail={narrow ? () => setIsRailOpen(true) : undefined}
              isRailOpen={isRailOpen}
            />
          </main>
        </section>
      </div>
    </div>
  );
}
