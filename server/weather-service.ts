import { isValidDateKey } from './date-key.js';
import { addDateDays } from './orbit-time.js';
import { parseScheduleStart } from './schedule-time.js';

export interface WeatherLocation {
  id: number;
  name: string;
  admin1: string | null;
  admin2: string | null;
  country: string | null;
  countryCode: string | null;
  latitude: number;
  longitude: number;
  timezone: string;
  displayName: string;
}

export interface DailyWeather {
  date: string;
  timezone: string;
  weatherCode: number;
  description: string;
  temperatureMax: number | null;
  temperatureMin: number | null;
  precipitationProbabilityMax: number | null;
  windSpeedMax: number | null;
  apparentTemperature?: {
    min: number;
    max: number;
    changeFromPreviousDay: number | null;
    dataset: 'ecmwf_ifs025';
  };
  source: 'live' | 'cache';
  isStale: boolean;
  retrievedAt: string;
  cacheAgeMs: number;
}

type FetchLike = typeof fetch;

export type WeatherFailureKind = 'timeout' | 'network' | 'http' | 'response' | 'cancelled';

export class WeatherServiceError extends Error {
  readonly kind: WeatherFailureKind;
  readonly status?: number;

  constructor(message: string, kind: WeatherFailureKind, status?: number) {
    super(message);
    this.name = 'WeatherServiceError';
    this.kind = kind;
    this.status = status;
  }
}

interface CacheEntry<T> {
  expiresAt: number;
  storedAt: number;
  value: T;
}

const locationCache = new Map<string, CacheEntry<WeatherLocation[]>>();
const weatherCache = new Map<string, CacheEntry<DailyWeather>>();
type PendingWeather = { request: Promise<DailyWeather>; controller: AbortController; subscribers: number };
const pendingWeather = new Map<string, PendingWeather>();
const APPARENT_DATASET = 'ecmwf_ifs025';
const DAY_MS = 86_400_000;
const LOCATION_CACHE_MS = 12 * 60 * 60 * 1000;
const WEATHER_CACHE_MS = 15 * 60 * 1000;
const STALE_CACHE_MS = 6 * 60 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 4_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 8_500;
const MAX_REQUEST_ATTEMPTS = 2;
const RETRY_DELAY_MS = 150;
const MAX_LOCATION_CACHE_ENTRIES = 500;
const MAX_WEATHER_CACHE_ENTRIES = 1_000;

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, maxEntries: number): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value as K | undefined;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

export function isWeatherQuestion(text: string): boolean {
  return /(天气|气温|温度|会下雨|下不下雨|降雨|刮风)/.test(text.replace(/\s+/g, ''));
}

export function extractWeatherLocationQuery(text: string): string | null {
  const normalized = text.replace(/[？?！!。]/g, ' ').trim();
  const weatherIndex = normalized.indexOf('天气');
  const before = weatherIndex >= 0 ? normalized.slice(0, weatherIndex) : normalized;
  const after = weatherIndex >= 0 ? normalized.slice(weatherIndex + 2) : '';
  const clean = (value: string) => value
    .replace(/(请问|麻烦|帮我|帮忙|查一下|查询|看看|我想知道|今天|明天|后天|现在|当地|的|怎么样|如何|预报)/g, '')
    .replace(/\s+/g, '')
    .trim();
  const first = clean(before);
  if (first.length >= 2 && first.length <= 40) return first;
  const second = clean(after);
  return second.length >= 2 && second.length <= 40 ? second : null;
}

function weatherDescription(code: number): string {
  if (code === 0) return '晴';
  if ([1, 2].includes(code)) return '晴间多云';
  if (code === 3) return '阴';
  if ([45, 48].includes(code)) return '有雾';
  if ([51, 53, 55, 56, 57].includes(code)) return '毛毛雨';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return '有雨';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return '有雪';
  if ([95, 96, 99].includes(code)) return '雷雨';
  return '天气状况未知';
}

function asWeatherError(error: unknown): WeatherServiceError {
  if (error instanceof WeatherServiceError) return error;
  if (error instanceof Error && error.name === 'AbortError') {
    return new WeatherServiceError('天气服务响应超时', 'timeout');
  }
  return new WeatherServiceError('天气服务网络请求失败', 'network');
}

export function getWeatherErrorKind(error: unknown): WeatherFailureKind {
  return error instanceof WeatherServiceError ? error.kind : asWeatherError(error).kind;
}

