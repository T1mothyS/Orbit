import { useLayoutEffect, useMemo, useRef, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addMonths, startOfMonth } from 'date-fns';
import { IconButton, SurfaceButton } from '../../ui';
import { addCalendarDays, getPrimaryCalendarLabel, mondayOfWeek, toLocalDateKey } from './calendarMeta';

interface MiniMonthCalendarProps {
  now: Date;
  selectedDate: Date;
  cursor: Date;
  setCursor: Dispatch<SetStateAction<Date>>;
  onSelectDate: (date: Date) => void;
  showLunar?: boolean;
  showFestivals?: boolean;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function monthGrid(anchor: Date): Date[] {
  const start = mondayOfWeek(startOfMonth(anchor));
  return Array.from({ length: 42 }, (_, index) => addCalendarDays(start, index));
}

export function MiniMonthCalendar({
  now,
  selectedDate,
  cursor,
  setCursor,
  onSelectDate,
  showLunar = true,
  showFestivals = true,
}: MiniMonthCalendarProps) {
  const grid = useRef<HTMLTableElement>(null);
  const focusDay = useRef(false);
  const dates = useMemo(() => monthGrid(cursor), [cursor]);
  const activeKey = toLocalDateKey(cursor);
  const todayKey = toLocalDateKey(now);
  const selectedKey = toLocalDateKey(selectedDate);
  const title = `${cursor.getFullYear()}年${cursor.getMonth() + 1}月`;

  useLayoutEffect(() => {
    if (!focusDay.current) return;
    focusDay.current = false;
    grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
  }, [activeKey]);

  function move(event: KeyboardEvent, date: Date, index: number) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
    const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
      Home: -index, End: 6 - index }[event.key];
    if (days === undefined) return;
    event.preventDefault();
    const next = addCalendarDays(date, days);
    if (toLocalDateKey(next) === activeKey) return;
    focusDay.current = true;
    setCursor(next);
  }

  return (
    <section className="mini-month" aria-label="迷你月历">
      <header className="mini-month-head">
        <strong aria-live="polite">{title}</strong>
        <div>
          <IconButton variant="quiet" onClick={() => setCursor(value => addMonths(value, -1))} label="上个月">
            <ChevronLeft size={16} aria-hidden="true" />
          </IconButton>
          <IconButton variant="quiet" onClick={() => setCursor(value => addMonths(value, 1))} label="下个月">
            <ChevronRight size={16} aria-hidden="true" />
          </IconButton>
        </div>
      </header>
      <div className="mini-month-body">
        <table ref={grid} role="grid" aria-label={title}>
          <thead><tr className="mini-month-weekdays">
            {WEEKDAYS.map(day => <th scope="col" key={day}><span>周{day}</span></th>)}
          </tr></thead>
          <tbody className="mini-month-grid">
            {Array.from({ length: 6 }, (_, week) => (
              <tr key={week}>{WEEKDAYS.map((name, index) => {
                const date = dates[week * 7 + index];
                const dateKey = toLocalDateKey(date);
                const isToday = dateKey === todayKey;
                const isSelected = dateKey === selectedKey;
                const details = getPrimaryCalendarLabel(date, showLunar, showFestivals);
                const outside = date.getMonth() !== cursor.getMonth();
                return (
                  <td key={name} aria-selected={isSelected}>
                    <SurfaceButton
                      className={`${outside ? 'outside' : ''}${isToday ? ' today' : ''}${isSelected ? ' selected' : ''}`}
                      tabIndex={dateKey === activeKey ? 0 : -1}
                      onKeyDown={event => move(event, date, index)}
                      onClick={() => {
                        focusDay.current = outside;
                        setCursor(date);
                        onSelectDate(date);
                      }}
                      aria-current={isToday ? 'date' : undefined}
                      aria-label={`${date.toLocaleDateString('zh-CN')} 周${name} ${details}`.trim()}
                    >
                      <span>{date.getDate()}</span>
                      {details && <small>{details}</small>}
                    </SurfaceButton>
                  </td>
                );
              })}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
