import { isDisplayTimezone } from '../utils/display-timezone';
import type { WeeklyFields, WeeklyPreferences } from '../types/weekly-preferences';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { hasFinalJsonStatus, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

const path = '/api/orbit/weekly/preferences';
const inRange = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;

function parse(response: Record<string, unknown>, status: number): WeeklyPreferences {
  const { enabled, weekday, hour, minute, timezone, runnerEnabled, emailRunnerEnabled } = response;
  const invalid = new JsonRequestError('周报设置返回内容不完整，请重新读取。', status);
  if (!hasFinalJsonStatus(response, status) ||
      typeof enabled !== 'boolean' || !inRange(weekday, 6) || !inRange(hour, 23) || !inRange(minute, 59) ||
      !isDisplayTimezone(timezone) || typeof runnerEnabled !== 'boolean' || typeof emailRunnerEnabled !== 'boolean') {
    throw invalid;
  }
  return { enabled, weekday, hour, minute, timezone, runnerEnabled, emailRunnerEnabled };
}

export function sameWeeklySchedule(a: WeeklyFields, b: WeeklyFields) {
  return a.enabled === b.enabled && a.weekday === b.weekday && a.hour === b.hour && a.minute === b.minute;
}

export async function readWeeklyPreferences(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson(path, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '周报设置读取失败',
  });
  return parse(data, status);
}

export async function saveWeeklyPreferences(fetcher: JsonFetcher, values: WeeklyFields) {
  const { enabled, weekday, hour, minute } = values;
  try {
    const { data, status } = await requestJson(path, {
      method: 'PATCH', body: { enabled, weekday, hour, minute }, fetcher,
      signal: AbortSignal.timeout(30_000), fallback: '周报设置保存失败',
    });
    const current = parse(data, status);
    if (!sameWeeklySchedule(current, values)) throw unknownWrite();
    return current;
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite();
  }
}
