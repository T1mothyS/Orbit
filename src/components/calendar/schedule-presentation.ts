import { isValidDateKey, localDateKey, shiftedDateKey } from '../../utils/date-key';
import { parseScheduleDate, scheduleFields } from '../../utils/schedule-time';
import { SCHEDULE_CATEGORY_COLORS, SCHEDULE_CATEGORY_LABELS } from '../../utils/scheduleCategories';

export const CATEGORY_COLORS = SCHEDULE_CATEGORY_COLORS;

export const CATEGORY_LABELS = SCHEDULE_CATEGORY_LABELS;

export const PRIORITY_COLORS: Record<string, { bg: string; border: string; dot: string; label: string }> = {
  high:   { bg: '#FEF2F2', border: '#EF4444', dot: '#EF4444', label: '高优先' },
  medium: { bg: '#FFFBEB', border: '#F59E0B', dot: '#F59E0B', label: '中优先' },
  low:    { bg: '#F0FDF4', border: '#10B981', dot: '#10B981', label: '低优先' },
};

export const WEEKDAY_LABELS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export { localDateKey as toDateKey };

export function parseDateKey(value: string): Date | null {
  if (!isValidDateKey(value) || value.startsWith('0000')) return null;
  const day = parseScheduleDate(value);
  return localDateKey(day) === value ? day : null;
}

export function shiftDateKey(value: string, days: number): string {
  return shiftedDateKey(value, days) ?? value;
}

export function linkedEndTime(date: string, startTime: string, endDate: string, endTime: string) {
  if (`${endDate}T${endTime}` > `${date}T${startTime}`) return { endDate, endTime };
  const [hour, minute] = startTime.split(':').map(Number);
  return { endDate: shiftDateKey(date, hour === 23 ? 1 : 0), endTime: `${String((hour + 1) % 24).padStart(2, '0')}:${String(minute).padStart(2, '0')}` };
}

export function formatScheduleDate(value: string): { date: string; weekday: string; isToday: boolean } {
  const parsed = parseDateKey(value);
  if (!parsed) return { date: '选择日期', weekday: '', isToday: false };
  return {
    date: parsed.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }),
    weekday: WEEKDAY_LABELS[parsed.getDay()],
    isToday: localDateKey(parsed) === localDateKey(new Date()),
  };
}

export function formatTime(isoStr: string): string {
  return scheduleFields(isoStr)?.time ?? '';
}
