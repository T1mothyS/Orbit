import { shiftedDateKey } from './date-key.js';

/** 保留原始时间部分，只移动日历日期。 */
export function shiftScheduleDateValue(value: string, days = 1): string {
  const raw = String(value || '');
  const shifted = shiftedDateKey(raw.slice(0, 10), days);
  if (!shifted) throw new Error('日程日期格式不正确');
  return shifted + raw.slice(10);
}
