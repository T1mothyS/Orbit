import { localDateKey } from '../utils/date-key';
import { scheduleDisplayDate, scheduleOrder } from '../utils/schedule-time';
import { sameScheduleEdit } from '../utils/schedule-changes';
import { useCalendarBrowserReminders } from '../hooks/useCalendarBrowserReminders';
import { endOfMonth, isWithinInterval, startOfMonth } from 'date-fns';
import {
AlertTriangle,
Calendar,
CheckCircle2,
ChevronLeft,ChevronRight,
Circle,
Edit3,
MapPin,
PanelLeftOpen,
Plus,
Trash2,
X
} from 'lucide-react';
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, IconButton, SurfaceButton, useActionConfirmation } from '../ui';
import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { createCalendarSchedule, readCalendar, type ScheduleDraft, type ScheduleSnapshot } from '../services/schedules';
import { CalendarViewSwitch, type ViewMode } from './calendar/CalendarViewSwitch';
import { useCalendarActions, type CalendarActions } from './calendar/useCalendarActions';
import { useScheduleLink } from './calendar/useScheduleLink';
import { CalendarNotice } from './calendar/CalendarNotice';
import { useAuth } from '../hooks/useAuth';
import { getScheduleCategory } from '../utils/scheduleCategories';
import {
buildConflictKey,
CONFLICT_DISMISS_TTL_MS,
getConflictExpiryAt,
getConflictPairs,
isConflictDismissed,
isTimedConflictSchedule,
type ConflictDismissal,
} from '../utils/scheduleConflict';
import { AgendaView } from './calendar/AgendaView';
import { addCalendarDays, calendarSystemItems, getCalendarDayMeta, getPrimaryCalendarLabel, mondayOfWeek } from './calendar/calendarMeta';
import { CATEGORY_COLORS, CATEGORY_LABELS, formatTime, PRIORITY_COLORS, WEEKDAY_LABELS } from './calendar/schedule-presentation';
import type { Schedule } from './calendar/schedule-types';
import { ScheduleContextMenu } from './calendar/ScheduleContextMenu';
import { ScheduleDetailModal } from './calendar/ScheduleDetailModal';
import { ScheduleEditModal } from './calendar/ScheduleEditModal';
import { ScheduleFormModal } from './calendar/ScheduleFormModal';


