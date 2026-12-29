/** Check support before using an account timezone in UI formatters. */
export function isDisplayTimezone(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: value });
    return true;
  } catch { return false; }
}
