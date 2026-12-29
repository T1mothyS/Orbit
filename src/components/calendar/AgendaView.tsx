import { CalendarDays, CheckCircle2, Circle, Clock3, MapPin } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { SurfaceButton } from '../../ui';
import { getScheduleCategory } from '../../utils/scheduleCategories';
import { displayClockOrder, scheduleDisplayDate, scheduleOrder, scheduleRangeText } from '../../utils/schedule-time';
import { agendaDays, calendarSystemItems, getCalendarDayMeta, toLocalDateKey } from './calendarMeta';
import type { CalendarActions } from './useCalendarActions';
import type { Schedule } from './schedule-types';

interface AgendaViewProps {
  schedules: Schedule[];
  now: Date;
  selectedDate: Date;
  showLunar: boolean;
  showFestivals: boolean;
  onSelectDate: (date: Date) => void;
  onOpenSchedule: (schedule: Schedule) => void;
  actions: CalendarActions;
  conflictingIds?: Set<string>;
}

function startOfLocalDay(date: Date): Date {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
}

function formatTime(schedule: Schedule): string {
  if (schedule.all_day) return '全天';
  return scheduleRangeText(schedule.start_time, schedule.end_time, undefined, ' – ');
}

export function AgendaView({
  schedules,
  now,
  selectedDate,
  showLunar,
  showFestivals,
  onSelectDate,
  onOpenSchedule,
  actions,
  conflictingIds,
}: AgendaViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const selectionFromScrollRef = useRef<string | null>(null);
  const programmaticScrollRef = useRef(false);
  const scrollIdleTimerRef = useRef<number | null>(null);
  const programmaticScrollTimerRef = useRef<number | null>(null);
  const selectedKey = toLocalDateKey(selectedDate);
  const todayKey = toLocalDateKey(now);

  const groups = useMemo(() => {
    const today = startOfLocalDay(now);
    const selected = startOfLocalDay(selectedDate);
    const scheduleDates = schedules.map(item => startOfLocalDay(scheduleDisplayDate(item)));
    const dates = agendaDays(today, selected, scheduleDates, showLunar || showFestivals);

    const byDate = new Map<string, Schedule[]>();
    schedules.forEach((schedule, index) => {
      const key = toLocalDateKey(scheduleDates[index]);
      const list = byDate.get(key) || [];
      list.push(schedule);
      byDate.set(key, list);
    });

    const result: Array<{ date: Date; key: string; schedules: Schedule[]; systemItems: string[]; meta: ReturnType<typeof getCalendarDayMeta> }> = [];
    for (const cursor of dates) {
      const key = toLocalDateKey(cursor);
      const meta = getCalendarDayMeta(cursor);
      const daySchedules = (byDate.get(key) || []).sort((a, b) => {
        if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
        return displayClockOrder(a.start_time) - displayClockOrder(b.start_time)
          || scheduleOrder(a.start_time) - scheduleOrder(b.start_time);
      });
      const systemItems = calendarSystemItems(meta, showLunar, showFestivals);
      if (daySchedules.length > 0 || systemItems.length > 0 || key === selectedKey || key === todayKey) {
        result.push({ date: new Date(cursor), key, schedules: daySchedules, systemItems, meta });
      }
    }
    return result;
  }, [schedules, selectedKey, todayKey, showLunar, showFestivals]);

  // Toggling either preference can insert or remove entire dates above the selection.
  useEffect(() => {
    if (selectionFromScrollRef.current === selectedKey) {
      selectionFromScrollRef.current = null;
      return;
    }
    const element = containerRef.current?.querySelector<HTMLElement>(`[data-agenda-date="${selectedKey}"]`);
    if (!element) return;
    if (programmaticScrollTimerRef.current != null) window.clearTimeout(programmaticScrollTimerRef.current);
    programmaticScrollRef.current = true;
    element.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    programmaticScrollTimerRef.current = window.setTimeout(() => {
      programmaticScrollRef.current = false;
      programmaticScrollTimerRef.current = null;
    }, 700);
    return () => {
      if (programmaticScrollTimerRef.current != null) window.clearTimeout(programmaticScrollTimerRef.current);
      programmaticScrollRef.current = false;
      programmaticScrollTimerRef.current = null;
    };
  }, [selectedKey, showLunar, showFestivals]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const syncDateFromScroll = () => {
      if (programmaticScrollRef.current) return;
      const containerTop = container.getBoundingClientRect().top + 10;
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-agenda-date]'));
      let active = rows[0];
      for (const row of rows) {
        if (row.getBoundingClientRect().top <= containerTop) active = row;
        else break;
      }
      const key = active?.dataset.agendaDate;
      if (!key || key === selectedKey) return;
      const group = groups.find(item => item.key === key);
      if (!group) return;
      selectionFromScrollRef.current = key;
      onSelectDate(group.date);
    };
    const onScroll = () => {
      if (programmaticScrollRef.current) return;
      if (scrollIdleTimerRef.current != null) window.clearTimeout(scrollIdleTimerRef.current);
      scrollIdleTimerRef.current = window.setTimeout(() => {
        scrollIdleTimerRef.current = null;
        syncDateFromScroll();
      }, 140);
    };
    const cancelProgrammaticScroll = (event: Event) => {
      // Direct interaction takes over from navigation's smooth scroll. Otherwise a
      // queued scroll event can dismiss a context menu just opened by the user.
      if (event.type === 'pointerdown' || event.type === 'keydown') {
        container.scrollTo({ top: container.scrollTop, behavior: 'instant' });
      }
      programmaticScrollRef.current = false;
      if (programmaticScrollTimerRef.current != null) {
        window.clearTimeout(programmaticScrollTimerRef.current);
        programmaticScrollTimerRef.current = null;
      }
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    container.addEventListener('wheel', cancelProgrammaticScroll, { passive: true });
    container.addEventListener('touchstart', cancelProgrammaticScroll, { passive: true });
    container.addEventListener('pointerdown', cancelProgrammaticScroll, { passive: true });
    container.addEventListener('keydown', cancelProgrammaticScroll);
    return () => {
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('wheel', cancelProgrammaticScroll);
      container.removeEventListener('touchstart', cancelProgrammaticScroll);
      container.removeEventListener('pointerdown', cancelProgrammaticScroll);
      container.removeEventListener('keydown', cancelProgrammaticScroll);
      if (scrollIdleTimerRef.current != null) window.clearTimeout(scrollIdleTimerRef.current);
    };
  }, [groups, selectedKey, onSelectDate]);

  return (
    <div ref={containerRef} className="agenda-view" aria-label="日程列表">
      {groups.map((group, index) => {
        const isToday = group.key === todayKey;
        const isSelected = group.key === selectedKey;
        const monthChanged = index === 0 || groups[index - 1].date.getMonth() !== group.date.getMonth();
        const { systemItems } = group;
        return (
          <section
            key={group.key}
            data-agenda-date={group.key}
            className={`agenda-day${isToday ? ' today' : ''}${isSelected ? ' selected' : ''}`}
          >
            {monthChanged && <div className="agenda-month-divider">{group.date.getFullYear()}年{group.date.getMonth() + 1}月</div>}
            <button type="button" className="agenda-date-column" onClick={() => onSelectDate(group.date)}>
              <span className="agenda-date-number"><b>{group.date.getDate()}</b><small>/{group.date.getMonth() + 1}</small></span>
              <span className="agenda-date-weekday">{group.date.toLocaleDateString('zh-CN', { weekday: 'short' })}</span>
              {showLunar && <span className="agenda-date-lunar">{group.meta.lunarFullLabel}</span>}
              {isToday && <strong>今天</strong>}
            </button>
            <div className="agenda-day-content">
              {systemItems.map(label => (
                <article key={label} className="agenda-system-item" aria-label={`${label}，系统日历，只读`}>
                  <CalendarDays size={16} />
                  <span>全天</span>
                  <strong>{label}</strong>
                  <em>系统日历</em>
                </article>
              ))}
              {group.schedules.map(schedule => {
                const category = getScheduleCategory(schedule.category);
                const color = category.color;
                const isConflicting = conflictingIds?.has(schedule.id) === true;
                return (
                  <article
                    key={schedule.id}
                    className={`agenda-schedule-card${schedule.is_completed ? ' completed' : ''}`}
                    style={{ '--schedule-color': color } as React.CSSProperties}
                    tabIndex={0}
                    role="button"
                    data-schedule-id={schedule.id}
                    onClick={() => onOpenSchedule(schedule)}
                    onKeyDown={event => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onOpenSchedule(schedule);
                      }
                    }}
                  >
                    <span className="schedule-status-slot agenda-status-slot">
                      <SurfaceButton
                        className="agenda-complete-button"
                        aria-disabled={actions.blocked(schedule.id)}
                        aria-pressed={schedule.is_completed}
                        onClick={event => { event.stopPropagation(); void actions.toggle(schedule); }}
                        aria-label={schedule.is_completed ? '标记未完成' : '标记完成'}
                      >
                        {schedule.is_completed ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                      </SurfaceButton>
                      {isConflicting && <span title="时间冲突" aria-label="时间冲突" className="schedule-conflict-dot">!</span>}
                    </span>
                    <div className="agenda-schedule-time">
                      <Clock3 size={14} />
                      <span>{formatTime(schedule)}</span>
                    </div>
                    <div className="agenda-schedule-main">
                      <strong>{schedule.title}</strong>
                      {(schedule.notes || schedule.location) && (
                        <p>
                          {schedule.location && <span><MapPin size={13} />{schedule.location}</span>}
                          {schedule.notes && <span>{schedule.notes}</span>}
                        </p>
                      )}
                    </div>
                    <span className="agenda-calendar-source">
                      <i style={{ backgroundColor: color }} />
                      {category.name}
                    </span>
                  </article>
                );
              })}
              {systemItems.length === 0 && group.schedules.length === 0 && (
                <div className="agenda-empty-day">这一天暂时没有安排</div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
