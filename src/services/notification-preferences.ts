import type { HomeLocation } from '../features/settings/types';
import { isDisplayTimezone } from '../utils/display-timezone';
import { definiteRejection } from '../utils/writeRecovery';
import { checkRequest, hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export type NotificationPreferencesFetcher = JsonFetcher;
const endpoint = '/api/notification-preferences';

const switches = ['enabled', 'emailEnabled', 'reportEmailEnabled', 'inAppEnabled', 'browserEnabled', 'quietHoursEnabled'];
const strings = ['reminderEmail', 'quietStart', 'quietEnd', 'timezone'];
const fields = [...switches, ...strings, 'hour', 'minute', 'homeLocation'];
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function isReminderEmail(value: unknown): boolean {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function hasZoneName(value: unknown): boolean {
  return typeof value === 'string' && Boolean(value) && !/\s/.test(value);
}

function validPreferences(value: unknown, snapshot: boolean): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  // Old PUTs can echo only the fields just written. GET represents an entire view.
  if (snapshot && (!('enabled' in value) || !fields.some(key => key !== 'enabled' && key in value))) return false;
  if (!fields.some(key => key in value)) return false;
  if (switches.some(key => key in value && typeof value[key] !== 'boolean')) return false;
  if (strings.some(key => key in value && typeof value[key] !== 'string')) return false;
  if ('reminderEmail' in value && !isReminderEmail(value.reminderEmail)) return false;
  if ('timezone' in value && !hasZoneName(value.timezone)) return false;
  for (const key of ['quietStart', 'quietEnd']) {
    if (key in value && !clock.test(String(value[key]))) return false;
  }
  for (const [key, limit] of [['hour', 23], ['minute', 59]] as const) {
    const n = value[key];
    if (key in value && !(typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= limit)) return false;
  }
  return value.homeLocation == null || validPlace(value.homeLocation);
}

// Older saved preferences may not include a timezone or regional labels.
type SavedPlace = Pick<HomeLocation, 'name' | 'latitude' | 'longitude'> & Partial<HomeLocation>;

function validPlace(place: unknown): place is SavedPlace {
  return isRecord(place) && typeof place.name === 'string' && Boolean(place.name.trim())
    && (place.admin1 == null || typeof place.admin1 === 'string')
    && (place.country == null || typeof place.country === 'string')
    && (!('timezone' in place) || hasZoneName(place.timezone))
    && typeof place.latitude === 'number' && Math.abs(place.latitude) <= 90
    && typeof place.longitude === 'number' && Math.abs(place.longitude) <= 180;
}

export async function readWeatherLocations(fetcher: JsonFetcher, query: string, signal: AbortSignal): Promise<HomeLocation[]> {
  const { data, status } = await requestJson('/api/weather/locations?q=' + encodeURIComponent(query), {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '地点搜索失败',
  });
  const invalid = new JsonRequestError('地点列表不完整，请重新搜索。', status);
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.locations)) throw invalid;
  return data.locations.map((place: unknown) => {
    if (!validPlace(place) || place.name.trim().length > 100 || !isDisplayTimezone(place.timezone)) throw invalid;
    // Search metadata is not saved. Compare only fields the preference endpoint round-trips.
    return {
      name: place.name.trim(), country: place.country?.trim().slice(0, 100) || null,
      admin1: place.admin1?.trim().slice(0, 100) || null, timezone: place.timezone,
      latitude: place.latitude, longitude: place.longitude,
    };
  });
}

/** An older server may expose fewer fields, but not lose a known field within this session. */
export function checkPreferenceFields(previous: Record<string, unknown> | null, next: Record<string, unknown>) {
  if (previous && fields.some(key => key in previous && !(key in next))) {
    throw new Error('通知设置回读不完整，已保留原设置，请重新读取后核对。');
  }
}

function deadline(signal: AbortSignal | undefined, milliseconds: number) {
  const timeout = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function readNotificationSettings(
  headers: Record<string, string>, fetcher: NotificationPreferencesFetcher, signal?: AbortSignal,
) {
  return requestJson(endpoint, { headers, fetcher, signal: deadline(signal, 15_000) });
}

/** Scope the legacy default to one page and its current request owner.
 * Losing a previously supplied browser switch must never turn alerts on. */
export function createCalendarAlertReader(fetcher: NotificationPreferencesFetcher) {
  let hasChannel = false;
  return async (signal: AbortSignal) => {
    const { data, status } = await readNotificationSettings({}, fetcher, signal);
    checkRequest(fetcher, signal);
    const preference = data.preference;
    if (!hasFinalJsonStatus(data, status) || !isRecord(preference)) return null;
    if ('browserEnabled' in preference) {
      if (typeof preference.browserEnabled !== 'boolean') return null;
      hasChannel = true;
      if (!preference.browserEnabled) return null;
    } else if (hasChannel || !validPreferences(preference, true)) return null;
    if ('timezone' in preference && !isDisplayTimezone(preference.timezone)) return null;
    return { timezone: typeof preference.timezone === 'string' ? preference.timezone : undefined };
  };
}

export async function loadNotificationPreferences(
  headers: Record<string, string>, fetcher: NotificationPreferencesFetcher = fetch, signal?: AbortSignal,
) {
  const { data, status } = await readNotificationSettings(headers, fetcher, signal);
  if (!hasFinalJsonStatus(data, status) || !validPreferences(data.preference, true)) {
    throw new JsonRequestError('服务返回的通知设置格式无效，请重新读取。', status);
  }
  return { ...data, preference: data.preference };
}

export async function saveNotificationPreferences(
  payload: Record<string, unknown>, headers: Record<string, string>,
  fetcher: NotificationPreferencesFetcher = fetch, signal?: AbortSignal,
) {
  const { data, status } = await requestJson(endpoint, { method: 'PUT', body: payload, headers, fetcher, signal: deadline(signal, 30_000) });
  // The write may return database field names. Only the subsequent GET is a UI snapshot.
  if (!hasFinalJsonStatus(data, status) || (data.success !== true && !validPreferences(data.preference, false))) {
    throw new JsonRequestError('服务返回的保存结果格式无效，请重新读取通知设置后核对。', status);
  }
  return data;
}

/** 保存后重新读取服务端状态，避免仅凭 PUT 的响应把未持久化的选择显示为成功。 */
export async function saveAndReloadNotificationPreferences(
  payload: Record<string, unknown>, headers: Record<string, string>,
  fetcher: NotificationPreferencesFetcher = fetch, signal?: AbortSignal,
  // A view that can distinguish an interrupted PUT from an acknowledged one
  // can opt into readback for both. Never retry the PUT.
  onVerify?: (interruption?: unknown) => void,
) {
  let interruption: unknown;
  try {
    await saveNotificationPreferences(payload, headers, fetcher, signal);
  } catch (error) {
    checkRequest(fetcher, signal, error);
    if (!onVerify || definiteRejection(error)) throw error;
    interruption = error;
  }
  onVerify?.(interruption);
  return loadNotificationPreferences(headers, fetcher, signal);
}