const EMPTY_SCHEDULES: Schedule[] = [];
const WEEK_DAYS = ['一', '二', '三', '四', '五', '六', '日'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const CONFLICT_DISMISS_STORAGE_KEY = 'calendar-conflict-dismissal-v1';

function isSameDay(a: Date, b: Date): boolean {
  return startOfDay(a).getTime() === startOfDay(b).getTime();
}

// 获取日期的开始时间（本地时区）
function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function getMonthDates(year: number, month: number): Date[] {
  const firstDay = new Date(0);
  firstDay.setFullYear(year, month, 1);
  firstDay.setHours(0, 0, 0, 0);
  const nextMonth = new Date(firstDay);
  nextMonth.setMonth(month + 1, 1);
  nextMonth.setHours(0, 0, 0, 0);
  const weekStart = mondayOfWeek(firstDay);
  const dates: Date[] = [];
  const cur = new Date(weekStart);
  while (cur < nextMonth || dates.length % 7 !== 0) {
    dates.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
    cur.setHours(0, 0, 0, 0);
    if (dates.length > 42) break;
  }
  return dates;
}

function getScheduleHour(s: Schedule): number {
  return Number(formatTime(s.start_time).slice(0, 2));
}

function getScheduleMinute(s: Schedule): number {
  return Number(formatTime(s.start_time).slice(3, 5));
}

function getDurationMinutes(s: Schedule): number {
  if (!s.end_time) return 60;
  const diff = scheduleOrder(s.end_time) - scheduleOrder(s.start_time);
  return Number.isFinite(diff) ? Math.max(30, Math.floor(diff / 60000)) : 60;
}

function scheduleTarget(item: Schedule) {
  const time = item.all_day ? '全天' : formatTime(item.start_time);
  return `${localDateKey(scheduleDisplayDate(item))} ${time} ${item.title}`;
}

function completionLabel(item: Schedule) {
  return `${item.is_completed ? '取消完成' : '标记完成'} ${scheduleTarget(item)}`;
}

// Keep completion and edit buttons separate from opening a card.
function scheduleCard(item: Schedule, open: (schedule: Schedule) => void) {
  return {
    'data-schedule-id': item.id,
    tabIndex: 0,
    role: 'group',
    'aria-label': `查看详情 ${scheduleTarget(item)}`,
    'aria-keyshortcuts': 'Enter Space',
    onClick(event: MouseEvent<HTMLDivElement>) {
      event.stopPropagation();
      open(item);
    },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (event.target !== event.currentTarget || event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (!event.repeat) open(item);
    },
  };
}

function TimedEventCard({ schedule, view, conflict, onClick }: {
  schedule: Schedule;
  view: 'week' | 'month';
  conflict?: boolean;
  onClick: (s: Schedule) => void;
}) {
  const priority = (PRIORITY_COLORS[schedule.priority] || PRIORITY_COLORS.medium).dot;
  const category = getScheduleCategory(schedule.category);
  const month = view === 'month';

  return (
    <div
      {...scheduleCard(schedule, onClick)}
      className={month
        ? 'calendar-timed-event rounded px-1.5 py-0.5 text-xs cursor-pointer truncate mb-0.5 flex items-center gap-1'
        : 'calendar-timed-event relative rounded px-1 py-0.5 cursor-pointer text-xs truncate mb-1 last:mb-0 flex items-center gap-1'}
      data-completed={schedule.is_completed || undefined}
      style={{
        '--calendar-priority': priority,
        '--calendar-tint': priority + (month ? '20' : '22'),
        '--calendar-category': category.color,
      } as CSSProperties}
    >
      {month && <span className="calendar-priority-dot w-1.5 h-1.5 rounded-full flex-shrink-0" />}
      {conflict && <span className="schedule-conflict-overlay" title="时间冲突" aria-label="时间冲突">!</span>}
      <span className="calendar-compact-time">{formatTime(schedule.start_time)}</span>
      <span className="schedule-title-primary schedule-title-compact truncate">{schedule.title}</span>
      <span className="calendar-category-marker rounded px-0.5 flex-shrink-0" title={category.name}>
        <span className="calendar-color-dot" />
      </span>
    </div>
  );
}

// ==================== 日视图 ====================

function DayView({
  now,
  date, schedules, actions, onEdit, onClickSchedule, conflictingIds,
}: {
  now: Date;
  date: Date;
  schedules: Schedule[];
  actions: CalendarActions;
  onEdit: (s: Schedule) => void;
  onClickSchedule: (s: Schedule) => void;
  conflictingIds?: Set<string>;
}) {
  const confirmation = useActionConfirmation();
  const daySchedules = schedules.filter(s => isSameDay(scheduleDisplayDate(s), date));
  // 分离全天事件和待办任务
  const allDayEvents = daySchedules.filter(s => s.all_day && s.type === 'event');
  // 【修复重叠】全天待办只显示在 Banner，有时间待办只显示在时间轴
  const allDayTodos = daySchedules.filter(s => s.all_day && s.type === 'todo');
  // 有时间的日程（只包含事件，不包含待办）
  const timedSchedules = daySchedules.filter(s => !s.all_day && s.type === 'event');
  const timedTodos = daySchedules.filter(s => !s.all_day && s.type === 'todo');

  const currentHour = now.getHours();
  const isToday = isSameDay(date, now);

  // 合并全天事件和全天待办（统一显示在一个Banner中）
  const allDayItems = [
    ...allDayEvents.map(s => ({ ...s, _isEvent: true })),
    ...allDayTodos.map(s => ({ ...s, _isEvent: false }))
  ];

  return (
    <div className="calendar-day-view flex flex-col h-full overflow-hidden">
      {confirmation.dialog}
      {/* 【改进】全天日程悬浮Banner - 统一显示全天事件和全天待办 */}
      {allDayItems.length > 0 && (
        <div
          className="mx-3 mt-3 rounded-xl px-4 py-3 flex-shrink-0 relative overflow-clip"
          style={{
            background: 'linear-gradient(135deg, rgba(59, 130, 246, 0.08) 0%, rgba(139, 92, 246, 0.08) 100%)',
            border: '1px solid rgba(59, 130, 246, 0.2)',
          }}
        >
          {/* 装饰背景 */}
          <div className="absolute top-0 right-0 w-32 h-32 rounded-full opacity-10"
            style={{ background: 'radial-gradient(circle, #3b82f6 0%, transparent 70%)', transform: 'translate(30%, -30%)' }} />
          
          {/* 标题 */}
          <div className="flex items-center gap-2 mb-2">
            <div className="flex items-center gap-1.5">
              <Calendar className="calendar-accent w-4 h-4" />
              <span className="text-xs font-semibold" style={{ color: 'var(--orbit-content-accent)' }}>全天日程</span>
            </div>
            <div className="h-px flex-1" style={{ background: 'linear-gradient(to right, rgba(59,130,246,0.3), transparent)' }} />
          </div>
          
          {/* 全天日程列表 - 横向滚动 */}
          <div className="flex flex-wrap gap-2">
            {allDayItems.map((s: any) => {
              const color = s._isEvent 
                ? (CATEGORY_COLORS[s.category] || '#6B7280')
                : (PRIORITY_COLORS[s.priority]?.dot || '#F59E0B');
              return (
                <div
                  key={s.id}
                  {...scheduleCard(s, onClickSchedule)}
                  className="group px-3 py-1.5 rounded-lg text-xs cursor-pointer transition-transform hover:scale-105 flex items-center gap-1.5"
                  style={{
                    backgroundColor: `${color}15`,
                    border: `1px solid ${color}40`,
                    boxShadow: `0 2px 8px ${color}10`,
                  }}
                  title={`点击查看详情${s.location ? ` · ${s.location}` : ''}`}
                >
                  {/* 待办勾选框 */}
                  {!s._isEvent && (
                    <SurfaceButton
                      aria-label={completionLabel(s)}
                      aria-disabled={actions.blocked(s.id)}
                      onClick={e => { e.stopPropagation(); void actions.toggle(s); }}
                      className="opacity-70 hover:opacity-100 flex-shrink-0 transition-transform hover:scale-110"
                    >
                      {s.is_completed 
                        ? <CheckCircle2 className="calendar-completed w-3.5 h-3.5" />
                        : <Circle className="w-3.5 h-3.5" style={{ color }} />
                      }
                    </SurfaceButton>
                  )}
                  <span 
                    className="schedule-title-primary truncate max-w-[150px]"
                    style={{ color, textDecoration: s.is_completed ? 'line-through' : 'none', opacity: s.is_completed ? 0.6 : 1 }}
                  >
                    {s.title}
                  </span>
                  {/* 地点 */}
                  {s.location && (
                    <span className="text-xs opacity-60 truncate max-w-[80px]" style={{ color }}>
                      <MapPin size={11} />{s.location}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="calendar-time-grid flex-1 overflow-y-auto">
        <div className="relative">
          {HOURS.map(hour => {
            // Conflict notices expire. Keep simultaneous entries independently readable after expiry.
            const hourSchedules = timedSchedules.filter(s => getScheduleHour(s) === hour)
              .sort((a, b) => getScheduleMinute(a) - getScheduleMinute(b));
            const sharedHour = hourSchedules.length > 1;
            // 待办任务显示在对应小时（固定视觉高度，与持续时长无关）
            const hourTodos = timedTodos.filter(s => getScheduleHour(s) === hour);
            // 待办和事件分开显示，不合并
            
            return (
              <div
                key={hour}
                className="flex border-b"
                style={{ borderColor: 'var(--orbit-content-divider)', minHeight: '56px', position: 'relative' }}
              >
                <div
                  className="calendar-axis-label w-14 flex-shrink-0 text-right pr-3 pt-1 text-xs select-none"
                >
                  {String(hour).padStart(2, '0')}:00
                </div>

                {/* 待办区域 - 固定宽度，垂直排列 */}
                {hourTodos.length > 0 && (
                  <div className="flex-shrink-0 w-36 border-r pr-1 flex flex-col gap-1 py-0.5" 
                    style={{ borderColor: 'var(--orbit-content-divider)' }}>
                    {hourTodos.map(s => {
                      const pColor = PRIORITY_COLORS[s.priority] || PRIORITY_COLORS.medium;
                      const isConflicting = conflictingIds?.has(s.id) === true;
                      
                      return (
                        <div
                          key={s.id}
                          {...scheduleCard(s, onClickSchedule)}
                          className="calendar-day-todo rounded-lg px-1.5 cursor-pointer overflow-hidden flex-shrink-0"
                          data-completed={s.is_completed || undefined}
                          data-conflict={isConflicting || undefined}
                          style={{
                            '--calendar-priority': pColor.dot,
                            '--calendar-tint': `${pColor.dot}15`,
                            '--calendar-rule': `${pColor.dot}50`,
                          } as CSSProperties}
                        >
                          <div className="calendar-todo-content">
                            <SurfaceButton
                              aria-label={`${s.is_completed ? '标记待办未完成' : '标记待办已完成'} ${scheduleTarget(s)}`}
                              aria-disabled={actions.blocked(s.id)}
                              onClick={e => { e.stopPropagation(); void actions.toggle(s); }}
                              className="calendar-todo-toggle"
                            >
                              {s.is_completed ? <CheckCircle2 size={16} aria-hidden="true" /> : <Circle size={16} aria-hidden="true" />}
                            </SurfaceButton>
                            <span className="schedule-title-primary schedule-title-compact truncate">{s.title}</span>
                            {isConflicting && <span title="时间冲突" role="img" aria-label="时间冲突" className="calendar-todo-conflict">!</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* 事件区域 - 占据剩余空间 */}
                <div className={sharedHour ? "calendar-hour-grid flex-1 relative" : "flex-1 py-1 pr-3 pl-1 relative"}>
                  {isToday && hour === currentHour && (
                    <div
                      className="absolute left-0 right-0 flex items-center z-10"
                      style={{ top: `${(now.getMinutes() / 60) * 100}%` }}
                    >
                      <div className="calendar-now-marker w-2.5 h-2.5 rounded-full flex-shrink-0 -ml-1" />
                      <div className="calendar-now-marker flex-1 h-px" />
                    </div>
                  )}

                  {hourSchedules.map(s => {
                    const durationMin = getDurationMinutes(s);
                    const minuteOffset = Math.round(getScheduleMinute(s) / 60 * 56);

                    // 类别标签配置
                    const catLabel = CATEGORY_LABELS[s.category] || '其他';

                    // 冲突信息
                    const isConflicting = conflictingIds?.has(s.id) || false;
                    // 计算卡片高度
                    const baseHeight = 48;
                    const heightPer30Min = 20;
                    const calculatedHeight = baseHeight + Math.min(durationMin, 120) / 30 * heightPer30Min;
                    const notesLines = durationMin >= 90 ? 3 : durationMin >= 60 ? 2 : 1;

                    return (
                      <div
                        key={s.id}
                        {...scheduleCard(s, onClickSchedule)}
                        className="calendar-day-entry relative rounded-lg px-1 py-0.5 cursor-pointer overflow-hidden group"
                        style={{
                          marginTop: sharedHour ? undefined : minuteOffset,
                          minHeight: '32px',
                          height: `${calculatedHeight}px`,
                          maxHeight: `${Math.max(50, (Math.min(durationMin, 120) / 60) * 60)}px`,
                        }}
                        data-priority={s.priority}
                        data-completed={s.is_completed || undefined}
                        data-conflict={isConflicting || undefined}
                      >
                        <div className="flex items-start justify-between h-full overflow-hidden">
                          <div className="calendar-day-summary min-w-0 flex-1 overflow-hidden">
                            <div className="calendar-day-title text-xs font-semibold truncate flex items-center gap-0.5">
                              {isConflicting && (
                                <span data-conflict-marker role="img" aria-label="时间冲突" title="时间冲突">!</span>
                              )}
                              {s.is_completed && <span className="text-green-500">✓</span>}
                              <span className="calendar-day-meta calendar-day-time">{formatTime(s.start_time)}</span>
                              <span className="calendar-day-meta calendar-day-category">{catLabel}</span>
                              <span className="schedule-title-primary schedule-title-compact truncate">{s.title}</span>
                            </div>
                            {s.location && (
                              <div className="calendar-day-location text-xs truncate flex items-center gap-0.5">
                                <MapPin className="w-2 h-2 flex-shrink-0" />
                                <span className="truncate">{s.location}</span>
                              </div>
                            )}
                            {s.notes && (
                              <div 
                                className={`text-xs opacity-75 line-clamp-${notesLines} flex items-start gap-0.5`} 
                                style={{ color: s.is_completed ? '#9CA3AF' : 'var(--orbit-content-secondary)' }}
                              >
                                <span className="flex-shrink-0">备注</span>
                                <span className="truncate">{s.notes}</span>
                              </div>
                            )}
                          </div>
                          <div className="calendar-entry-actions">
                            <IconButton label={`编辑日程 ${scheduleTarget(s)}`} variant="quiet" shape="circle"
                              onClick={e => { e.stopPropagation(); onEdit(s); }}>
                              <Edit3 aria-hidden="true" />
                            </IconButton>
                            <IconButton label={`删除日程 ${scheduleTarget(s)}`} variant="quiet" shape="circle" tone="danger" disabled={actions.blocked(s.id)}
                              onClick={e => {
                                e.stopPropagation();
                                void confirmation.run({ title: '删除日程？', description: `确定删除“${s.title}”吗？删除后无法撤销。`, confirmLabel: '删除日程' }, () => actions.remove(s));
                              }}>
                              <Trash2 aria-hidden="true" />
                            </IconButton>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ==================== 周视图 ====================

function dayLabel(date: Date) {
  return `查看 ${localDateKey(date).replace(/-/g, '/')} 周${WEEK_DAYS[(date.getDay() + 6) % 7]}`;
}

function WeekView({
  today,
  weekStart, schedules, actions, onClickSchedule, onClickDay, conflictingIds, showLunar, showFestivals,
}: {
  today: Date;
  weekStart: Date;
  schedules: Schedule[];
  actions: CalendarActions;
  onClickSchedule: (s: Schedule) => void;
  onClickDay: (d: Date) => void;
  conflictingIds?: Set<string>;
  showLunar?: boolean;
  showFestivals?: boolean;
}) {
  const days = Array.from({ length: 7 }, (_, i) => addCalendarDays(weekStart, i));

  // 计算每天的全天事件、全天待办、有时间待办（只计算未完成的）
  const getDayAllDayEvents = (day: Date) => schedules.filter(s => s.all_day && s.type === 'event' && isSameDay(scheduleDisplayDate(s), day));
  const getDayAllDayTodos = (day: Date) => schedules.filter(s => s.all_day && s.type === 'todo' && !s.is_completed && isSameDay(scheduleDisplayDate(s), day));
  const getDayTimedTodos = (day: Date) => schedules.filter(s => !s.all_day && s.type === 'todo' && !s.is_completed && isSameDay(scheduleDisplayDate(s), day));
  const getDayAllItems = (day: Date) => [
    ...getDayAllDayEvents(day).map(s => ({ ...s, _isAllDay: true })),
    ...getDayAllDayTodos(day).map(s => ({ ...s, _isAllDay: true }))
  ];

  return (
    <div className="calendar-week-view flex flex-col h-full overflow-hidden">
      {/* 周头部 */}
      <div className="flex flex-shrink-0" style={{ borderBottom: '1px solid var(--orbit-content-divider)' }}>
        <div className="w-14 flex-shrink-0" />
        {days.map((day, i) => {
          const isToday = isSameDay(day, today);
          const todoCount = getDayTimedTodos(day).length; // 只显示待办的红点
          const dayMetaLabel = getPrimaryCalendarLabel(day, showLunar, showFestivals);
          return (
            <SurfaceButton
              key={i}
              className="calendar-open-day flex-1 m-1 py-1"
              aria-current={isToday ? 'date' : undefined}
              aria-label={[dayLabel(day), dayMetaLabel, todoCount ? `${todoCount} 项定时待办` : ''].filter(Boolean).join(' ')}
              onClick={() => onClickDay(day)}
            >
              <span className="block text-xs mb-1" style={{ color: 'var(--orbit-content-secondary)' }}>周{WEEK_DAYS[i]}</span>
              <span className="calendar-day-number w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold mx-auto relative">
                {day.getDate()}
                {todoCount > 0 && (
                  <span className="calendar-count-dot absolute -top-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center text-xs">
                    {todoCount}
                  </span>
                )}
              </span>
              {dayMetaLabel && <span className="calendar-cell-meta block">{dayMetaLabel}</span>}
            </SurfaceButton>
          );
        })}
      </div>

      {/* 【改进】全天事件+全天待办悬浮Banner行 */}
      <div className="flex flex-shrink-0 border-b relative overflow-hidden" style={{ 
        borderColor: 'rgba(59, 130, 246, 0.2)', 
        minHeight: '36px', 
        background: 'linear-gradient(135deg, rgba(59, 130, 246, 0.05) 0%, rgba(139, 92, 246, 0.05) 100%)'
      }}>
        <div className="calendar-accent w-14 flex-shrink-0 text-right pr-3 pt-1 text-xs select-none flex items-center justify-end">
          <Calendar className="w-3 h-3 mr-1" />
          <span className="font-medium">全天</span>
        </div>
        {days.map((day, di) => {
          const allDayItems = getDayAllItems(day);
          return (
            <div
              key={di}
              className="min-w-0 flex-1 border-l p-1 min-h-[36px]"
              style={{ borderColor: 'rgba(59, 130, 246, 0.1)' }}
            >
              {allDayItems.map(item => {
                const isTodo = item.type === 'todo';
                const color = isTodo 
                  ? (PRIORITY_COLORS[item.priority]?.dot || '#F59E0B')
                  : (CATEGORY_COLORS[item.category] || '#6B7280');
                return (
                  <div
                    key={item.id}
                    {...scheduleCard(item, onClickSchedule)}
                    data-calendar-todo={isTodo || undefined}
                    className="rounded-md px-1.5 py-0.5 cursor-pointer text-xs truncate mb-1 last:mb-0 flex items-center gap-1"
                    style={{
                      backgroundColor: `${color}18`,
                      color: color,
                      border: `1px solid ${color}35`,
                      boxShadow: `0 1px 4px ${color}08`,
                    }}
                    title={`点击查看详情${item.location ? ` · ${item.location}` : ''}`}
                  >
                    {isTodo && (
                      <SurfaceButton
                        aria-label={completionLabel(item)}
                        aria-disabled={actions.blocked(item.id)}
                        onClick={e => { e.stopPropagation(); void actions.toggle(item); }}
                        className="flex-shrink-0"
                      >
                        {item.is_completed ? <CheckCircle2 className="w-3 h-3" /> : <Circle className="w-3 h-3" />}
                      </SurfaceButton>
                    )}
                    <span className="schedule-title-primary schedule-title-compact truncate">{item.title}</span>
                  </div>
                );
              })}
              {/* 无全天日程时显示占位提示 */}
              {allDayItems.length === 0 && (
                <div className="h-5" />
              )}
            </div>
          );
        })}
      </div>

      {/* 有时间待办行 */}
      <div className="flex flex-shrink-0 border-b" style={{ borderColor: 'var(--orbit-content-divider)', minHeight: '32px' }}>
        <div className="calendar-axis-label w-14 flex-shrink-0 text-right pr-3 pt-1 text-xs select-none flex items-center justify-end">
          <CheckCircle2 className="w-3 h-3 mr-1" />
          待办
        </div>
        {days.map((day, di) => {
          const timedTodos = getDayTimedTodos(day);
          return (
            <div
              key={di}
              className="min-w-0 flex-1 border-l p-1"
              style={{ borderColor: 'var(--orbit-content-divider)' }}
            >
              {timedTodos.map(s => (
                <div
                  key={s.id}
                  {...scheduleCard(s, onClickSchedule)}
                  data-calendar-todo
                  className="rounded px-1 py-0.5 cursor-pointer text-xs truncate mb-1 last:mb-0 flex items-center gap-1"
                  style={{
                    backgroundColor: `${PRIORITY_COLORS[s.priority]?.dot || '#F59E0B'}15`,
                    color: PRIORITY_COLORS[s.priority]?.dot || '#F59E0B',
                  }}
                >
                  <span className="schedule-status-slot compact">
                    <SurfaceButton
                      aria-label={completionLabel(s)}
                      aria-disabled={actions.blocked(s.id)}
                      onClick={e => { e.stopPropagation(); void actions.toggle(s); }}
                      className="flex-shrink-0"
                    >
                      {s.is_completed ? <CheckCircle2 className="w-3 h-3" /> : <Circle className="w-3 h-3" />}
                    </SurfaceButton>
                    {conflictingIds?.has(s.id) && <span title="时间冲突" aria-label="时间冲突" className="schedule-conflict-dot">!</span>}
                  </span>
                  <span className="calendar-compact-time">{formatTime(s.start_time)}</span>
                  <span className="schedule-title-primary schedule-title-compact truncate">{s.title}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>

      <div className="calendar-time-grid flex-1 overflow-y-auto">
        <div className="relative">
          {HOURS.map(hour => (
            <div
              key={hour}
              className="flex"
              style={{ borderBottom: '1px solid var(--orbit-content-divider)', minHeight: '48px' }}
            >
              <div
                className="calendar-axis-label w-14 flex-shrink-0 text-right pr-3 pt-1 text-xs select-none"
              >
                {String(hour).padStart(2, '0')}:00
              </div>
              {days.map((day, di) => {
                const daySchedules = schedules.filter(
                  s => !s.all_day && s.type === 'event' && isSameDay(scheduleDisplayDate(s), day)
                    && getScheduleHour(s) === hour
                );
                return (
                  <div
                    key={di}
                    className="min-w-0 flex-1 border-l p-1"
                    style={{ borderColor: 'var(--orbit-content-divider)' }}
                  >
                    {daySchedules.map(s => (
                      <TimedEventCard key={s.id} schedule={s} view="week"
                        conflict={conflictingIds?.has(s.id)} onClick={onClickSchedule} />
                    ))}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ==================== 月视图 ====================

function MonthView({
  today,
  year, month, schedules, selectedDate, onSelectDate, actions, onClickSchedule, conflictingIds, showLunar, showFestivals,
}: {
  today: Date;
  year: number;
  month: number;
  schedules: Schedule[];
  selectedDate: Date;
  onSelectDate: (d: Date) => void;
  actions: CalendarActions;
  onClickSchedule: (s: Schedule) => void;
  conflictingIds?: Set<string>;
  showLunar?: boolean;
  showFestivals?: boolean;
}) {
  const dates = getMonthDates(year, month);

  // 计算每天的全天事件、全天待办、有时间待办（只计算未完成的）
  const getDayAllDayEvents = (day: Date) => schedules.filter(s => s.all_day && s.type === 'event' && isSameDay(scheduleDisplayDate(s), day));
  const getDayAllDayTodos = (day: Date) => schedules.filter(s => s.all_day && s.type === 'todo' && !s.is_completed && isSameDay(scheduleDisplayDate(s), day));
  const getDayTimedTodos = (day: Date) => schedules.filter(s => !s.all_day && s.type === 'todo' && !s.is_completed && isSameDay(scheduleDisplayDate(s), day));
  const getDayTimedEvents = (day: Date) => schedules.filter(s => !s.all_day && s.type === 'event' && isSameDay(scheduleDisplayDate(s), day));
  const getDayAllItems = (day: Date) => [
    ...getDayAllDayEvents(day),
    ...getDayAllDayTodos(day)
  ];

  return (
    <div className="calendar-month-view h-full overflow-auto px-2 pb-4">
      <div className="grid grid-cols-7 mb-1 sticky top-0 pt-2 z-10" style={{ backgroundColor: 'var(--orbit-content-surface)' }}>
        {WEEK_DAYS.map(d => (
          <div key={d} className="text-center text-xs py-1 font-medium" style={{ color: 'var(--orbit-content-secondary)' }}>
            周{d}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {dates.map((date, i) => {
          const isCurrentMonth = date.getMonth() === month;
          const isToday = isSameDay(date, today);
          const isSelected = isSameDay(date, selectedDate);
          const allDayItems = getDayAllItems(date);
          const timedTodos = getDayTimedTodos(date);
          const timedEvents = getDayTimedEvents(date);
          const maxShow = 2;
          const dayMetaLabel = getPrimaryCalendarLabel(date, showLunar, showFestivals);

          return (
            <div
              key={i}
              className="calendar-month-cell min-h-[100px] rounded-xl p-1 cursor-pointer transition-shadow hover:shadow-sm"
              data-today={isToday || undefined}
              data-selected={isSelected || undefined}
              onClick={() => onSelectDate(date)}
            >
              <SurfaceButton className="calendar-open-day w-full"
                aria-current={isToday ? 'date' : undefined}
                aria-label={[dayLabel(date), dayMetaLabel, isSelected ? '已选' : ''].filter(Boolean).join(' ')}
                onClick={event => { event.stopPropagation(); onSelectDate(date); }}>
                <span className="calendar-day-number text-xs font-semibold mb-1 h-6 rounded-full inline-flex items-center justify-center"
                  data-adjacent={!isCurrentMonth || undefined}>
                  {isCurrentMonth ? date.getDate() : `${date.getMonth() + 1}/${date.getDate()}`}
                </span>
                {dayMetaLabel && <span className="calendar-cell-meta month block">{dayMetaLabel}</span>}
              </SurfaceButton>

              {/* 【改进】全天事件+全天待办悬浮Banner区域 */}
              {allDayItems.length > 0 && (
                <div className="mb-1 rounded-md px-0.5 py-1" style={{
                  background: 'linear-gradient(135deg, rgba(59, 130, 246, 0.12) 0%, rgba(139, 92, 246, 0.12) 100%)',
                  border: '1px solid rgba(59, 130, 246, 0.15)',
                }}>
                  {allDayItems.slice(0, 2).map(item => {
                    const isTodo = item.type === 'todo';
                    const color = isTodo 
                      ? (PRIORITY_COLORS[item.priority]?.dot || '#F59E0B')
                      : (CATEGORY_COLORS[item.category] || '#6B7280');
                    return (
                      <div
                        key={item.id}
                        {...scheduleCard(item, onClickSchedule)}
                        data-calendar-todo={isTodo || undefined}
                        className="rounded px-1 py-0.5 text-xs truncate cursor-pointer flex items-center gap-0.5"
                        style={{
                          backgroundColor: `${color}20`,
                          color: color,
                          border: `1px solid ${color}35`,
                        }}
                        title={item.title}
                      >
                        {isTodo && (
                          <SurfaceButton
                            aria-label={completionLabel(item)}
                            aria-disabled={actions.blocked(item.id)}
                            onClick={e => { e.stopPropagation(); void actions.toggle(item); }}
                            className="flex-shrink-0"
                          >
                            {item.is_completed ? <CheckCircle2 className="w-2.5 h-2.5" /> : <Circle className="w-2.5 h-2.5" />}
                          </SurfaceButton>
                        )}
                        <span className="schedule-title-primary schedule-title-compact truncate">{item.title}</span>
                      </div>
                    );
                  })}
                  {allDayItems.length > 2 && (
                    <div className="calendar-accent text-xs px-1 font-medium">
                      +{allDayItems.length - 2}个全天日程
                    </div>
                  )}
                </div>
              )}

              {/* 有时间待办区域 */}
              {timedTodos.length > 0 && (
                <div className="mb-1">
                  {timedTodos.slice(0, 1).map(s => {
                    const isConflicting = conflictingIds?.has(s.id) === true;
                    return (
                      <div
                        key={s.id}
                        {...scheduleCard(s, onClickSchedule)}
                        data-calendar-todo
                        className="rounded px-1 py-0.5 text-xs truncate cursor-pointer flex items-center gap-0.5"
                        style={{
                          backgroundColor: `${PRIORITY_COLORS[s.priority]?.dot || '#F59E0B'}15`,
                          color: PRIORITY_COLORS[s.priority]?.dot || '#F59E0B',
                          border: isConflicting ? '1px solid #EF4444' : '1px solid transparent',
                        }}
                      >
                        <span className="schedule-status-slot compact">
                          <SurfaceButton
                            aria-label={completionLabel(s)}
                            aria-disabled={actions.blocked(s.id)}
                            onClick={e => { e.stopPropagation(); void actions.toggle(s); }}
                            className="flex-shrink-0"
                          >
                            {s.is_completed ? <CheckCircle2 className="w-2.5 h-2.5" /> : <Circle className="w-2.5 h-2.5" />}
                          </SurfaceButton>
                          {isConflicting && <span title="时间冲突" aria-label="时间冲突" className="schedule-conflict-dot">!</span>}
                        </span>
                        <span className="calendar-compact-time calendar-month-time">{formatTime(s.start_time)}</span>
                        <span className="schedule-title-primary schedule-title-compact truncate">{s.title}</span>
                      </div>
                    );
                  })}
                  {timedTodos.length > 1 && (
                    <div className="calendar-axis-label text-xs px-1">
                      +{timedTodos.length - 1}个待办
                    </div>
                  )}
                </div>
              )}

              {/* 有时间的日程 */}
              <div>
                {timedEvents.slice(0, maxShow).map(s => {
                  const isConflicting = conflictingIds?.has(s.id);
                  return (
                    <div key={s.id} className="calendar-chip-conflict-slot flex items-center gap-0.5">
                      {isConflicting && <span className="schedule-conflict-overlay" title="时间冲突" aria-label="时间冲突">!</span>}
                      <TimedEventCard schedule={s} view="month" onClick={onClickSchedule} />
                    </div>
                  );
                })}
                {timedEvents.length > maxShow && (
                  <div className="calendar-axis-label text-xs px-1">
                    +{timedEvents.length - maxShow} 项
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ==================== 主组件 ====================

export interface CalendarViewProps {
  startCreating?: boolean;
  activeCategoryIds?: string[];
  openSchedule: { id: string } | null;
  now: Date;
  selectedDate?: Date;
  onSelectedDateChange?: (date: Date) => void;
  showLunar?: boolean;
  showFestivals?: boolean;
  onOpenRail?: () => void;
  isRailOpen?: boolean;
}

export function CalendarView({
  now,
  startCreating = false,
  activeCategoryIds,
  openSchedule,
  selectedDate,
  onSelectedDateChange,
  showLunar = true,
  showFestivals = true,
  onOpenRail,
  isRailOpen = false,
}: CalendarViewProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('agenda');
  const [currentDate, setCurrentDate] = useState<Date>(selectedDate ?? now);
  const request = usePageRequest();
  const read = useCallback((signal: AbortSignal) => readCalendar(request, signal), [request]);
  const { data, loading, error: loadError, lastRead, load: fetchSchedules, update, isCurrent } = useSnapshotRead(read);
  const schedules = data?.schedules ?? EMPTY_SCHEDULES;
  const focusedEntry = useRef<HTMLElement | null>(null);
  const activeView = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    // Entering a day or completing a todo can remove the focused control.
    // Leave focus alone if the user moved.
    if (focusedEntry.current && !focusedEntry.current.isConnected) {
      focusedEntry.current = null;
      if (document.activeElement === document.body) activeView.current?.focus({ preventScroll: true });
    }
  }, [schedules, viewMode]);
  const accountZone = data?.timezone;
  const setSchedules = useCallback((edit: (rows: Schedule[]) => Schedule[]) => {
    return update(snapshot => ({ ...snapshot, schedules: edit(snapshot.schedules) }));
  }, [update]);
  // A linked item may have been created after the last successful list read.
  const putSchedule = useCallback((saved: Schedule) => {
    const applied = setSchedules(rows => rows.some(row => row.id === saved.id)
      ? rows.map(row => row.id === saved.id ? saved : row)
      : [...rows, saved]);
    if (!applied) return;
    // A menu or read-only detail can open while the row is still waiting.
    // A revision from an earlier detail no longer describes this receipt.
    setSelectedSchedule(detail => detail?.schedule.id === saved.id ? { schedule: saved } : detail);
    setContextMenu(menu => menu?.schedule.id === saved.id ? { ...menu, schedule: saved } : menu);
  }, [setSchedules]);
  const lastUpdate = lastRead ? '上次读取于 ' + lastRead.toLocaleString('zh-CN', { hour12: false }) + '。' : '';
  const { actions, mutating, refresh, unknown, error: mutationError, dismiss } = useCalendarActions({
    request, setSchedules, putSchedule, load: fetchSchedules, lastRead, schedules, isCurrent,
    stale: !!data && (loading || !!loadError),
  });
  const { authHeaders } = useAuth();
  useCalendarBrowserReminders(schedules, authHeaders, accountZone);
  const [showAddModal, setShowAddModal] = useState(startCreating);
  const [selectedSchedule, setSelectedSchedule] = useState<ScheduleSnapshot | null>(null);
  const [editingSchedule, setEditingSchedule] = useState<ScheduleSnapshot | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    schedule: Schedule;
    x: number;
    y: number;
    anchor: HTMLElement | null;
    returnFocus: HTMLElement | null;
  } | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const previousRead = useRef(lastRead);
  useLayoutEffect(() => {
    // A fresh list invalidates read-only overlays for changed items. Drafts
    // have their own conflict handling. The initial list can predate a link.
    if (previousRead.current && previousRead.current !== lastRead) {
      const changed = (row: Schedule) => !schedules.some(item => sameScheduleEdit(item, row)
        && (item.description ?? '') === (row.description ?? ''));
      setContextMenu(menu => menu && changed(menu.schedule) ? null : menu);
      setSelectedSchedule(detail => detail && changed(detail.schedule) ? null : detail);
    }
    previousRead.current = lastRead;
  }, [lastRead, schedules]);
  const [conflictClock, setConflictClock] = useState(() => Date.now());
  const [dismissedConflict, setDismissedConflict] = useState<ConflictDismissal | null>(null);

  const updateCurrentDate = useCallback((date: Date) => {
    const next = new Date(date);
    setCurrentDate(next);
    onSelectedDateChange?.(next);
  }, [onSelectedDateChange]);

  const openLinked = useCallback((entry: ScheduleSnapshot | null) => {
    if (!entry) {
      setSelectedSchedule(null);
      return;
    }
    const { schedule } = entry;
    if (!schedule.is_unscheduled) {
      const date = scheduleDisplayDate(schedule);
      if (Number.isFinite(date.getTime())) updateCurrentDate(date);
    }
    setSelectedSchedule(entry);
  }, [updateCurrentDate]);
  const link = useScheduleLink(request, openSchedule, openLinked,
    showAddModal || !!editingSchedule || !!contextMenu || isRailOpen || mutating);

  const showSchedule = (schedule: Schedule) => {
    link.cancel();
    setSelectedSchedule({ schedule });
  };

  const selectAgendaDate = useCallback((day: Date) => {
    link.cancel();
    updateCurrentDate(day);
  }, [link.cancel, updateCurrentDate]);

  useEffect(() => {
    if (!selectedDate || isSameDay(selectedDate, currentDate)) return;
    setCurrentDate(new Date(selectedDate));
  }, [selectedDate?.getTime()]);

  // 根据左侧六类日程分类过滤
  const visibleSchedules = useMemo(() => ((activeCategoryIds && activeCategoryIds.length > 0)
    ? schedules.filter(s => activeCategoryIds.includes(s.category))
    : schedules).filter(schedule => !schedule.is_unscheduled), [activeCategoryIds, schedules]);

  // 冲突提醒覆盖当前仍有重叠的日程/待办；已经结束的历史冲突由 getConflictPairs 自动排除。
  // 这样跨午夜仍在持续的日程也能参与“今天”的冲突判断。
  const { bannerConflictPairs, bannerConflictingIds, bannerConflictKey, bannerConflictExpiryAt } = useMemo(() => {
    const conflictSchedules = visibleSchedules.filter(isTimedConflictSchedule);
    const conflictPairs = getConflictPairs(conflictSchedules, conflictClock, accountZone);
    const conflictingIds = new Set<string>();
    conflictPairs.forEach(({ a, b }) => {
      conflictingIds.add(a.id);
      conflictingIds.add(b.id);
    });
    return {
      bannerConflictPairs: conflictPairs,
      bannerConflictingIds: conflictingIds,
      bannerConflictKey: buildConflictKey(conflictSchedules, conflictingIds),
      bannerConflictExpiryAt: getConflictExpiryAt(conflictPairs, accountZone),
    };
  }, [conflictClock, visibleSchedules, accountZone]);

  useEffect(() => {
    if (!bannerConflictExpiryAt) return;
    const remaining = bannerConflictExpiryAt - Date.now();
    const delay = Math.min(Math.max(50, remaining + 50), 24 * 60 * 60 * 1000);
    const timer = window.setTimeout(() => setConflictClock(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [bannerConflictExpiryAt, bannerConflictKey]);

  useEffect(() => {
    if (!bannerConflictKey) {
      setDismissedConflict(null);
      return;
    }
    try {
      const stored = window.localStorage.getItem(CONFLICT_DISMISS_STORAGE_KEY);
      const parsed = stored ? JSON.parse(stored) as ConflictDismissal : null;
      if (parsed && isConflictDismissed(parsed, bannerConflictKey)) {
        setDismissedConflict(parsed);
      } else {
        setDismissedConflict(null);
        if (parsed) window.localStorage.removeItem(CONFLICT_DISMISS_STORAGE_KEY);
      }
    } catch {
      setDismissedConflict(null);
    }
  }, [bannerConflictKey]);

  useEffect(() => {
    if (!bannerConflictKey || !dismissedConflict || dismissedConflict.key !== bannerConflictKey) return;
    const remaining = CONFLICT_DISMISS_TTL_MS - (Date.now() - dismissedConflict.dismissedAt);
    if (remaining <= 0) {
      setDismissedConflict(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setDismissedConflict(null);
      try { window.localStorage.removeItem(CONFLICT_DISMISS_STORAGE_KEY); } catch {}
    }, remaining + 50);
    return () => window.clearTimeout(timer);
  }, [bannerConflictKey, dismissedConflict]);

  const showConflictBanner = bannerConflictPairs.length > 0 && !isConflictDismissed(dismissedConflict, bannerConflictKey);

  const dismissConflict = () => {
    if (!bannerConflictKey) return;
    const dismissal: ConflictDismissal = { key: bannerConflictKey, dismissedAt: Date.now() };
    setDismissedConflict(dismissal);
    activeView.current?.focus({ preventScroll: true });
    try { window.localStorage.setItem(CONFLICT_DISMISS_STORAGE_KEY, JSON.stringify(dismissal)); } catch {}
  };

  const navigatePrev = () => {
    link.cancel();
    const d = new Date(currentDate);
    if (viewMode === 'agenda' || viewMode === 'day') d.setDate(d.getDate() - 1);
    else if (viewMode === 'week') d.setDate(d.getDate() - 7);
    else d.setMonth(d.getMonth() - 1, 1);
    updateCurrentDate(d);
    setContextMenu(null);
  };

  const navigateNext = () => {
    link.cancel();
    const d = new Date(currentDate);
    if (viewMode === 'agenda' || viewMode === 'day') d.setDate(d.getDate() + 1);
    else if (viewMode === 'week') d.setDate(d.getDate() + 7);
    else d.setMonth(d.getMonth() + 1, 1);
    updateCurrentDate(d);
    setContextMenu(null);
  };

  const goToday = () => {
    link.cancel();
    updateCurrentDate(new Date());
    setContextMenu(null);
  };

  const weekStart = mondayOfWeek(currentDate);
  const nextMonday = addCalendarDays(weekStart, 7);
  const inSelectedWeek = (schedule: Schedule) => {
    const day = scheduleDisplayDate(schedule);
    return day >= weekStart && day < nextMonday;
  };

  const headerTitle = (compact = false) => {
    if (viewMode === 'agenda' || viewMode === 'day') {
      if (compact) return `${currentDate.getMonth() + 1}/${currentDate.getDate()} ${currentDate.toLocaleDateString('zh-CN', { weekday: 'short' })}`;
      return currentDate.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
        + ' · ' + WEEKDAY_LABELS[currentDate.getDay()];
    }
    if (viewMode === 'week') {
      const last = addCalendarDays(weekStart, 6);
      if (weekStart.getFullYear() !== last.getFullYear()) {
        return `${localDateKey(weekStart).replace(/-/g, '/')} – ${localDateKey(last).replace(/-/g, '/')}`;
      }
      const label = (date: Date) => compact ? `${date.getMonth() + 1}/${date.getDate()}`
        : date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
      return [label(weekStart), label(last)].join(compact ? '–' : ' - ');
    }
    if (compact) return `${currentDate.getFullYear()}年${currentDate.getMonth() + 1}月`;
    return currentDate.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long' });
  };

  const applySaved = (saved: Schedule) => {
    putSchedule(saved);
    window.dispatchEvent(new Event('orbit:data-change'));
    setEditingSchedule(null);
    setShowAddModal(false);
  };
  const handleAddSchedule = async (form: ScheduleDraft) => {
    applySaved(await createCalendarSchedule(request, form));
  };
  const editRow = (schedule: Schedule) => setEditingSchedule({ schedule });

  const openDay = (day: Date) => {
    link.cancel();
    updateCurrentDate(day);
    setViewMode('day');
  };

  // 判断是否为今天
  const isToday = isSameDay(currentDate, now);
  
  // 根据视图模式计算待办数量
  const getTodoCount = () => {
    const openTodo = (s: Schedule) => s.type === 'todo' && !s.is_completed;
    
    if (viewMode === 'day') {
      // 日视图：只有当天是今天时才显示
      if (!isToday) return null;
      const count = visibleSchedules.filter(s => openTodo(s) && isSameDay(scheduleDisplayDate(s), now)).length;
      return count > 0 ? { label: '今日待办', count } : null;
    } else if (viewMode === 'week') {
      // 周视图：显示当周的待办数量
      const count = visibleSchedules.filter(s => openTodo(s) && inSelectedWeek(s)).length;
      return count > 0 ? { label: '本周待办', count } : null;
    } else {
      // 月视图与日程列表显示选中月份的待办数量
      const monthStart = startOfMonth(currentDate);
      const monthEnd = endOfMonth(currentDate);
      const count = visibleSchedules.filter(s => openTodo(s) && isWithinInterval(scheduleDisplayDate(s), { start: monthStart, end: monthEnd })).length;
      return count > 0 ? { label: '本月待办', count } : null;
    }
  };
  
  const todoInfo = getTodoCount();

  return (
    <div
      className="calendar-v2-root flex flex-col h-full overflow-hidden"
      style={{ backgroundColor: 'var(--orbit-content-surface)' }}
      onFocusCapture={event => {
        focusedEntry.current = event.target.closest('[data-schedule-id], .calendar-open-day');
        if (event.target.matches('.calendar-open-day:focus-visible')) {
          event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }}
      onContextMenuCapture={event => {
        const card = (event.target as HTMLElement).closest<HTMLElement>('[data-schedule-id]');
        const schedule = card ? schedules.find(item => item.id === card.dataset.scheduleId) : null;
        if (!schedule || !card) return;
        event.preventDefault();
        const focused = document.activeElement;
        const returnFocus = focused instanceof HTMLElement && card.contains(focused) ? focused : card;
        setContextMenu({ schedule, x: event.clientX, y: event.clientY, anchor: card, returnFocus });
      }}
      onKeyDownCapture={event => {
        const focused = event.target as HTMLElement;
        if (event.repeat && event.key === 'Enter' && focused.closest('[data-schedule-id], .schedule-context-menu')) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (!((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu')) return;
        const card = focused.closest<HTMLElement>('[data-schedule-id]');
        const schedule = card ? schedules.find(item => item.id === card.dataset.scheduleId) : null;
        if (!schedule || !card) return;
        event.preventDefault();
        const rect = card.getBoundingClientRect();
        setContextMenu({ schedule, x: rect.left + 28, y: rect.top + 28, anchor: card, returnFocus: focused });
      }}
    >
      {/* 顶部工具栏 */}
      <div
        className="calendar-toolbar flex items-center justify-between px-4 py-3 flex-shrink-0"
        style={{ borderBottom: '1px solid var(--orbit-content-divider)' }}
      >
        <div className="calendar-toolbar-primary flex items-center gap-2">
          {onOpenRail && <IconButton label="打开日历侧栏" onClick={onOpenRail} className="calendar-rail-trigger" variant="quiet" aria-haspopup="dialog" aria-controls={isRailOpen ? 'schedule-navigation-rail' : undefined} aria-expanded={isRailOpen}><PanelLeftOpen size={18}/></IconButton>}
          <Button onClick={goToday} variant="quiet" className="calendar-go-today" aria-label="回到今天"><span className="calendar-go-today-full">回到今天</span><span className="calendar-go-today-compact" aria-hidden="true">今天</span></Button>
          <IconButton onClick={navigatePrev} label={viewMode === 'week' ? '上一周' : viewMode === 'month' ? '上一月' : '上一天'} variant="quiet"><ChevronLeft size={18}/></IconButton>
          <IconButton onClick={navigateNext} label={viewMode === 'week' ? '下一周' : viewMode === 'month' ? '下一月' : '下一天'} variant="quiet"><ChevronRight size={18}/></IconButton>
          <span className="calendar-toolbar-date calendar-toolbar-date-full" style={{ color: 'var(--orbit-content-text)' }}>
            {headerTitle()}
          </span>
          <span className="calendar-toolbar-date calendar-toolbar-date-compact" style={{ color: 'var(--orbit-content-text)' }}>
            {headerTitle(true)}
          </span>
          {(viewMode === 'agenda' || viewMode === 'day') && isToday && <span className="calendar-today-badge">今天</span>}
          {(showLunar || showFestivals) && (() => {
            const meta = getCalendarDayMeta(currentDate);
            const label = [showLunar ? meta.lunarFullLabel : '', calendarSystemItems(meta, showLunar, showFestivals)[0]].filter(Boolean).join(' · ');
            return label ? <span className="calendar-toolbar-meta">{label}</span> : null;
          })()}
          {todoInfo && (
            <span className="calendar-count calendar-toolbar-todo text-xs px-2 py-0.5 rounded-full">
              {todoInfo.label} {todoInfo.count} 项
            </span>
          )}
        </div>

        <div className="calendar-toolbar-actions flex items-center gap-2">
          <CalendarViewSwitch value={viewMode} active={activeView}
            onChange={mode => { link.cancel(); setViewMode(mode); }} />

          <Button onClick={() => setShowAddModal(true)} variant="primary" className="calendar-add-button" aria-label="添加日程" leadingIcon={<Plus size={16} aria-hidden="true"/>}>添加日程</Button>
        </div>
      </div>

      {/* 冲突检测警告 */}
            {/* 冲突Banner提醒 */}
            {showConflictBanner && (
              <div
                className="calendar-conflict-banner flex items-center gap-2 px-4 py-2 flex-shrink-0 text-xs"
              >
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span className="font-semibold">
                  {bannerConflictingIds.size} 个事项存在时间冲突
                </span>
                <span className="calendar-conflict-summary">
                  {bannerConflictPairs.slice(0, 3).map(({ a, b }, i) => (
                    <span key={i}>
                      「{a.title}」与「{b.title}」
                      {i < Math.min(bannerConflictPairs.length, 3) - 1 && '、'}
                    </span>
                  ))}
                  {bannerConflictPairs.length > 3 && ` 等${bannerConflictPairs.length}组`}
                </span>
                <button
                  type="button"
                  className="calendar-conflict-dismiss"
                  onClick={dismissConflict}
                  aria-label="关闭冲突提醒"
                  title="关闭提醒，4小时后可再次出现"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
      {link.loading && <CalendarNotice status dismiss={link.cancel}>正在打开日程…</CalendarNotice>}
      {link.error && <CalendarNotice label="重新打开" retry={link.retry} dismiss={link.cancel}>
        {link.error}
      </CalendarNotice>}
      {loadError && <CalendarNotice busy={mutating} retry={fetchSchedules}>
        {unknown && '操作结果尚未确认。'}{loadError} {lastUpdate}
      </CalendarNotice>}
      {mutationError && <CalendarNotice busy={loading || mutating} dismiss={dismiss}
        retry={loadError ? undefined : () => { dismiss(); void fetchSchedules(); }}>
        {mutationError}
      </CalendarNotice>}
      {mutating && <CalendarNotice status>正在更新事项…</CalendarNotice>}
      {loading && data && <CalendarNotice status>正在刷新日程… {lastUpdate}</CalendarNotice>}
      {(viewMode === 'week' || viewMode === 'month') && <p className="calendar-horizontal-hint" id="calendar-horizontal-hint">左右滑动查看完整一周；键盘聚焦日历后可横向滚动。</p>}
      {/* 日程内容区 */}
      <div className={`calendar-content-viewport calendar-content-${viewMode} flex-1 overflow-hidden`} tabIndex={viewMode === 'week' || viewMode === 'month' ? 0 : undefined} role={viewMode === 'week' || viewMode === 'month' ? 'region' : undefined} aria-label={viewMode === 'week' || viewMode === 'month' ? '可横向滚动的日历' : undefined}>
        {!data ? loading && (
          <div className="flex items-center justify-center h-full" role="status">正在加载日程…</div>
        ) : (
          (() => {
            if (viewMode === 'agenda') {
              return (
                <AgendaView
                  now={now}
                  schedules={visibleSchedules}
                  selectedDate={currentDate}
                  showLunar={showLunar}
                  showFestivals={showFestivals}
                  onSelectDate={selectAgendaDate}
                  onOpenSchedule={showSchedule}
                  actions={actions}
                  conflictingIds={bannerConflictingIds}
                />
              );
            }

            // A conflict can cross a device day. Its marker never changes the space for an entry.
            const conflictingIds = bannerConflictingIds;
            if (viewMode === 'day') {
              return (
                <DayView
                  now={now}
                  date={currentDate}
                  schedules={visibleSchedules}
                  actions={actions}
                  onEdit={editRow}
                  onClickSchedule={showSchedule}
                  conflictingIds={conflictingIds}
                />
              );
            } else if (viewMode === 'week') {
              return (
                <WeekView
                  today={now}
                  weekStart={weekStart}
                  schedules={visibleSchedules}
                  actions={actions}
                  onClickSchedule={showSchedule}
                  onClickDay={openDay}
                  conflictingIds={conflictingIds}
                  showLunar={showLunar}
                  showFestivals={showFestivals}
                />
              );
            } else {
              return (
                <MonthView
                  today={now}
                  year={currentDate.getFullYear()}
                  month={currentDate.getMonth()}
                  schedules={visibleSchedules}
                  selectedDate={currentDate}
                  onSelectDate={openDay}
                  actions={actions}
                  onClickSchedule={showSchedule}
                  conflictingIds={conflictingIds}
                  showLunar={showLunar}
                  showFestivals={showFestivals}
                />
              );
            }
          })()
        )}
      </div>

      {/* 新增日程弹窗 */}
      {showAddModal && (
        <ScheduleFormModal
          defaultDate={currentDate}
          onSave={handleAddSchedule}
          onVerified={() => void fetchSchedules()}
          onClose={() => setShowAddModal(false)}
          defaultCategory={activeCategoryIds?.length === 1 ? activeCategoryIds[0] : undefined}
        />
      )}

      {/* 编辑日程弹窗 */}
      {editingSchedule && (
        <ScheduleEditModal key={editingSchedule.schedule.id} entry={editingSchedule} request={request}
          accountTimezone={accountZone} onSaved={applySaved} onClose={reason => {
            setEditingSchedule(null);
            if (reason) void refresh(reason === 'unknown');
          }} />
      )}

      {/* 日程详情弹窗 */}
      {selectedSchedule && !editingSchedule && (
        <ScheduleDetailModal
          schedule={selectedSchedule.schedule}
          onClose={() => setSelectedSchedule(null)}
          actionsDisabled={actions.blocked(selectedSchedule.schedule.id)}
          onDelete={() => actions.remove(selectedSchedule.schedule)}
          onToggle={() => actions.toggle(selectedSchedule.schedule, 'overlay')}
          onEdit={() => { setEditingSchedule(selectedSchedule); setSelectedSchedule(null); }}
        />
      )}

      {contextMenu && (
        <ScheduleContextMenu
          schedule={contextMenu.schedule}
          x={contextMenu.x}
          y={contextMenu.y}
          anchor={contextMenu.anchor}
          returnFocus={contextMenu.returnFocus}
          onClose={closeContextMenu}
          onEdit={editRow}
          actionsDisabled={actions.blocked(contextMenu.schedule.id)}
          onToggle={() => actions.toggle(contextMenu.schedule)}
          onDelete={() => actions.remove(contextMenu.schedule)}
        />
      )}
    </div>
  );
}