function isRetryableWeatherError(error: WeatherServiceError): boolean {
  return error.kind === 'timeout' || error.kind === 'network' || (error.kind === 'http' && (
    error.status === 408 || error.status === 429 || (error.status != null && error.status >= 500 && error.status <= 599)
  ));
}

type WeatherRequestOptions = { fetcher?: FetchLike; timeoutMs?: number; totalTimeoutMs?: number; now?: number; signal?: AbortSignal };
const cancelled = () => new WeatherServiceError('天气请求已取消', 'cancelled');
function checkCaller(signal?: AbortSignal) {
  if (signal?.aborted) throw cancelled();
}

// A fetch adapter or response reader may ignore abort. Always settle the
// caller, and observe any eventual rejection without surfacing its details.
async function untilAbort<T>(work: Promise<T>, signal?: AbortSignal, onAbort?: () => void): Promise<T> {
  if (!signal) return work;
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => { reject(cancelled()); onAbort?.(); };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([work, stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}

async function waitForRetry(signal: AbortSignal) {
  let timer!: ReturnType<typeof setTimeout>;
  const waiting = new Promise<void>(resolve => { timer = setTimeout(resolve, RETRY_DELAY_MS); });
  try { await untilAbort(waiting, signal); }
  finally { clearTimeout(timer); }
}

async function fetchJson(url: URL, fetcher: FetchLike, timeoutMs: number, batch: AbortSignal): Promise<any> {
  const controller = new AbortController();
  const signal = AbortSignal.any([batch, controller.signal]);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const read = async () => {
    const response = await fetcher(url, {
      signal,
      headers: { Accept: 'application/json', 'User-Agent': 'AI-Calendar/1.0' },
    });
    if (!response.ok || signal.aborted) {
      void response.body?.cancel().catch(() => {});
      throw new WeatherServiceError(`天气服务返回 HTTP ${response.status}`, 'http', response.status);
    }
    try { return await response.json(); }
    catch { throw new WeatherServiceError('天气服务响应结构异常', 'response'); }
  };
  try {
    return await untilAbort(read(), signal);
  } catch (error) {
    if (controller.signal.aborted) throw new WeatherServiceError('天气服务响应超时', 'timeout');
    throw asWeatherError(error);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithRetry(url: URL, fetcher: FetchLike, options: WeatherRequestOptions): Promise<any> {
  const timeout = Math.max(1, options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const total = Math.max(1, options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), total);
  const deadline = performance.now() + total;
  try {
    for (let attempt = 1; ; ++attempt) {
      checkCaller(signal);
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new WeatherServiceError('天气服务总耗时超限', 'timeout');
      try {
        const result = await fetchJson(url, fetcher, Math.min(timeout, remaining), signal);
        checkCaller(signal);
        if (performance.now() >= deadline) throw new WeatherServiceError('天气服务总耗时超限', 'timeout');
        return result;
      } catch (error) {
        const failure = asWeatherError(error);
        if (signal.aborted || attempt >= MAX_REQUEST_ATTEMPTS || !isRetryableWeatherError(failure)
            || deadline - performance.now() <= RETRY_DELAY_MS) throw failure;
        await waitForRetry(signal);
      }
    }
  } catch (error) {
    checkCaller(options.signal);
    if (controller.signal.aborted) throw new WeatherServiceError('天气服务总耗时超限', 'timeout');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function cleanPart(value: unknown): string | null {
  const text = String(value || '').trim();
  return text || null;
}

export async function searchLocations(
  query: string,
  options: WeatherRequestOptions = {},
): Promise<WeatherLocation[]> {
  checkCaller(options.signal);
  const normalized = query.trim();
  if (normalized.length < 2 || normalized.length > 80) return [];
  const cacheKey = normalized.toLocaleLowerCase('zh-CN');
  const now = options.now ?? Date.now();
  const cached = locationCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.value;

  const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
  url.searchParams.set('name', normalized);
  url.searchParams.set('count', '8');
  url.searchParams.set('language', 'zh');
  url.searchParams.set('format', 'json');
  try {
    const payload = await fetchJsonWithRetry(url, options.fetcher || fetch, options);
    checkCaller(options.signal);
    if (!Array.isArray(payload?.results)) throw new WeatherServiceError('地点搜索响应结构异常', 'response');
    const result: WeatherLocation[] = payload.results
      .map((item: any) => {
        const name = cleanPart(item.name);
        const latitude = Number(item.latitude);
        const longitude = Number(item.longitude);
        const timezone = cleanPart(item.timezone);
        if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude) || !timezone) return null;
        const admin1 = cleanPart(item.admin1);
        const admin2 = cleanPart(item.admin2);
        const country = cleanPart(item.country);
        const parts = [name, admin2, admin1, country].filter((part, index, all) => part && all.indexOf(part) === index);
        return {
          id: Number(item.id),
          name,
          admin1,
          admin2,
          country,
          countryCode: cleanPart(item.country_code),
          latitude,
          longitude,
          timezone,
          displayName: parts.join(' · '),
        } satisfies WeatherLocation;
      })
      .filter((item: WeatherLocation | null): item is WeatherLocation => item !== null);
    setBoundedCache(locationCache, cacheKey, { expiresAt: now + LOCATION_CACHE_MS, storedAt: now, value: result }, MAX_LOCATION_CACHE_ENTRIES);
    return result;
  } catch (error) {
    checkCaller(options.signal);
    if (cached && now >= cached.expiresAt && now - cached.expiresAt <= STALE_CACHE_MS) return cached.value;
    throw error;
  }
}

/** The email and in-app reminder share the configured home location and timezone. */
export function reminderWeatherLocation(preference?: {
  home_latitude?: number | null; home_longitude?: number | null;
  home_timezone?: string | null; timezone?: string | null;
}) {
  if (preference?.home_latitude == null || preference.home_longitude == null) return null;
  return {
    latitude: Number(preference.home_latitude), longitude: Number(preference.home_longitude),
    timezone: preference.home_timezone || preference.timezone || 'Asia/Shanghai',
  };
}

type DailyWeatherOptions = WeatherRequestOptions & { includeApparent?: boolean };
type WeatherCoordinates = Pick<WeatherLocation, 'latitude' | 'longitude' | 'timezone'>;

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function hasComparableDays(date: string, previousDate: string, timezone: string): boolean {
  const midnight = (day: string) => parseScheduleStart(day + 'T00:00:00', timezone)?.getTime();
  const previous = midnight(previousDate);
  const current = midnight(date);
  const next = midnight(addDateDays(date, 1));
  // Open-Meteo daily data uses a fixed offset for the range. Skip comparisons
  // that would rely on a 24-hour aggregation across a local clock change.
  return previous !== undefined && current !== undefined && next !== undefined
    && current - previous === DAY_MS && next - current === DAY_MS;
}

async function requestDailyWeather(
  location: WeatherCoordinates,
  date: string,
  options: DailyWeatherOptions,
  now: number,
): Promise<DailyWeather> {
  const compare = options.includeApparent === true;
  const previousDate = compare ? addDateDays(date, -1) : date;
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(location.latitude));
  url.searchParams.set('longitude', String(location.longitude));
  url.searchParams.set('timezone', location.timezone);
  url.searchParams.set('start_date', previousDate);
  url.searchParams.set('end_date', date);
  const fields = ['weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_probability_max', 'wind_speed_10m_max'];
  if (compare) {
    url.searchParams.set('models', 'best_match,' + APPARENT_DATASET);
    url.searchParams.set('temperature_unit', 'celsius');
    fields.push('apparent_temperature_min', 'apparent_temperature_max', 'apparent_temperature_mean');
  }
  url.searchParams.set('daily', fields.join(','));
  const payload = await fetchJsonWithRetry(url, options.fetcher || fetch, options);
  const days = payload?.daily?.time;
  const dayIndex = Array.isArray(days) ? days.indexOf(date) : -1;
  const fieldName = (field: string) => compare ? field + '_best_match' : field;
  const dailyValue = (field: string) => finiteNumber(payload?.daily?.[fieldName(field)]?.[dayIndex]);
  const weatherCode = dailyValue('weather_code');
  if (dayIndex < 0 || dayIndex !== days.lastIndexOf(date) || weatherCode === null) {
    throw new WeatherServiceError('天气服务未返回指定日期的数据', 'response');
  }
  const result: DailyWeather = {
    date,
    timezone: cleanPart(payload.timezone) || location.timezone,
    weatherCode,
    description: weatherDescription(weatherCode),
    temperatureMax: dailyValue('temperature_2m_max'),
    temperatureMin: dailyValue('temperature_2m_min'),
    precipitationProbabilityMax: dailyValue('precipitation_probability_max'),
    windSpeedMax: dailyValue('wind_speed_10m_max'),
    source: 'live',
    isStale: false,
    retrievedAt: new Date(now).toISOString(),
    cacheAgeMs: 0,
  };
  if (compare && payload.timezone === location.timezone) {
    const modelValue = (stat: string, index: number) => {
      const name = 'apparent_temperature_' + stat + '_' + APPARENT_DATASET;
      return payload.daily_units?.[name] === '°C' ? finiteNumber(payload.daily?.[name]?.[index]) : null;
    };
    const min = modelValue('min', dayIndex);
    const max = modelValue('max', dayIndex);
    if (min !== null && max !== null && min <= max) {
      const today = modelValue('mean', dayIndex);
      const priorIndex = days.indexOf(previousDate);
      const yesterday = priorIndex >= 0 && priorIndex === days.lastIndexOf(previousDate) ? modelValue('mean', priorIndex) : null;
      const comparable = today !== null && today >= min && today <= max && yesterday !== null
        && hasComparableDays(date, previousDate, location.timezone);
      result.apparentTemperature = { min, max, changeFromPreviousDay: comparable ? today - yesterday : null, dataset: APPARENT_DATASET };
    }
  }
  return result;
}

// Forecast requests can be shared by chat, notifications and mail. A
// departing reader only cancels upstream work when nobody else needs it.
function subscribe(key: string, pending: PendingWeather, signal?: AbortSignal) {
  pending.subscribers++;
  // Normal completion removes the entire entry. Remove the last cancelled
  // subscription synchronously so a same-turn retry gets a fresh request.
  return untilAbort(pending.request, signal, () => {
    if (--pending.subscribers === 0 && pendingWeather.get(key) === pending) {
      pendingWeather.delete(key);
      pending.controller.abort();
    }
  });
}

export async function getDailyWeather(
  location: WeatherCoordinates,
  date: string,
  options: DailyWeatherOptions = {},
): Promise<DailyWeather> {
  checkCaller(options.signal);
  if (!isValidDateKey(date)) throw new Error('天气日期格式不正确');
  if (!Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) throw new Error('天气地点坐标不正确');
  const plainKey = `${location.latitude.toFixed(4)}:${location.longitude.toFixed(4)}:${location.timezone}:${date}`;
  const cacheKey = options.includeApparent ? plainKey + ':' + APPARENT_DATASET : plainKey;
  const now = options.now ?? Date.now();
  const cached = weatherCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return {
      ...cached.value,
      source: 'live',
      isStale: false,
      cacheAgeMs: Math.max(0, now - cached.storedAt),
    };
  }

  const pending = pendingWeather.get(cacheKey);
  if (pending) return subscribe(cacheKey, pending, options.signal);
  const controller = new AbortController();
  const request = requestDailyWeather(location, date, { ...options, signal: controller.signal }, now).then(result => {
    checkCaller(controller.signal);
    const entry = { expiresAt: now + WEATHER_CACHE_MS, storedAt: now, value: result };
    setBoundedCache(weatherCache, cacheKey, entry, MAX_WEATHER_CACHE_ENTRIES);
    if (options.includeApparent) {
      const { apparentTemperature: _, ...plain } = result;
      setBoundedCache(weatherCache, plainKey, { ...entry, value: plain }, MAX_WEATHER_CACHE_ENTRIES);
    }
    return result;
  }).catch((error: unknown) => {
    checkCaller(controller.signal);
    const standard = weatherCache.get(plainKey);
    const fallback = standard && (!cached || standard.storedAt > cached.storedAt) ? standard : cached;
    if (fallback && now - fallback.expiresAt <= STALE_CACHE_MS) {
      return {
        ...fallback.value,
        source: now >= fallback.expiresAt ? 'cache' : 'live',
        isStale: now >= fallback.expiresAt,
        cacheAgeMs: Math.max(0, now - fallback.storedAt),
      } satisfies DailyWeather;
    }
    throw error;
  }).finally(() => {
    if (pendingWeather.get(cacheKey)?.controller === controller) pendingWeather.delete(cacheKey);
  });
  const entry = { request, controller, subscribers: 0 };
  pendingWeather.set(cacheKey, entry);
  return subscribe(cacheKey, entry, options.signal);
}

export function clearWeatherCaches(): void {
  locationCache.clear();
  weatherCache.clear();
}
